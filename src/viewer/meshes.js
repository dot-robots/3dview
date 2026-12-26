import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';

const CAD = { step: 'step', stp: 'step', iges: 'iges', igs: 'iges', brep: 'brep', brp: 'brep' };
const SUPPORTED = new Set(['stl', 'dae', 'obj', 'glb', 'gltf', 'ply', '3mf', ...Object.keys(CAD)]);

/**
 * Share the corners that are exactly the same, which STL and Collada files repeat for every triangle: it looks the
 * same, with up to 6 times less to draw. The triangles stay in order.
 */
export function weld(geometry) {
  const attributes = Object.values(geometry.attributes);
  if (geometry.index || !attributes.length || attributes.some((a) => !(a.array instanceof Float32Array) || a.isInterleavedBufferAttribute)) return geometry;
  const { count } = geometry.attributes.position;
  const parts = attributes.map(({ array, itemSize }) => {
    for (let i = 0; i < array.length; i++) array[i] += 0; // -0 is 0
    return { words: new Uint32Array(array.buffer, array.byteOffset, array.length), itemSize };
  });
  const slots = new Int32Array(2 ** Math.ceil(Math.log2(count * 2 + 1))).fill(-1);
  const index = new Uint32Array(count);
  let kept = 0; // the corners kept are moved to the front
  for (let i = 0; i < count; i++) {
    let hash = 0;
    for (const { words, itemSize } of parts) {
      for (let k = i * itemSize; k < (i + 1) * itemSize; k++) hash = Math.imul(hash ^ words[k] ^ (hash >>> 15), 0x9e3779b1);
    }
    let slot = (hash ^ (hash >>> 16)) & (slots.length - 1);
    const same = (at) => parts.every(({ words, itemSize }) => {
      for (let k = 0; k < itemSize; k++) if (words[at * itemSize + k] !== words[i * itemSize + k]) return false;
      return true;
    });
    while (slots[slot] >= 0 && !same(slots[slot])) slot = (slot + 1) & (slots.length - 1);
    if (slots[slot] < 0) {
      for (const { words, itemSize } of parts) words.copyWithin(kept * itemSize, i * itemSize, (i + 1) * itemSize);
      slots[slot] = kept++;
    }
    index[i] = slots[slot];
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  for (const [name, a] of Object.entries(geometry.attributes)) geometry.setAttribute(name, new THREE.BufferAttribute(a.array.slice(0, kept * a.itemSize), a.itemSize, a.normalized));
  return geometry;
}

const weldAll = (object) => {
  object.traverse((o) => o.isMesh && !o.isSkinnedMesh && !Object.keys(o.geometry.morphAttributes).length && weld(o.geometry));
  return object;
};

const extOf = (p) => (p.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

function normalizePath(p) {
  const out = [];
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/**
 * Resolves URDF mesh URIs (package://, file://, relative, http) to loadable
 * sources and caches the parsed results, so live edits re-use meshes instantly.
 *
 * Sources are either files the user opened/dropped (matched by path suffix,
 * since we don't know where their ROS packages live) or URLs relative to the
 * URDF's own URL.
 */
export class MeshLibrary {
  constructor() {
    this.files = []; // { path, lower, file }
    this.blobUrls = new Map(); // lower path -> object URL
    this.cache = new Map(); // key -> { state, value, promise, error }
    this.urdfPath = ''; // path of the URDF within the opened files, for relative URIs
    this.packages = new Map(); // ROS package name -> its folder in the opened files, which may be called something else
    this.baseUrl = null; // URL of the URDF when loaded over http
    this.resolver = null; // (uri) => url, when the URDF lives on the viewer server

    this.manager = new THREE.LoadingManager();
    // Textures referenced from inside DAE/OBJ/glTF files resolve relative to the
    // mesh's blob: URL, which is meaningless; map them back onto opened files.
    this.manager.setURLModifier((url) => {
      if (url.startsWith('data:')) return url;
      if (url.startsWith('blob:') && [...this.blobUrls.values()].includes(url)) return url;
      const tail = decodeURIComponent(url.replace(/^blob:[^/]*\/\/[^/]*\//, '').replace(/^[a-z]+:\/\/[^/]*\//i, ''));
      const hit = this.findFile(tail);
      return hit ? this.blobUrlFor(hit) : url;
    });
  }

  get fileCount() {
    return this.files.length;
  }

  /** Add files, or put them in the place of the ones with the same paths. @param {Array<{path:string,file:File}>} entries */
  addFiles(entries) {
    const replaced = new Set();
    for (const { path, file } of entries) {
      const norm = normalizePath(path);
      const lower = norm.toLowerCase();
      const existing = this.files.findIndex((f) => f.lower === lower);
      const rec = { path: norm, lower, file };
      if (existing >= 0) {
        this.files[existing] = rec;
        replaced.add(lower);
      }
      else this.files.push(rec);
      const old = this.blobUrls.get(lower);
      if (old) URL.revokeObjectURL(old);
      this.blobUrls.delete(lower);
    }
    // Missing meshes may be found now, and ones that use other files (an .mtl, pictures) may look different.
    const others = entries.some(({ path }) => !SUPPORTED.has(extOf(path)));
    for (const [key, entry] of this.cache) {
      if (entry.state !== 'ok' || replaced.has(key.slice(5)) || (others && /^file:.*\.(obj|dae|gltf)$/.test(key))) this.cache.delete(key);
    }
    for (const [key, texture] of this.textures || []) {
      if (!replaced.has(key.slice(5))) continue;
      texture.dispose();
      this.textures.delete(key);
    }
  }

  /** The opened file ({ path, file }) that a mesh URI is, or null. */
  fileOf(uri) {
    const key = this.resolve(uri)?.key;
    return (key?.startsWith('file:') && this.files.find((f) => f.lower === key.slice(5))) || null;
  }

  /** The .mtl file that goes with an opened .obj, as fileOf does. */
  mtlOf(rec, text) {
    const mtl = text.match(/^mtllib\s+(.+?)\s*$/m)?.[1];
    if (!mtl) return null;
    const beside = normalizePath(`${rec.path.split('/').slice(0, -1).join('/')}/${mtl}`).toLowerCase();
    return this.files.find((f) => f.lower === beside) || this.findFile(mtl);
  }

  blobUrlFor(rec) {
    let url = this.blobUrls.get(rec.lower);
    if (!url) {
      url = URL.createObjectURL(rec.file);
      this.blobUrls.set(rec.lower, url);
    }
    return url;
  }

  /** Find an opened file whose path ends with the given relative path (longest match wins). */
  findFile(relPath) {
    const parts = normalizePath(relPath).toLowerCase().split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join('/');
      const hit = this.files.find((f) => f.lower === suffix || f.lower.endsWith('/' + suffix));
      if (hit) return hit;
    }
    return null;
  }

  /** @returns {{key:string, url:string, ext:string} | null} */
  resolve(uri) {
    const raw = uri.trim();
    const ext = extOf(raw);
    if (/^(https?:|blob:|data:)/i.test(raw)) return { key: raw, url: raw, ext };
    if (this.resolver) {
      const url = this.resolver(raw);
      return { key: url, url, ext };
    }

    let path = raw;
    let pkg = null;
    if (/^package:\/\//i.test(path)) {
      path = path.slice('package://'.length);
      pkg = path.split('/')[0];
    } else if (/^file:\/\//i.test(path)) {
      path = path.slice('file://'.length);
    } else if (/^model:\/\//i.test(path)) {
      path = path.slice('model://'.length);
    }

    if (this.files.length) {
      let hit = null;
      if (!pkg && !path.startsWith('/') && this.urdfPath) {
        const dir = this.urdfPath.split('/').slice(0, -1).join('/');
        const lower = normalizePath(`${dir}/${path}`).toLowerCase();
        hit = this.files.find((f) => f.lower === lower) || null;
      }
      if (this.packages.has(pkg)) {
        const lower = normalizePath(`${this.packages.get(pkg)}/${path.slice(pkg.length)}`).toLowerCase();
        hit = this.files.find((f) => f.lower === lower) || null;
      }
      hit = hit || this.findFile(path);
      if (hit) return { key: 'file:' + hit.lower, url: this.blobUrlFor(hit), ext: extOf(hit.path) || ext };
    }

    if (this.baseUrl) {
      let url;
      if (pkg) {
        // .../<pkg>/urdf/robot.urdf + package://<pkg>/meshes/a.stl -> .../<pkg>/meshes/a.stl
        const base = new URL(this.baseUrl, location.href);
        const idx = base.pathname.lastIndexOf(`/${pkg}/`);
        const rest = path.slice(pkg.length + 1);
        url = idx >= 0 ? new URL(base.pathname.slice(0, idx + pkg.length + 2) + rest, base).href : new URL(`../${rest}`, base).href;
      } else {
        url = new URL(path, new URL(this.baseUrl, location.href)).href;
      }
      return { key: url, url, ext };
    }
    return null;
  }

  /**
   * Returns the cached entry for a mesh URI, starting the load if needed.
   * entry.state: 'loading' | 'ok' | 'error'. entry.promise resolves when settled. entry.bytes: the file's size,
   * entry.ms: how long it took to load and read.
   */
  get(uri) {
    const res = this.resolve(uri);
    if (!res) {
      return { state: 'error', error: `not found: open the robot's package folder so "${uri}" can be found`, promise: Promise.resolve() };
    }
    if (!SUPPORTED.has(res.ext)) {
      return { state: 'error', error: `unsupported mesh format ".${res.ext || '?'}" (${uri})`, promise: Promise.resolve() };
    }
    let entry = this.cache.get(res.key);
    if (entry) return entry;
    entry = { state: 'loading', value: null, error: null, promise: null, bytes: null, ms: null };
    const from = performance.now();
    entry.promise = this.loadUrl(res.url, res.ext, ({ loaded }) => (entry.bytes = loaded))
      .then((value) => {
        entry.ms = performance.now() - from;
        entry.state = 'ok';
        entry.value = value;
      })
      .catch((err) => {
        entry.state = 'error';
        entry.error = `failed to load ${uri}: ${err?.message || err}`;
      });
    this.cache.set(res.key, entry);
    return entry;
  }

  async loadUrl(url, ext, onProgress) {
    switch (ext) {
      case 'stl': {
        const geometry = await new STLLoader(this.manager).loadAsync(url, onProgress);
        geometry.deleteAttribute('normal');
        weld(geometry);
        geometry.computeVertexNormals(); // only for the shadows: its triangles are drawn flat, as an STL has no others
        return { kind: 'geometry', geometry, flat: true };
      }
      case 'dae': {
        const dae = await new ColladaLoader(this.manager).loadAsync(url, onProgress);
        // RViz/Gazebo ignore the Collada up_axis; three rotates Z_UP files to Y_UP. Undo that.
        const up = dae.scene.rotation.x ? 'z' : 'y';
        dae.scene.rotation.set(0, 0, 0);
        dae.scene.updateMatrixWorld(true);
        return { kind: 'object', object: weldAll(dae.scene), ownMaterials: true, up };
      }
      case 'obj': {
        const loader = new OBJLoader(this.manager);
        const text = await new THREE.FileLoader(this.manager).loadAsync(url, onProgress);
        const mtl = text.match(/^mtllib\s+(.+?)\s*$/m)?.[1];
        const opened = this.files.find((f) => this.blobUrls.get(f.lower) === url);
        const at = opened ? this.mtlOf(opened, text) : null;
        const from = at ? this.blobUrlFor(at) : mtl && !opened ? new URL(mtl, new URL(url, location.href)).href : null;
        const materials = from ? await new MTLLoader(this.manager).loadAsync(from).catch(() => null) : null;
        if (materials) loader.setMaterials(materials);
        // OBJ without an .mtl comes back with default materials; let the URDF color it.
        return { kind: 'object', object: weldAll(loader.parse(text)), ownMaterials: !!materials };
      }
      case 'glb':
      case 'gltf': {
        const gltf = await new GLTFLoader(this.manager).loadAsync(url, onProgress);
        return { kind: 'object', object: gltf.scene, ownMaterials: true, up: 'y' };
      }
      case 'ply': {
        const geometry = await new PLYLoader(this.manager).loadAsync(url, onProgress);
        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        geometry.hasColors = !!geometry.attributes.color;
        return { kind: 'geometry', geometry };
      }
      case '3mf':
        return { kind: 'object', object: await new ThreeMFLoader(this.manager).loadAsync(url, onProgress), ownMaterials: true };
      case 'step': case 'stp': case 'iges': case 'igs': case 'brep': case 'brp':
        return { kind: 'object', object: await loadCad(url, CAD[ext], onProgress), ownMaterials: true };
      default:
        throw new Error(`unsupported format .${ext}`);
    }
  }

  /** URDF <texture> maps, cached so live edits don't reload them. */
  loadTexture(uri) {
    const res = this.resolve(uri);
    if (!res) return null;
    this.textures ??= new Map();
    let tex = this.textures.get(res.key);
    if (!tex) {
      tex = new THREE.TextureLoader(this.manager).load(res.url);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.textures.set(res.key, tex);
    }
    return tex;
  }
}

/** STEP, IGES and BREP, through OpenCascade in a worker (it takes seconds for big files). Millimeters. */
async function loadCad(url, format, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = new Uint8Array(await res.arrayBuffer());
  onProgress({ loaded: buffer.length });
  const base = import.meta.url; // occt/ sits next to the built 3dview.js
  const worker = new Worker(new URL('occt/occt-import-js-worker.js', base));
  const cad = await new Promise((resolve, reject) => {
    worker.onmessage = (e) => resolve(e.data);
    worker.onerror = (e) => reject(new Error(e.message || 'could not start the STEP reader (occt/)'));
    worker.postMessage({ format, buffer, params: null });
  }).finally(() => worker.terminate());
  if (!cad.success) throw new Error(`not a readable ${format.toUpperCase()} file`);

  const build = (node) => {
    const group = new THREE.Group();
    group.name = node.name;
    for (const i of node.meshes) {
      group.add(cadMesh(cad.meshes[i]));
    }
    for (const child of node.children) group.add(build(child));
    return group;
  };
  return build(cad.root);
}

/** One mesh as occt-import-js gives it. */
export function cadMesh(m) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
  geometry.setIndex(m.index.array);
  if (m.attributes.normal) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
  else geometry.computeVertexNormals();
  const material = (rgb) => {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, color: 0xc7c7c7 });
    if (rgb) mat.color.setRGB(...rgb, THREE.SRGBColorSpace);
    return mat;
  };
  let materials = material(m.color);
  const faces = m.brep_faces || [];
  if (faces.some((f) => f.color)) {
    // Faces can have colors of their own. Those with the same one are put together, as each group is drawn separately.
    const byColor = new Map();
    for (const f of faces) {
      const key = String(f.color || m.color);
      if (!byColor.has(key)) byColor.set(key, []);
      byColor.get(key).push(f);
    }
    const index = [];
    materials = [...byColor.values()].map((same, k) => {
      const start = index.length;
      for (const f of same) for (let i = f.first * 3; i < (f.last + 1) * 3; i++) index.push(m.index.array[i]);
      geometry.addGroup(start, index.length - start, k);
      return material(same[0].color || m.color);
    });
    geometry.setIndex(index);
  }
  const mesh = new THREE.Mesh(geometry, materials);
  mesh.name = m.name;
  return mesh;
}
