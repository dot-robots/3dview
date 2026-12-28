import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { MOVABLE_TYPES } from '../urdf/parser.js';
import { distinctColors } from './colors.js';
import { showDensity } from './density.js';
import { setWires } from './wires.js';
import { formatMass, linkInertias, linkMasses, massColors } from './masses.js';
import {
  createConnection,
  createFrameTriad,
  DOT_RED,
  createJointMarker,
  createLimitMarker,
  setMarkerHighlight,
  disposeTree,
} from './markers.js';

const DEFAULT_VISUAL_RGBA = [0.78, 0.78, 0.78, 1];
const WIRE_COLOR = 0x6b7683;
const HOVER_EMISSIVE = new THREE.Color(0x5a1212);

export const DEFAULT_DISPLAY = {
  links: true,
  collision: false,
  joints: true,
  frames: false,
  limits: true,
  softLimits: true, // the safety controller's, on the limit markers
  names: false,
  connections: false, // lines between the frames
  partColors: false, // every part in a color of its own (partColors), instead of the file's
  masses: false, // each part's mass at its center of mass, and in its color (masses.js)
  inertias: false, // a solid box for each part that's as hard to turn as it is (masses.js)
  density: false, // a heat map of how tightly packed the triangles are, in place of the materials (density.js)
  heatCells: 192, // its resolution: cells along the longest side. heat.cells is what it became
  heatKeep: { from: 0, to: 1, rest: 0 }, // which colors of it are drawn, and how much of the others
  wire: 'off', // only the edges of the triangles: 'plain', or 'colors' for those the surface would have; 'surface': on the faces; 'points': only the corners
  opacity: 1,
  markerScale: 1,
};

const COLLISION_OPACITY = 0.35;

export function applyOrigin(obj, origin) {
  obj.position.set(...origin.xyz);
  // URDF rpy = fixed-axis roll/pitch/yaw = R = Rz(yaw) * Ry(pitch) * Rx(roll)
  obj.quaternion.setFromEuler(new THREE.Euler(origin.rpy[0], origin.rpy[1], origin.rpy[2], 'ZYX'));
}

function asOrigin(m) {
  const e = new THREE.Euler().setFromRotationMatrix(m, 'ZYX');
  return { xyz: new THREE.Vector3().setFromMatrixPosition(m).toArray(), rpy: [e.x, e.y, e.z] };
}

/** Effective limits for a joint, or null when it has none (continuous / missing). */
export function jointLimits(j) {
  if (j.type === 'continuous') return null;
  if ((j.type === 'revolute' || j.type === 'prismatic') && j.limit) return { lower: j.limit.lower, upper: j.limit.upper };
  return null;
}

/** The safety controller's limits for a joint that can move, or null. */
export function softLimits(j) {
  return (MOVABLE_TYPES.has(j.type) && j.safety?.soft) || null;
}

/** Center-of-mass marker: the classic black/white quartered ball. */
function createComMarker(size) {
  const g = new THREE.Group();
  const r = size * 0.45;
  const mats = [new THREE.MeshBasicMaterial({ color: 0x111111, depthTest: false }), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })];
  for (let i = 0; i < 8; i++) {
    const geo = new THREE.SphereGeometry(r, 8, 6, (i % 4) * (Math.PI / 2), Math.PI / 2, i < 4 ? 0 : Math.PI / 2, Math.PI / 2);
    const m = new THREE.Mesh(geo, mats[(i + (i < 4 ? 0 : 1)) % 2]);
    m.userData.ownGeometry = true;
    m.renderOrder = 12;
    g.add(m);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.25, r * 0.08, 6, 32), new THREE.MeshBasicMaterial({ color: DOT_RED, depthTest: false }));
  ring.userData.ownGeometry = true;
  ring.renderOrder = 12;
  g.add(ring);
  return g;
}

/** The solid box with a link's mass and inertia, where those are. Null if there's none. */
function createInertiaBox({ size, axes, problem }, origin) {
  if (!size) return null;
  const color = problem ? 0xe0a100 : 0x2f6fd0;
  const geometry = new THREE.BoxGeometry(...size.map((v) => Math.max(v, 1e-4)));
  const onTop = { color, depthTest: false, transparent: true };
  const box = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ ...onTop, opacity: 0.22 }));
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial(onTop));
  box.renderOrder = 11;
  edges.renderOrder = 11.5;
  for (const o of [box, edges]) o.userData.ownGeometry = true;
  const g = new THREE.Group();
  applyOrigin(g, origin);
  g.quaternion.multiply(new THREE.Quaternion().setFromRotationMatrix(axes));
  return g.add(box, edges);
}

