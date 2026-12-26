// What a YAML file describes, as a 3D scene: models, their parts, extra shapes, labels and views.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { parseURDF } from './urdf/parser.js';
import { MeshLibrary } from './viewer/meshes.js';
import { DOT_RED } from './viewer/markers.js';
import { DEFAULT_DISPLAY, RobotView, isVisualMesh } from './viewer/robot.js';
import { VIEWS, defaultPart, matches } from './config.js';

const DEG = Math.PI / 180;
const FADED = 0.12;
const libraries = new Map(); // URDF URL (or '' for plain models) -> MeshLibrary; keeps parsed models between slides

function library(baseUrl = '') {
  if (!libraries.has(baseUrl)) {
    const lib = new MeshLibrary();
    lib.baseUrl = baseUrl || null;
    libraries.set(baseUrl, lib);
  }
  const lib = libraries.get(baseUrl);
  for (const [key, entry] of lib.cache) if (entry.state === 'error') lib.cache.delete(key); // it may work this time
  return lib;
}

/** Anything that isn't a robot, with what Viewer expects of a RobotView. */
class ModelView {
  constructor(name, object) {
    this.root = new THREE.Group();
    this.root.name = name;
    this.root.userData.pick = { kind: 'link', name };
    this.root.add(object);
    this.display = { opacity: 1, links: true };
    this.joints = new Map();
    this.nodes = [];
    let n = 0;
    this.root.traverse((o) => {
      if (o.isMesh && !o.name) o.name = `mesh_${++n}`; // so parts of files without names can be matched too
      this.nodes.push({ name: o.name, alias: o.userData.name, meshes: o, anchor: o });
    });
  }
  visualBounds() {
    this.root.updateWorldMatrix(true, true);
    this.box ??= new THREE.Box3().expandByObject(this.root);
    return this.box.clone();
  }
  roughBounds() { return this.visualBounds(); }
  highlight() {}
  setActiveJoint() {}
  findDriveJoint() { return null; }
}

export class Scene {
  constructor(viewer, config, baseUrl) {
    this.viewer = viewer;
    this.config = config;
    this.baseUrl = baseUrl;
    this.views = [];
    this.parts = new Map(); // id -> { def, meshes, label }
    this.errors = [];
    this.active = []; // [{ id, action }], the last one wins
    this.jointTargets = new Map(); // `view index/joint` -> { view, name, value }
    this.wantedJoints = {};
  }

  async load() {
    const { viewer, config } = this;
    const loaded = await Promise.all([...config.models].map(([id, m]) => this.loadModel(id, m).catch((err) => {
      this.errors.push(err.message);
      return null;
    })));
    this.views = loaded.filter(Boolean);
    if (viewer.disposed) return;
    for (const v of this.views) viewer.world.add(v.root);
    this.setJoints(config.joints);
    this.stepJoints(1);
    viewer.setRobots(this.views);
    this.size = this.bounds().getSize(new THREE.Vector3()).length() || 1;

    for (const [id, def] of config.parts) this.addPart(id, def);
    this.addObjects();
    this.checkNames();
    viewer.setRobots(this.views);
    viewer.setGrid(config.grid);
    viewer.setWorldFrame({ visible: config.axes });
    viewer.setViewAxes({ visible: config.viewAxes });
    viewer.setNavigation(config.mouse);
    viewer.manualMode = config.drag;
    viewer.flat = !config.perspective;
    this.refresh();
    this.show(config.view, false);
  }

