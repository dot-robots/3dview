// The triangles of a mesh that can't be seen from outside it, whatever side you look from: the insides of a part.
// It's drawn from all around with every triangle in a color of its own. Those whose color never shows are hidden.
import * as THREE from 'three';
import { weld } from './meshes.js';

const VIEWS = 400; // shortcut: 10 degrees apart, so the bottom of a hole over 6 times deeper than wide can be missed; more finds more, and takes longer
const EDGE = 0x80000000; // added to a triangle's number in the pixels along its edges
/** Up to this much of what an open surface shows is told apart: the slider for what can barely be seen. */
export const BARELY = 0.1;
const SMOOTH = Math.cos((25 * Math.PI) / 180);

/**
 * How well each triangle can be seen from outside: 0 (not at all) to 1. positions: 9 numbers for each, all in one space.
 * Its own renderer, so the one of the page isn't disturbed.
 */
export async function exposure(positions, { onProgress = () => {}, signal } = {}) {
  const count = positions.length / 9;
  if (!count) return new Float32Array(0);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const ids = new Uint32Array(count * 3).map((_, i) => Math.floor(i / 3) + 1);
  geometry.setAttribute('id', new THREE.BufferAttribute(new Uint8Array(ids.buffer), 4, true));
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere;
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    vertexShader: 'uniform mat4 projectionMatrix, modelViewMatrix; in vec3 position; in vec4 id; flat out vec4 color; out vec3 corner; void main() { color = id; corner = vec3(gl_VertexID % 3 == 0, gl_VertexID % 3 == 1, gl_VertexID % 3 == 2); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'precision highp float; flat in vec4 color; in vec3 corner; out vec4 pixel; void main() { pixel = color; if (any(lessThan(corner, fwidth(corner)))) pixel.a += 128.0 / 255.0; }',
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene().add(mesh);
  const r = (radius || 1) * 1.001;
  const camera = new THREE.OrthographicCamera(-r, r, r, -r, 0, 2 * r);
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  const PIXELS = count > 30_000 ? 2048 : 1024;
  const target = new THREE.WebGLRenderTarget(PIXELS, PIXELS, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const hits = new Uint32Array(count + 1);
  const edges = new Uint32Array(count + 1);
  try {
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    const pixels = new Uint8Array(PIXELS * PIXELS * 4);
    const seen = new Uint32Array(pixels.buffer);
    for (let i = 0; i < VIEWS; i++) {
      const z = 1 - (2 * i + 1) / VIEWS;
      const turn = i * Math.PI * (3 - Math.sqrt(5)); // evenly around
      camera.position.set(Math.cos(turn) * Math.sqrt(1 - z * z), Math.sin(turn) * Math.sqrt(1 - z * z), z);
      camera.up.set(Math.sin(i), Math.cos(i), 0.3); // so the rows of pixels fall differently each time
      camera.position.multiplyScalar(r).add(center);
      camera.lookAt(center);
      renderer.render(scene, camera);
      await renderer.readRenderTargetPixelsAsync(target, 0, 0, PIXELS, PIXELS, pixels);
      signal?.throwIfAborted();
      for (let k = 0; k < seen.length; k++) {
        const id = seen[k];
        if (id >= EDGE) edges[id - EDGE]++;
        else hits[id]++;
      }
      onProgress((i + 1) / VIEWS);
    }
  } finally {
    target.dispose();
    material.dispose();
    geometry.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return judge(positions, hits.subarray(1), edges.subarray(1), PIXELS / (2 * r));
}

/**
 * From how many pixels each triangle had, in it and along its edges. scale: pixels per length.
 * The edges of a hidden one can peek through a seam, so they only count if it's too thin to have anything else.
 * One that was never hit among neighbors in the same surface that were is seen too: it was too small, or just missed.
 */
export function judge(positions, hits, edges, scale) {
  const full = (VIEWS / 4) * scale ** 2; // pixels per area of something wide open
  const count = hits.length;
  const seen = new Float32Array(count);
  const small = new Uint8Array(count);
  const normals = new Float32Array(count * 3);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < count; t++) {
    a.fromArray(positions, t * 9);
    b.fromArray(positions, t * 9 + 3).sub(a);
    c.fromArray(positions, t * 9 + 6).sub(a);
    const around = b.length() + c.length() + b.distanceTo(c);
    b.cross(c);
    const wide = (b.length() / around) * scale > 4; // the biggest circle in it, in pixels
    const pixels = wide && !hits[t] ? 0 : hits[t] + edges[t];
    const expected = (b.length() / 2) * full;
    small[t] = expected < 8;
    seen[t] = pixels ? Math.min(1, Math.max(pixels / Math.max(expected, 1), 1e-6)) : 0;
    b.normalize().toArray(normals, t * 3);
  }
  const { index, attributes } = weld(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3)));
  const corners = attributes.position.count;
  const open = new Map(); // edge -> a triangle at it, for its neighbor
  const beside = new Int32Array(count * 3).fill(-1);
  for (let k = 0; k < count * 3; k++) {
    const [p, q] = [index.getX(k), index.getX(k % 3 === 2 ? k - 2 : k + 1)];
    const key = p < q ? p * corners + q : q * corners + p;
    const other = open.get(key);
    if (other === undefined) open.set(key, k);
    else {
      beside[k] = Math.floor(other / 3);
      beside[other] = Math.floor(k / 3);
      open.delete(key);
    }
  }
  const check = Array.from({ length: count }, (_, t) => t).filter((t) => !seen[t]);
  while (check.length) {
    const t = check.pop();
    if (seen[t]) continue;
    let around = 0;
    let best = 0;
    for (let i = 0; i < 3; i++) {
      const o = beside[t * 3 + i];
      if (o < 0 || !seen[o]) continue;
      const along = Math.abs(normals[t * 3] * normals[o * 3] + normals[t * 3 + 1] * normals[o * 3 + 1] + normals[t * 3 + 2] * normals[o * 3 + 2]);
      if (small[t] || along > SMOOTH) {
        around++;
        best = Math.max(best, seen[o]);
      }
    }
    if (around < (small[t] ? 1 : 2)) continue;
    seen[t] = best;
    for (let i = 0; i < 3; i++) if (beside[t * 3 + i] >= 0) check.push(beside[t * 3 + i]);
  }
  return seen;
}