/** The link a mesh belongs to. */
function partOf(o) {
  while (o && !o.userData.pick) o = o.parent;
  return o?.userData.pick.name;
}

/** Bounds in the world, without the loose lines and points some files have, unless there's nothing else. */
export function meshBounds(root) {
  const box = new THREE.Box3();
  const corner = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const { position } = o.geometry.attributes;
    for (let i = 0; i < (position?.count ?? 0); i++) box.expandByPoint(o.getVertexPosition(i, corner).applyMatrix4(o.matrixWorld));
  });
  return box.isEmpty() ? box.setFromObject(root, true) : box;
}

/** Part of the model itself: not a joint marker, frame or collision shape. */
export function isVisualMesh(o) {
  for (let p = o; p; p = p.parent) if (p.userData.pick) return p.userData.pick.kind === 'link' && !p.userData.pick.collision;
  return false;
}

function makeLabel(text, kind) {
  const el = document.createElement('div');
  el.className = `label3d label3d--${kind}`;
  const span = document.createElement('span');
  span.textContent = text;
  el.appendChild(span);
  const obj = new CSS2DObject(el);
  obj.visible = false;
  return obj;
}

/**
 * Three.js scene graph for one parsed URDF model.
 *
 *   link.obj ─┬─ visual / collision groups
 *             ├─ frame triad + label
 *             ├─ line to the child's frame
 *             └─ joint.origin (fixed <origin> transform) ─┬─ joint marker + limit marker + label
 *                                                         └─ joint.motion (q applied here) ── child link.obj
 */
export class RobotView {
  constructor(model, meshLib, { display = DEFAULT_DISPLAY, respectLimits = true, onUpdate = () => {} } = {}) {
    this.model = model;
    this.meshLib = meshLib;
    this.display = { ...display };
    this.respectLimits = respectLimits;
    this.onUpdate = onUpdate;
    this.root = new THREE.Group();
    this.root.name = model.name;
    this.root.userData.robotView = this;
    this.pin = { joint: null, frame: null, collision: null }; // what the editor cursor is on
    this.xrayed = new Set();
    this.masses = null; // see linkMasses, while display.masses is on
    this.inertias = null; // see linkInertias, while display.inertias is on
    this.heat = null; // see showDensity, while display.density is on
    this.shapeLooks = {}; // see setShapeLooks
    this.clashing = null; // names of the links that collide, which are see-through
    this.comMarker = null;
    this.links = new Map();
    // Part name -> color, for display.partColors. Links with nothing to see have none.
    this.partColors = distinctColors([...model.links].filter(([, l]) => l.visuals.length).map(([name]) => name));
    this.joints = new Map();
    this.values = new Map(); // independent joint name -> value
    this.meshErrors = [];
    this.highlighted = null;
    this.activeJoint = null;
    this.disposed = false;
    this.collisionColor = new THREE.Color(DOT_RED); // the same one in all their materials: they change color together

    const pending = [];
    this.build(pending);
    this.baseSize = this.computeBaseSize();
    this.rebuildMarkers();
    this.applyDisplay();
    for (const name of this.joints.keys()) this.applyJoint(name);
    this.ready = Promise.all(pending).then(() => {
      if (this.disposed) return;
      this.localBox = null;
      this.baseSize = this.computeBaseSize();
      this.clearMasses();
      this.clearInertias();
      this.clearDensity();
      this.rebuildMarkers();
      this.applyDisplay();
      this.onUpdate();
    });
  }

  // ---- construction ------------------------------------------------------------