  async loadModel(id, m) {
    const url = new URL(m.src, this.baseUrl).href;
    let view;
    let up = m.up;
    if (/\.urdf$/i.test(new URL(url).pathname)) {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`${m.src}: HTTP ${res.status}`);
      const { model, diagnostics } = parseURDF(await res.text());
      if (!model) throw new Error(`${m.src}: ${diagnostics.find((d) => d.severity === 'error')?.message || 'not a readable URDF'}`);
      const on = (name) => this.config.show.includes(name);
      view = new RobotView(model, library(url), {
        display: { ...DEFAULT_DISPLAY, joints: on('joints'), limits: on('limits'), frames: on('frames'), names: on('names'), collision: on('collision'), connections: on('connections') },
      });
      await view.ready;
      for (const e of view.meshErrors) this.errors.push(e.error);
      view.nodes = [...view.links].map(([name, l]) => ({ name, meshes: l.visual, anchor: l.obj }));
      view.nodes.push({ name: id, meshes: view.root, anchor: view.root });
      // Links are coloured here, by part, rather than by RobotView's own hover colour.
      const highlight = view.highlight.bind(view);
      view.highlight = (pick) => highlight(pick?.kind === 'link' ? null : pick);
      view.applyOpacity = () => {}; // see-through parts are done here too (paint), and it would undo them
    } else {
      const entry = library().get(url);
      await entry.promise;
      if (entry.state !== 'ok') throw new Error(entry.error);
      const v = entry.value;
      const object = v.kind === 'geometry'
        ? new THREE.Mesh(v.geometry, new THREE.MeshStandardMaterial({ color: v.geometry.hasColors ? 0xffffff : 0xc7c7c7, vertexColors: !!v.geometry.hasColors, flatShading: !!v.flat, roughness: 0.55, metalness: 0.05 }))
        : v.object.clone(true);
      up ??= v.up;
      const upright = new THREE.Group();
      if (up === 'y') upright.rotation.x = Math.PI / 2;
      upright.add(object);
      object.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = o.receiveShadow = true;
        // Loaders share materials between meshes; here every part can look different.
        o.material = Array.isArray(o.material) ? o.material.map((x) => x.clone()) : o.material.clone();
      });
      view = new ModelView(id, upright);
    }
    view.root.position.set(...m.position);
    view.root.rotation.set(m.rotation[0] * DEG, m.rotation[1] * DEG, m.rotation[2] * DEG, 'ZYX');
    view.root.scale.setScalar(m.scale);
    return view;
  }

  // ---- parts and shapes ------------------------------------------------------------------------

  /** A part from the YAML file, or for a link in the text, straight from a name in the model. */
  addPart(id, def = null) {
    const hits = this.find(def?.match ?? [id]);
    if (!hits.length) return null;
    const meshes = new Set();
    for (const h of hits) h.meshes.traverse((o) => o.isMesh && isVisualMesh(o) && meshes.add(o));
    return this.register(id, def || defaultPart(id), meshes, hits[0].anchor);
  }

  /** What the models have under these names. Says so if there's nothing. */
  find(match) {
    const hits = this.views.flatMap((v) => v.nodes || []).filter((n) => match.some((p) => matches(p, n.name) || (n.alias && matches(p, n.alias))));
    if (!hits.length && this.views.length) {
      const names = [...new Set(this.views.flatMap((v) => v.nodes || []).map((n) => n.name).filter(Boolean))];
      this.errors.push(`No part called "${match.join(', ')}". This model has: ${names.slice(0, 40).join(', ')}${names.length > 40 ? '…' : ''}`);
    }
    return hits;
  }

  /** Mistakes in the names of joints and in hover and click views, which would otherwise only do nothing. */
  checkNames() {
    const check = (joints, where) => {
      for (const name of Object.keys(joints ?? {})) {
        if (!this.views.some((v) => v.values?.has(name))) this.errors.push(`${where}joints: no movable joint called "${name}"`);
      }
    };
    check(this.config.joints, '');
    for (const [id, { hover, click }] of [...this.config.parts, ...this.config.objects]) {
      for (const action of new Set([hover, click])) {
        check(action.joints, `${id}: ${action === hover ? 'hover' : 'click'}: `);
        const fit = action.view?.fit;
        if (fit && !this.parts.has(fit)) this.find([fit]);
      }
    }
  }

  register(id, def, meshes, anchor) {
    const box = new THREE.Box3();
    for (const m of meshes) box.union(meshBounds(m));
    const el = document.createElement('div');
    el.className = 'label3d label3d--part';
    el.appendChild(document.createElement('span'));
    const label = new CSS2DObject(el);
    label.center.set(0.5, 1); // stands on its point
    anchor.updateWorldMatrix(true, false);
    const at = def.labelAt ? new THREE.Vector3(...def.labelAt) : box.isEmpty() ? anchor.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
    label.position.copy(anchor.worldToLocal(at));
    anchor.add(label);
    const part = { id, def, meshes, label };
    this.parts.set(id, part);
    return part;
  }

  addObjects() {
    const loose = new THREE.Group();
    for (const [id, def] of this.config.objects) {
      const group = this.buildObject(def);
      group.name = id;
      group.userData.pick = { kind: 'link', name: id };
      group.traverse((o) => {
        if (!o.isMesh || !def.onTop) return;
        o.material.depthTest = false;
        o.renderOrder = 10;
      });
      loose.add(group);
      if (def.on) {
        const host = this.views.flatMap((v) => v.nodes || []).find((n) => matches(def.on, n.name));
        if (host) {
          host.anchor.updateWorldMatrix(true, false);
          host.anchor.attach(group); // placed in the scene, then moves with the part
        } else this.errors.push(`objects.${id}: no part called "${def.on}" to put it on`);
      }
      const meshes = new Set();
      group.traverse((o) => o.isMesh && meshes.add(o));
      this.register(id, def, meshes, group);
    }
    if (loose.children.length) {
      const view = new ModelView('objects', loose);
      delete view.root.userData.pick;
      view.nodes = null; // only reachable by id
      this.viewer.world.add(view.root);
      this.views.push(view);
    }
  }

  buildObject(def) {
    const group = new THREE.Group();
    const lit = () => new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.45, metalness: 0.05 });
    if (def.type === 'point') {
      group.position.set(...def.at);
      group.add(new THREE.Mesh(new THREE.SphereGeometry(def.size ? def.size / 2 : this.size * 0.012, 24, 16), lit()));
    } else if (def.type === 'plane') {
      group.position.set(...def.at);
      group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...def.normal).normalize());
      const [w, h] = def.size || [this.size, this.size];
      const material = new THREE.MeshBasicMaterial({ color: def.color, side: THREE.DoubleSide });
      group.add(new THREE.Mesh(new THREE.PlaneGeometry(w, h), material));
    } else {
      const points = def.points.map((p) => new THREE.Vector3(...p));
      if (def.arrow) {
        const tip = points.at(-1).clone();
        const along = tip.clone().sub(points.at(-2));
        const length = Math.min(this.size * 0.05, along.length() * 0.5);
        const head = new THREE.Mesh(new THREE.ConeGeometry(length * 0.35, length, 20).translate(0, -length / 2, 0), lit());
        head.position.copy(tip);
        head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize());
        group.add(head);
        points[points.length - 1].addScaledVector(along, -length * 0.9);
      }
      const dash = this.size * 0.015;
      const line = new Line2(
        new LineGeometry().setPositions(points.flatMap((p) => p.toArray())),
        new LineMaterial({ color: def.color, linewidth: def.width ?? 3, dashed: !!def.dashed, dashSize: dash, gapSize: dash }),
      );
      line.computeLineDistances();
      group.add(line);
    }
    return group;
  }

  /** The part a picked mesh belongs to: the smallest one, so a bolt wins over its assembly. */
  partOf(mesh) {
    let best = null;
    for (const p of this.parts.values()) if (p.meshes.has(mesh) && (!best || p.meshes.size <= best.meshes.size)) best = p;
    return best?.id ?? null;
  }

  // ---- looks -------------------------------------------------------------------------------------

  setColor(id, color) {
    const p = this.parts.get(id);
    if (p) p.def = { ...p.def, color };
  }

  /** @param {Array<{id, action}>} active parts with a hover or click action on, the last one winning */
  setActive(active) {
    this.active = active.filter((a) => this.parts.has(a.id));
    this.refresh();
  }

  /** Work out every part's looks from the YAML plus the active actions, and apply them. */
  refresh() {
    const looks = new Map(); // mesh -> look
    const fade = this.active.some((a) => a.action.fade);
    const add = (part, look) => {
      for (const m of part.meshes) looks.set(m, { ...looks.get(m), ...clean(look) });
    };
    if (fade) for (const v of this.views) v.root.traverse((o) => o.isMesh && isVisualMesh(o) && looks.set(o, { faded: true }));
    for (const p of this.parts.values()) add(p, { color: p.def.color, opacity: p.def.opacity, visible: p.def.visible });
    for (const { id, action } of this.active) {
      const p = this.parts.get(id);
      add(p, { color: action.color, opacity: action.opacity, visible: action.visible, highlight: action.highlight, faded: false });
    }
    // Meshes that had a look before go back to their own.
    for (const m of this.styled || []) if (!looks.has(m)) paint(m, {});
    for (const [m, look] of looks) paint(m, look);
    this.styled = new Set(looks.keys());

    for (const p of this.parts.values()) {
      const all = { label: p.def.label, color: p.def.color, visible: p.def.visible };
      for (const { id, action } of this.active) if (id === p.id) Object.assign(all, clean({ label: action.label, color: action.color, visible: action.visible }));
      p.label.visible = !!all.label && all.visible !== false;
      p.label.element.firstChild.textContent = all.label ?? '';
      p.label.element.style.setProperty('--part-color', all.color || '');
      p.label.element.classList.toggle('is-active', this.active.some((a) => a.id === p.id));
    }
    this.setJoints(Object.assign({}, this.config.joints, ...this.active.map((a) => a.action.joints)));
  }

  // ---- joints --------------------------------------------------------------------------------------

  /** Degrees (or metres for sliding joints), for every robot with a joint called that. Only joints whose wanted value changed move, so dragged ones stay. */
  setJoints(wanted) {
    const names = new Set([...Object.keys(this.wantedJoints), ...Object.keys(wanted)]);
    for (const name of names) {
      const value = wanted[name] ?? 0;
      if (value === this.wantedJoints[name]) continue;
      this.views.forEach((view, i) => {
        if (!view.values?.has(name)) return;
        this.jointTargets.set(`${i}/${name}`, { view, name, value: view.joints.get(name).data.type === 'prismatic' ? value : value * DEG });
      });
    }
    this.wantedJoints = { ...wanted };
  }

  /** Move joints a fraction of the way to where they should be. */
  stepJoints(k) {
    for (const [key, { view, name, value }] of this.jointTargets) {
      const goal = view.clampValue(name, value);
      const next = THREE.MathUtils.lerp(view.getValue(name), goal, k);
      const done = Math.abs(next - goal) < 1e-4;
      view.setValue(name, done ? goal : next);
      if (done) this.jointTargets.delete(key);
    }
  }

  /** A joint moved by hand stops going where it was going. */
  dragJoint(view, name, value) {
    this.jointTargets.delete(`${this.views.indexOf(view)}/${name}`);
    view.setValue(name, value);
  }

  // ---- views ---------------------------------------------------------------------------------------

  bounds() {
    return this.viewer.sceneBounds(this.views);
  }

  show(view, animate = true) {
    let box = this.bounds();
    if (view.fit) {
      const part = this.parts.get(view.fit) || this.addPart(view.fit);
      if (part) {
        box = new THREE.Box3();
        for (const m of part.meshes) box.union(meshBounds(m));
      }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
    if (Array.isArray(view.from)) {
      const target = view.to ? new THREE.Vector3(...view.to) : box.getCenter(new THREE.Vector3());
      const position = new THREE.Vector3(...view.from);
      position.sub(target).divideScalar(view.zoom ?? 1).add(target);
      return this.viewer.flyTo(position, target, animate);
    }
    const { position, target } = this.viewer.fitView(box, VIEWS[view.from], (view.zoom ?? 1) * 1.25); // slides are small: fill more of the view
    if (view.to) {
      const to = new THREE.Vector3(...view.to);
      position.add(to).sub(target);
      target.copy(to);
    }
    return this.viewer.flyTo(position, target, animate);
  }
}

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

