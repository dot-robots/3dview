// A line around some of the triangles in the view, which keep their colors. Their shape is drawn into a picture of its own,
// and the line goes where that ends: so it's as much work for a million triangles as drawing them once more.
import * as THREE from 'three';
import { plainMaterials } from './density.js';

const LINE = 2; // px, and one more of the dark edge around it
const COLOR = 0x12b5f5; // apart from red, white and black parts
const EDGE = 0x06202e;

/** Is this mesh part of a robot or model, and not a marker? */
function isPart(o) {
  for (let p = o; p; p = p.parent) if (p.userData.pick) return p.userData.pick.kind === 'link';
  return false;
}

export class Outline {
  constructor() {
    this.sets = { marked: null, hint: null }; // Map of mesh -> Set of its materials, or null for all of them
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.stand = []; // meshes that stand for the ones in the view
    this.looks = new Map();
    this.target = null;
    this.page = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { shape: { value: null }, pixel: { value: new THREE.Vector2() }, color: { value: new THREE.Color(COLOR).convertLinearToSRGB() }, edge: { value: new THREE.Color(EDGE).convertLinearToSRGB() } },
      vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      // shape: r where what's marked can be seen, g where it is, also behind something, b for the hint
      fragmentShader: `uniform sampler2D shape; uniform vec2 pixel; uniform vec3 color, edge; varying vec2 at;
        void main() {
          vec3 here = texture2D(shape, at).rgb;
          vec3 near = vec3(0.0), wide = vec3(0.0);
          for (int i = 0; i < 12; i++) {
            float a = float(i) * 0.5235987756;
            vec2 d = vec2(cos(a), sin(a)) * pixel;
            near = max(near, max(texture2D(shape, at + d * ${(LINE / 2).toFixed(1)}).rgb, texture2D(shape, at + d * ${LINE.toFixed(1)}).rgb));
            wide = max(wide, texture2D(shape, at + d * ${(LINE + 1).toFixed(1)}).rgb);
          }
          wide = max(wide, near);
          vec3 strong = vec3(1.0, 0.35, 0.55);
          vec3 line = wide * (1.0 - here) * strong;
          float alpha = max(line.r, max(line.g * (1.0 - here.r), line.b * (1.0 - here.r)));
          if (alpha < 0.004) discard;
          float inner = line.r >= alpha ? near.r : line.b >= alpha ? near.b : near.g;
          gl_FragColor = vec4(mix(edge, color, inner), alpha);
        }`,
    }));
    this.page.frustumCulled = false;
    this.camera = new THREE.Camera();
  }

  /** which: 'marked' or 'hint', which is lighter; parts: [{ mesh, materials }] or null */
  set(which, parts) {
    this.sets[which] = parts?.length ? new Map() : null;
    for (const { mesh, materials } of parts || []) {
      const map = this.sets[which];
      const before = map.get(mesh);
      map.set(mesh, !materials || before === null ? null : new Set([...(before || []), ...materials]));
    }
  }

  get isEmpty() {
    return !this.sets.marked && !this.sets.hint;
  }

  /** A flat color, cut off where `like` is. */
  look(r, g, b, side, like) {
    const planes = like.clippingPlanes?.length ? like.clippingPlanes : null;
    const key = [r, g, b, side, planes?.length].join();
    if (!this.looks.has(key)) {
      const behind = g ? { depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending } : {};
      this.looks.set(key, new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace), side, toneMapped: false, ...behind }));
    }
    return Object.assign(this.looks.get(key), { clippingPlanes: planes }); // everything is cut by the same section plane
  }

  /** Put a mesh in the scene of the shapes. */
  add(o, material, renderOrder = 0, onAfterRender = () => {}) {
    const n = this.scene.children.length;
    const stand = (this.stand[n] ??= Object.assign(new THREE.Mesh(), { matrixAutoUpdate: false, matrixWorldAutoUpdate: false }));
    Object.assign(stand, { geometry: o.geometry, material, renderOrder, onAfterRender, frustumCulled: o.frustumCulled });
    stand.matrixWorld.copy(o.matrixWorld);
    stand.parent = this.scene;
    this.scene.children.push(stand);
  }

  /** @returns {boolean} whether there's anything to see of what's marked */
  collect(robots, scene) {
    this.scene.children.length = 0;
    const { marked, hint } = this.sets;
    let found = false;
    for (const { root } of robots) {
      root.traverseVisible((o) => {
        if (!o.isMesh || !isPart(o)) return;
        const drawn = [o.material].flat();
        const real = plainMaterials(o);
        const has = (map, i) => !!map?.has(o) && (map.get(o)?.has(real[i]) ?? true);
        const behind = [];
        const front = real.map((_, i) => {
          const m = drawn[i] ?? drawn[0]; // one for all of it in the heat map
          const [r, b] = [+has(marked, i), +has(hint, i)];
          if (r || b) found = true;
          behind.push(r ? this.look(0, 1, 0, THREE.DoubleSide, m) : undefined);
          if (!r && !b && (!m.visible || !m.depthWrite || !m.depthTest || m.wireframe)) return undefined; // it hides nothing
          return this.look(r, 0, b, m.side, m);
        });
        const asDrawn = (list) => (real.length > 1 ? list : list[0]);
        if (front.some(Boolean)) this.add(o, asDrawn(front));
        if (behind.some(Boolean)) this.add(o, asDrawn(behind), 10);
      });
    }
    if (!found) return false;
    // What fills a cut hides what's behind it too.
    scene.getObjectByName('section')?.traverseVisible((o) => {
      if (!o.isMesh) return;
      if (!o.material.colorWrite) this.add(o, o.material, o.renderOrder);
      else {
        const key = `cap ${o.material.id}`;
        if (!this.looks.has(key)) this.looks.set(key, o.material.clone());
        const cap = this.looks.get(key);
        cap.color.set(0x000000);
        this.add(o, Object.assign(cap, { toneMapped: false, clippingPlanes: o.material.clippingPlanes }), o.renderOrder, o.onAfterRender);
      }
    });
    return true;
  }

  /** Over the picture that was just drawn. */
  draw(renderer, scene, camera, robots) {
    if (this.isEmpty || !this.collect(robots, scene)) return;
    const { width, height } = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target ??= new THREE.WebGLRenderTarget(width, height, { samples: 4, stencilBuffer: true });
    this.target.setSize(width, height);
    const { shape, pixel } = this.page.material.uniforms;
    shape.value = this.target.texture;
    pixel.value.set(1 / width, 1 / height).multiplyScalar(renderer.getPixelRatio());
    const [color, alpha, { autoClear }] = [renderer.getClearColor(new THREE.Color()), renderer.getClearAlpha(), renderer];
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.target);
    renderer.autoClear = true;
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(color, alpha);
    renderer.autoClear = false;
    renderer.render(this.page, this.camera);
    renderer.autoClear = autoClear;
  }

  /** Give back what it takes on the graphics card. It's made again when needed. */
  free() {
    this.target?.dispose();
    this.target = null;
    for (const look of this.looks.values()) look.dispose();
    this.looks.clear();
    this.page.material.dispose();
    this.scene.children.length = 0;
    this.stand = [];
  }
}