  build(pending) {
    const { model } = this;
    for (const [name, link] of model.links) {
      const obj = new THREE.Group();
      obj.name = name;
      const visual = new THREE.Group();
      const collision = new THREE.Group();
      visual.userData.pick = { kind: 'link', name };
      collision.userData.pick = { kind: 'link', name, collision: true };
      const add = (group, kind) => (el, i) => {
        const shape = this.buildGeometry(el, kind, pending);
        shape.userData.shape = `${name} ${kind} ${i}`;
        group.add(shape);
      };
      link.visuals.forEach(add(visual, 'visual'));
      link.collisions.forEach(add(collision, 'collision'));

      const frame = createFrameTriad();
      frame.userData.pick = { kind: 'frame', name };
      const label = makeLabel(name, 'link');
      obj.add(visual, collision, frame, label);
      this.links.set(name, { data: link, obj, visual, collision, frame, label });
    }

    for (const [name, j] of model.joints) {
      const origin = new THREE.Group();
      origin.name = `${name}__origin`;
      applyOrigin(origin, j.origin);
      const motion = new THREE.Group();
      motion.name = `${name}__motion`;
      origin.add(motion);
      motion.add(this.links.get(j.child).obj);
      this.links.get(j.parent).obj.add(origin);

      const marker = createJointMarker(j, this.jointColors(j));
      marker.userData.pick = { kind: 'joint', name };
      const label = makeLabel(name, 'joint');
      origin.add(marker, label);
      const connection = createConnection();
      this.links.get(j.parent).obj.add(connection.group);
      if (!j.mimic && MOVABLE_TYPES.has(j.type)) this.values.set(name, 0);
      this.joints.set(name, {
        data: j,
        origin,
        motion,
        marker,
        label,
        connection,
        limit: null,
        axis: new THREE.Vector3(...j.axis),
      });
    }

    for (const r of model.roots) this.root.add(this.links.get(r).obj);
  }