function meshBounds(mesh) {
  mesh.updateWorldMatrix(true, false);
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
}

/** Make a mesh look like `look`; whatever it leaves out is as the file has it. */
function paint(mesh, { color, opacity, visible, highlight, faded }) {
  mesh.visible = visible !== false;
  for (const m of [mesh.material].flat()) {
    const base = (m.userData.base3d ??= {
      color: m.color?.clone(), emissive: m.emissive?.clone(), opacity: m.opacity, transparent: m.transparent,
      depthWrite: m.depthWrite, map: m.map, vertexColors: m.vertexColors, linewidth: m.linewidth,
    });
    const tint = color ?? (highlight ? DOT_RED : null);
    if (m.color) tint === null ? m.color.copy(base.color) : m.color.set(tint);
    if (m.emissive) highlight ? m.emissive.set(tint).multiplyScalar(0.45) : m.emissive.copy(base.emissive);
    if (m.isLineMaterial) m.linewidth = base.linewidth * (highlight ? 2 : 1);
    const alpha = Math.min(opacity ?? base.opacity, faded ? FADED : 1);
    const transparent = base.transparent || alpha < 0.999;
    // Textures and vertex colours would tint the part's colour.
    const map = tint === null ? base.map : null;
    const vertexColors = tint === null && base.vertexColors;
    if (m.map !== map || m.vertexColors !== vertexColors || m.transparent !== transparent) m.needsUpdate = true;
    if ('map' in m) m.map = map;
    m.vertexColors = vertexColors;
    m.transparent = transparent;
    m.opacity = alpha;
    m.depthWrite = base.depthWrite && alpha >= 0.999;
    if (mesh.userData.castShadow3d === undefined) mesh.userData.castShadow3d = mesh.castShadow;
    mesh.castShadow = mesh.userData.castShadow3d && alpha > 0.35;
  }
}