const RED = { color: 0xff2015, emissive: 0x7a0c06, side: THREE.DoubleSide, flatShading: true, transparent: true }; // drawn after what's faint

/** The triangles nobody sees in a RobotView, to look at before they're deleted. */
export class HiddenFaces {
  /** keyOf(9 numbers as in the file): the same for the same triangle. options: { onProgress(0 to 1), signal } */
  static async find(view, keyOf, options) {
    const meshes = [];
    view.root.updateWorldMatrix(true, true);
    for (const { visual } of view.links.values()) visual.traverse((o) => o.isMesh && meshes.push(o));
    const parts = meshes.map((mesh) => {
      const { index, attributes: { position } } = mesh.geometry;
      const corners = index ? index.array : Uint32Array.from({ length: position.count }, (_, i) => i);
      return { mesh, corners, keys: new Float64Array(Math.floor(corners.length / 3)) };
    });
    const all = new Float32Array(parts.reduce((sum, p) => sum + p.keys.length * 9, 0));
    const v = new THREE.Vector3();
    const nine = new Array(9);
    let at = 0;
    for (const { mesh, corners, keys } of parts) {
      const { position } = mesh.geometry.attributes;
      keys.forEach((_, t) => {
        for (let i = 0; i < 3; i++) {
          v.fromBufferAttribute(position, corners[t * 3 + i]).toArray(nine, i * 3);
          v.applyMatrix4(mesh.matrixWorld).toArray(all, at);
          at += 3;
        }
        keys[t] = keyOf(nine);
      });
    }
    return new HiddenFaces(parts, await exposure(all, options));
  }

  constructor(parts, seen) {
    this.parts = parts;
    this.total = seen.length;
    // The same triangle in several places, as in a file that uses a shape twice, is one in the file: it goes if none of them shows.
    this.seen = new Map();
    let i = 0;
    for (const { keys } of parts) for (const key of keys) this.seen.set(key, Math.max(this.seen.get(key) ?? 0, seen[i++]));
    this.group = new THREE.Group();
    this.solid = new THREE.MeshLambertMaterial(RED);
    // Lines can't be lit. They go over the wires that stay, or those cover them.
    this.lines = new THREE.MeshBasicMaterial({ color: RED.color, wireframe: true, depthTest: false, transparent: true });
    this.material = this.solid;
    this.set(0);
  }

  /** barely: also those that see at most this much of the outside, 0 to BARELY */
  set(barely) {
    this.clear();
    this.keys = new Set();
    this.count = 0;
    for (const [key, seen] of this.seen) if (seen <= barely) this.keys.add(key);
    for (const { mesh, corners, keys } of this.parts) {
      const index = [];
      keys.forEach((key, t) => this.keys.has(key) && index.push(corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]));
      this.count += index.length / 3;
      if (!index.length) continue;
      const geometry = new THREE.BufferGeometry().setIndex(index).setAttribute('position', mesh.geometry.attributes.position);
      const red = new THREE.Mesh(geometry, this.material);
      red.matrixAutoUpdate = false;
      red.renderOrder = 1;
      red.matrix.copy(mesh.matrixWorld);
      this.group.add(red);
    }
  }

  set wires(on) {
    this.material = on ? this.lines : this.solid;
    for (const mesh of this.group.children) mesh.material = this.material;
  }

  clear() {
    for (const { geometry } of this.group.children) geometry.dispose();
    this.group.clear();
  }

  dispose() {
    this.clear();
    this.solid.dispose();
    this.lines.dispose();
    this.group.removeFromParent();
  }
}