  buildGeometry(el, kind, pending) {
    const g = new THREE.Group();
    applyOrigin(g, el.origin);
    const geo = el.geometry;
    if (!geo) return g;
    const mat = kind === 'visual' ? this.visualMaterial(el.material) : this.collisionMaterial();

    let geometry = null;
    switch (geo.type) {
      case 'box':
        geometry = new THREE.BoxGeometry(...geo.size);
        break;
      case 'cylinder':
        geometry = new THREE.CylinderGeometry(geo.radius, geo.radius, geo.length, 40).rotateX(Math.PI / 2);
        break;
      case 'capsule':
        geometry = new THREE.CapsuleGeometry(geo.radius, geo.length, 8, 24).rotateX(Math.PI / 2);
        break;
      case 'sphere':
        geometry = new THREE.SphereGeometry(geo.radius, 40, 24);
        break;
      case 'mesh': {
        const holder = new THREE.Group();
        holder.scale.set(...geo.scale);
        g.add(holder);
        this.attachMesh(holder, geo.filename, mat, kind, el.material, pending);
        return g;
      }
    }
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.userData.ownGeometry = true;
    if (kind === 'visual') {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    g.add(mesh);
    return g;
  }

  collisionMaterial() {
    const look = { transparent: true, opacity: COLLISION_OPACITY, depthWrite: false, roughness: 0.8 };
    return Object.assign(new THREE.MeshStandardMaterial(look), { color: this.collisionColor });
  }

  visualMaterial(m) {
    const rgba = m?.color || (m?.texture ? [1, 1, 1, 1] : DEFAULT_VISUAL_RGBA);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
    mat.color.setRGB(rgba[0], rgba[1], rgba[2], THREE.SRGBColorSpace);
    mat.userData.baseOpacity = rgba[3];
    if (m?.texture) mat.map = this.meshLib.loadTexture(m.texture);
    return mat;
  }

  /** A mesh file's own colors go before the URDF's (exporters write white there), unless the material says `recolored`. */
  attachMesh(holder, filename, mat, kind, material, pending) {
    const entry = this.meshLib.get(filename);
    const fill = () => {
      if (this.disposed) return;
      if (entry.state !== 'ok') {
        if (!this.meshErrors.some((e) => e.filename === filename)) this.meshErrors.push({ filename, error: entry.error });
        return;
      }
      const v = entry.value;
      let obj;
      if (v.kind === 'geometry') {
        if (v.geometry.hasColors && !material?.color && kind === 'visual') {
          mat.vertexColors = true;
          mat.color.set(0xffffff);
        }
        if (v.flat) mat.flatShading = true;
        obj = new THREE.Mesh(v.geometry, mat);
      } else {
        obj = v.object.clone(true);
        obj.traverse((o) => {
          if (!o.isMesh) return;
          if (kind === 'visual' && v.ownMaterials && !material?.recolored) {
            const cloneMat = (src) => {
              const c = src.clone();
              c.userData.baseOpacity = src.opacity;
              c.userData.baseTransparent = src.transparent;
              return c;
            };
            o.material = Array.isArray(o.material) ? o.material.map(cloneMat) : cloneMat(o.material);
          } else {
            o.material = mat;
          }
        });
      }
      obj.traverse((o) => {
        if (o.isMesh && kind === 'visual') {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      holder.add(obj);
      this.applyOpacity(obj);
      if (kind === 'visual') this.applyPartColors(obj);
      if (this.highlighted?.kind === 'link') this.setLinkHighlight(this.highlighted.name, true);
    };
    if (entry.state === 'loading') pending.push(entry.promise.then(fill));
    else fill();
  }

  computeBaseSize() {
    // Measure at the zero pose so marker sizes don't jump around as joints move.
    for (const j of this.joints.values()) {
      j.motion.position.set(0, 0, 0);
      j.motion.quaternion.identity();
    }
    const box = this.visualBounds();
    for (const name of this.joints.keys()) this.applyJoint(name);
    const size = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length();
    if (size > 1e-6) return THREE.MathUtils.clamp(size * 0.07, 0.005, 2);
    // No geometry: size markers from how far apart the frames are.
    const pts = new THREE.Box3();
    this.root.updateWorldMatrix(true, true);
    for (const l of this.links.values()) pts.expandByPoint(l.obj.getWorldPosition(new THREE.Vector3()));
    const spread = pts.isEmpty() ? 0 : pts.getSize(new THREE.Vector3()).length();
    return spread > 1e-6 ? THREE.MathUtils.clamp(spread * 0.1, 0.005, 2) : 0.05;
  }

  /** Bounds of everything a user would consider "the robot". */
  visualBounds() {
    this.root.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    for (const l of this.links.values()) {
      if (l.visual.children.length) box.union(meshBounds(l.visual));
      else box.expandByPoint(l.obj.getWorldPosition(new THREE.Vector3()));
    }
    return box;
  }

  /** Cheap world bounds for following moving robots: the cached local box moved with the root. */
  roughBounds() {
    if (!this.localBox) {
      this.root.updateWorldMatrix(true, true);
      const inv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
      this.localBox = this.visualBounds().applyMatrix4(inv);
    }
    this.root.updateWorldMatrix(true, false);
    return this.localBox.clone().applyMatrix4(this.root.matrixWorld);
  }

  /** While parts have colors of their own: the two that a joint is between. Gray for one with nothing to see. */
  jointColors({ parent, child }) {
    return this.display.partColors ? [parent, child].map((name) => this.partColors.get(name) ?? 0x9a9a9a) : null;
  }

  rebuildMarkers() {
    const s = this.baseSize * this.display.markerScale;
    for (const l of this.links.values()) l.frame.scale.setScalar(s * 1.6);
    for (const [name, j] of this.joints) {
      j.origin.remove(j.marker);
      disposeTree(j.marker);
      j.marker = createJointMarker(j.data, this.jointColors(j.data));
      j.marker.userData.pick = { kind: 'joint', name };
      j.origin.add(j.marker);
      j.marker.scale.setScalar(s);
      this.updateConnection(j);
      if (j.limit) {
        j.origin.remove(j.limit.group);
        disposeTree(j.limit.group);
        j.limit = null;
      }
      if (MOVABLE_TYPES.has(j.data.type)) {
        j.limit = createLimitMarker(j.data, s * 1.15, jointLimits(j.data), this.display.softLimits ? softLimits(j.data) : null);
        j.limit.group.userData.pick = { kind: 'joint', name, handle: true };
        j.origin.add(j.limit.group);
        this.updateLimitMarker(name);
      }
    }
    if (this.highlighted?.kind === 'joint') this.setJointHighlight(this.highlighted.name, true);
    this.xrayed.clear();
    this.refreshXray();
    this.applyDisplay();
  }

  // ---- joints --------------------------------------------------------------------

  /** Follow mimic chains to the independent joint driving `name`. */
  resolveMimic(name) {
    let factor = 1;
    let offset = 0;
    let j = this.joints.get(name)?.data;
    while (j?.mimic) {
      offset += factor * j.mimic.offset;
      factor *= j.mimic.multiplier;
      j = this.joints.get(j.mimic.joint)?.data;
    }
    return { master: j?.name, factor, offset };
  }

  getValue(name) {
    const j = this.joints.get(name)?.data;
    if (!j || !MOVABLE_TYPES.has(j.type)) return 0;
    if (!j.mimic) return this.values.get(name) ?? 0;
    const { master, factor, offset } = this.resolveMimic(name);
    return (this.values.get(master) ?? 0) * factor + offset;
  }

  clampValue(name, v) {
    const j = this.joints.get(name)?.data;
    const lim = j && jointLimits(j);
    if (!this.respectLimits || !lim) return v;
    return Math.min(lim.upper, Math.max(lim.lower, v));
  }

  isOutOfLimits(name) {
    const j = this.joints.get(name)?.data;
    const lim = j && jointLimits(j);
    if (!lim) return false;
    const v = this.getValue(name);
    return v < lim.lower - 1e-9 || v > lim.upper + 1e-9;
  }

  /** Within the hard limits, but where the safety controller holds the joint back (if soft limits are shown). */
  isPastSoftLimits(name) {
    const soft = this.display.softLimits && softLimits(this.joints.get(name).data);
    const v = this.getValue(name);
    return !!soft && !this.isOutOfLimits(name) && (v < soft.lower - 1e-9 || v > soft.upper + 1e-9);
  }

  /** Set an independent joint's value (mimic followers update too). Returns the applied value. */
  setValue(name, value, { clamp = true } = {}) {
    if (!this.values.has(name) || !Number.isFinite(value)) return this.getValue(name);
    const v = clamp ? this.clampValue(name, value) : value;
    this.values.set(name, v);
    for (const [jn, j] of this.joints) if (jn === name || (j.data.mimic && this.resolveMimic(jn).master === name)) this.applyJoint(jn);
    return v;
  }

  setRespectLimits(on) {
    this.respectLimits = on;
    if (on) for (const name of this.values.keys()) this.setValue(name, this.values.get(name));
  }

  applyJoint(name) {
    const j = this.joints.get(name);
    const v = this.getValue(name);
    if (j.data.type === 'revolute' || j.data.type === 'continuous') {
      j.motion.quaternion.setFromAxisAngle(j.axis, v);
    } else if (j.data.type === 'prismatic') {
      j.motion.position.copy(j.axis).multiplyScalar(v);
      this.updateConnection(j);
    }
    this.updateLimitMarker(name);
  }

  /** The line reaches to the child's frame, which a sliding joint moves. */
  updateConnection(j) {
    const to = j.motion.position.clone().applyQuaternion(j.origin.quaternion).add(j.origin.position);
    j.connection.update(to, (this.baseSize || 0) * this.display.markerScale);
  }

  updateLimitMarker(name) {
    const j = this.joints.get(name);
    if (j?.limit) j.limit.update(this.getValue(name), this.isOutOfLimits(name));
  }

  /** Nearest movable joint at or above a link, for mouse dragging. */
  findDriveJoint(linkName) {
    let jn = this.model.parentJoint.get(linkName);
    while (jn) {
      const j = this.joints.get(jn).data;
      if (MOVABLE_TYPES.has(j.type)) return jn;
      jn = this.model.parentJoint.get(j.parent);
    }
    return null;
  }

  // ---- display -------------------------------------------------------------------

  setDisplay(partial) {
    const rebuild = ['markerScale', 'softLimits', 'partColors'].some((k) => partial[k] !== undefined && partial[k] !== this.display[k]);
    Object.assign(this.display, partial);
    if (rebuild) {
      this.clearMasses();
      this.rebuildMarkers();
    }
    this.applyDisplay();
  }

  /**
   * Looks of single shapes that go before the general ones, in place of all earlier ones.
   * looks: { '<link> visual 0': 0.4, '<link> collision 1': 0 }, by their place in the URDF: opacity, where 0 is hidden
   */
  setShapeLooks(looks) {
    this.shapeLooks = { ...looks };
    this.applyDisplay();
  }

  /** How solid the shape of a mesh is drawn, apart from its material's own alpha. */
  opacityOf(mesh) {
    let shape = mesh;
    while (shape && !shape.userData.shape) shape = shape.parent;
    const look = this.shapeLooks[shape?.userData.shape];
    if (look !== undefined) return look;
    if (!isVisualMesh(mesh)) return COLLISION_OPACITY;
    return this.display.opacity * (this.clashing?.has(partOf(mesh)) ? 0.3 : 1);
  }

  clearMasses() {
    for (const l of this.links.values()) {
      if (!l.mass) continue;
      l.mass.traverse((o) => o.isCSS2DObject && o.element.remove());
      l.mass.removeFromParent();
      disposeTree(l.mass);
      l.mass = null;
    }
    this.masses = null;
  }

  showMasses() {
    if (this.display.masses === !!this.masses) return;
    this.clearMasses();
    if (!this.display.masses) return;
    this.masses = linkMasses(this);
    this.massColors = massColors(this.masses);
    for (const [name, m] of this.masses) {
      const l = this.links.get(name);
      l.mass = new THREE.Group();
      if (m.mass) l.mass.position.set(...l.data.inertial.origin.xyz);
      else l.mass.position.copy(l.obj.worldToLocal(meshBounds(l.data.visuals.length ? l.visual : l.collision).getCenter(new THREE.Vector3())));
      if (m.mass) l.mass.add(createComMarker(this.baseSize * this.display.markerScale * 0.7));
      const label = makeLabel(`${formatMass(m.mass)}${m.problem && m.mass ? '?' : ''}`, `mass${m.problem ? ` label3d--mass-${m.problem}` : ''}`);
      label.visible = true;
      l.mass.add(label);
      l.obj.add(l.mass);
    }
  }

  clearInertias() {
    for (const l of this.links.values()) {
      if (!l.inertia) continue;
      l.inertia.removeFromParent();
      disposeTree(l.inertia);
      l.inertia = null;
    }
    this.inertias = null;
  }

  showInertias() {
    if (this.display.inertias === !!this.inertias) return;
    this.clearInertias();
    if (!this.display.inertias) return;
    this.inertias = linkInertias(this);
    for (const [name, inertia] of this.inertias) {
      const l = this.links.get(name);
      l.inertia = createInertiaBox(inertia, l.data.inertial?.origin);
      if (l.inertia) l.obj.add(l.inertia);
    }
  }

  clearDensity() {
    this.heat?.remove();
    this.heat = null;
  }

  showDensity() {
    const on = this.display.density && this.display.wire !== 'plain';
    this.heat?.keep(this.display.heatKeep);
    if (on === !!this.heat && (!on || this.heat.wanted === this.display.heatCells)) return;
    const lit = this.highlighted;
    this.highlight(null); // that's in the materials
    this.clearDensity();
    if (on) {
      const meshes = [];
      const size = this.visualBounds().getSize(new THREE.Vector3());
      for (const l of this.links.values()) l.visual.traverse((o) => o.isMesh && meshes.push(o));
      this.heat = showDensity(meshes, Math.max(size.x, size.y, size.z), this.display.heatCells);
      this.heat.keep(this.display.heatKeep);
    }
    this.highlight(lit);
  }

  applyDisplay() {
    const d = this.display;
    this.showDensity();
    this.showMasses();
    this.showInertias();
    const pin = this.pin;
    const show = (group, on) => {
      for (const shape of group.children) {
        const look = this.shapeLooks[shape.userData.shape];
        shape.visible = look === undefined ? on : look > 0;
      }
      group.visible = on || group.children.some((shape) => shape.visible);
    };
    for (const [name, l] of this.links) {
      show(l.visual, d.links);
      show(l.collision, d.collision || pin.collision === name || (this.clashShapes === 'collision' && !!this.clashing?.has(name)));
      l.frame.visible = d.frames || pin.frame === name;
      l.label.visible = d.names && (d.frames || d.links);
    }
    for (const [name, j] of this.joints) {
      j.marker.visible = d.joints || pin.joint === name;
      if (j.limit) j.limit.group.visible = d.limits || this.activeJoint === name || pin.joint === name;
      j.label.visible = d.names && d.joints;
      j.connection.group.visible = d.connections;
    }
    for (const l of this.links.values()) for (const group of [l.visual, l.collision]) this.applyOpacity(group);
    for (const l of this.links.values()) this.applyPartColors(l.visual);
  }

  /** As wires or not, and the part's own color (display.partColors) or its mass's, or back to what the file says. */
  applyPartColors(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const colors = this.display.masses ? this.massColors : this.display.partColors ? this.partColors : null;
      const want = this.display.wire === 'plain' ? WIRE_COLOR : colors?.get(partOf(o)) ?? null;
      for (const m of [o.material].flat()) {
        if ((m.userData.partColor ?? null) === want || !m.color) continue;
        const base = (m.userData.baseLook ??= { color: m.color.clone(), map: m.map, vertexColors: m.vertexColors });
        m.userData.partColor = want;
        if (want) m.color.set(want);
        else m.color.copy(base.color);
        // Textures and vertex colors would tint it.
        if (base.map) m.map = want ? null : base.map;
        m.vertexColors = !want && base.vertexColors;
        m.needsUpdate = true;
      }
      setWires(o, this.display.wire, !!this.heat);
    });
  }

  /** See CollisionCheck. `links`: a Set of names, or null; `shapes`: 'visual' or 'collision'. */
  setClashing(links, shapes = 'visual') {
    const names = (set) => [...(set || [])].join('\n');
    if (names(links) === names(this.clashing) && shapes === this.clashShapes) return;
    this.clashing = links;
    this.clashShapes = shapes;
    // Collision shapes are red, as the overlap is: blue while they're what is checked.
    this.collisionColor.set(links && shapes === 'collision' ? 0x2f6fd0 : DOT_RED);
    this.applyDisplay();
  }

  /**
   * The joint being hovered/dragged. Its position + limit marker (and axis) is drawn
   * on top of the meshes and shown even when limit markers are switched off, so you
   * can always see where it is and how far it can go.
   */
  setActiveJoint(name) {
    if (this.activeJoint === name) return;
    this.activeJoint = name;
    this.refreshXray();
    this.applyDisplay();
  }

  /** Draw the active (hovered/dragged) and editor-pinned joints on top of the meshes. */
  refreshXray() {
    const want = new Set([this.activeJoint, this.pin.joint].filter((n) => n && this.joints.has(n)));
    for (const n of this.xrayed) if (!want.has(n) && this.joints.has(n)) this.setXray(this.joints.get(n), false);
    for (const n of want) this.setXray(this.joints.get(n), true);
    this.xrayed = want;
  }

  /**
   * Show what the editor cursor is on. `target` comes from the editor:
   *   {kind: 'link'|'visual'|'collision'|'inertial'|'joint'|'material', name, link, index}
   * Returns the objects the viewer should outline.
   */
  setEditorTarget(target) {
    this.pin = { joint: null, frame: null, collision: null };
    if (this.comMarker) {
      this.comMarker.removeFromParent();
      disposeTree(this.comMarker);
      this.comMarker = null;
    }
    const outline = [];
    const t = target || {};
    const link = this.links.get(t.link ?? t.name);
    switch (t.kind) {
      case 'link':
        if (link) {
          this.pin.frame = t.name;
          if (link.visual.children.length) outline.push(link.visual);
        }
        break;
      case 'visual':
        if (link) {
          this.pin.frame = t.link;
          const v = link.visual.children[t.index];
          if (v) outline.push(v);
        }
        break;
      case 'collision':
        if (link) {
          this.pin.collision = t.link;
          const c = link.collision.children[t.index];
          if (c) outline.push(c);
        }
        break;
      case 'inertial':
        if (link?.data.inertial) {
          this.pin.frame = t.link;
          this.comMarker = createComMarker(this.baseSize * this.display.markerScale);
          this.comMarker.position.set(...link.data.inertial.origin.xyz);
          link.obj.add(this.comMarker);
          outline.push(this.comMarker);
        }
        break;
      case 'joint': {
        const j = this.joints.get(t.name);
        if (j) {
          this.pin.joint = t.name;
          // The part this joint moves.
          const child = this.links.get(j.data.child);
          if (child?.visual.children.length) outline.push(child.visual);
        }
        break;
      }
      case 'material':
        for (const [, l] of this.links) {
          l.data.visuals.forEach((v, i) => {
            if (v.material?.name === t.name && l.visual.children[i]) outline.push(l.visual.children[i]);
          });
        }
        break;
    }
    this.refreshXray();
    this.applyDisplay();
    return outline;
  }

  setXray(j, on) {
    for (const g of [j.marker, j.limit?.group]) {
      if (!g?.userData.onTop) g?.traverse((o) => {
        if (!o.isMesh || !o.material.visible) return;
        o.material.depthTest = !on;
        o.renderOrder = on ? 10 : 0;
      });
    }
  }

  applyOpacity(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const op = this.opacityOf(o);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        const base = m.userData.baseOpacity ?? 1;
        const opacity = base * op;
        const transparent = opacity < 0.999 || !!m.userData.baseTransparent;
        if (m.transparent !== transparent) m.needsUpdate = true;
        m.transparent = transparent;
        m.opacity = opacity;
        m.depthWrite = !transparent;
      }
      o.castShadow = op > 0.35 && isVisualMesh(o);
    });
  }

  // ---- hover highlight ---------------------------------------------------------------

  highlight(pick) {
    const same = (a, b) => a && b && a.kind === b.kind && a.name === b.name;
    if (same(pick, this.highlighted)) return;
    if (this.highlighted) this.setHighlight(this.highlighted, false);
    this.highlighted = pick ? { kind: pick.kind, name: pick.name } : null;
    if (this.highlighted) this.setHighlight(this.highlighted, true);
  }

  setHighlight(pick, on) {
    if (pick.kind === 'link') this.setLinkHighlight(pick.name, on);
    else if (pick.kind === 'joint') this.setJointHighlight(pick.name, on);
    else if (pick.kind === 'frame') {
      const l = this.links.get(pick.name);
      if (l) setMarkerHighlight(l.frame, on);
    }
  }

  setLinkHighlight(name, on) {
    const l = this.links.get(name);
    if (!l) return;
    l.visual.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m.emissive) continue;
        if (m.userData.baseEmissive === undefined) m.userData.baseEmissive = m.emissive.getHex();
        if (on) m.emissive.copy(HOVER_EMISSIVE);
        else m.emissive.setHex(m.userData.baseEmissive);
      }
    });
  }

  setJointHighlight(name, on) {
    const j = this.joints.get(name);
    if (!j) return;
    setMarkerHighlight(j.marker, on);
    if (j.limit) setMarkerHighlight(j.limit.group, on);
  }

  /** Transform of a link relative to the robot root, from the current joint values. */
  linkMatrix(name) {
    const m = new THREE.Matrix4();
    const l = this.links.get(name);
    if (!l) return m;
    const chain = [];
    for (let o = l.obj; o && o !== this.root; o = o.parent) chain.push(o);
    for (let i = chain.length - 1; i >= 0; i--) {
      chain[i].updateMatrix();
      m.multiply(chain[i].matrix);
    }
    return m;
  }

  /** Where `link` is in `parent`'s frame with every joint at 0: the <origin> of a joint that would hold it there. */
  originIn(link, parent) {
    const pose = (name) => {
      const m = new THREE.Matrix4();
      const step = new THREE.Object3D();
      for (let jn = this.model.parentJoint.get(name); jn; jn = this.model.parentJoint.get(this.model.joints.get(jn).parent)) {
        applyOrigin(step, this.model.joints.get(jn).origin);
        step.updateMatrix();
        m.premultiply(step.matrix);
      }
      return m;
    };
    return asOrigin(pose(parent).invert().multiply(pose(link)));
  }

  /** The <origin> with which a joint would be at 0 where it is now. */
  originNow(name) {
    const { origin, motion } = this.joints.get(name);
    origin.updateMatrix();
    motion.updateMatrix();
    return asOrigin(origin.matrix.clone().multiply(motion.matrix));
  }

  // ---- info for tooltips -------------------------------------------------------------

  /** Pose of an object relative to the robot root, as xyz + rpy. */
  poseOf(obj) {
    this.root.updateWorldMatrix(true, true);
    const m = new THREE.Matrix4().copy(this.root.matrixWorld).invert().multiply(obj.matrixWorld);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    m.decompose(p, q, new THREE.Vector3());
    const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');
    return { xyz: [p.x, p.y, p.z], rpy: [e.x, e.y, e.z] };
  }

  dispose() {
    this.disposed = true;
    this.clearDensity();
    this.clearMasses();
    this.root.removeFromParent();
    for (const l of this.links.values()) l.label.removeFromParent();
    for (const j of this.joints.values()) j.label.removeFromParent();
    disposeTree(this.root);
  }
}
