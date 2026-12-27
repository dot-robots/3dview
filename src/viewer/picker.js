// Picking things on the robot with the mouse: faces, edges, corners, round holes and shafts. Measure and Align are built on it.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { edgeAt, faceOf, isCorner, surfaceAt, topologyOf } from './features.js';
import { WORLD, WorldGuides, worldAt } from './world.js';

const SNAP = 10; // px
const FRAME_SNAP = 40;
const EDGE = 1; // px, light around a dot: it's on a face of the same color
/** What a click picks: whatever is there (faces, edges, corners, holes), only whole faces, one triangle, the exact point, or a link's frame. */
export const PICK_MODES = ['any', 'face', 'triangle', 'point', 'frame'];
export const COLORS = { mark: 0xc026d3, hover: 0xe879f9, active: 0x2f6fd0, axes: [0xd63333, 0x2a9d4a, 0x2f6fd0] };

/** A picked thing in the world: { type, at (where it was clicked), … }. A circle stands for its center, a cylinder for its axis. */
export function placed(f, matrix) {
  if (f.world) return WORLD[f.world];
  const to = (v) => v && v.clone().applyMatrix4(matrix);
  const at = to(f.type === 'circle' ? f.center : f.at);
  return { type: f.type, at, a: to(f.a), b: to(f.b), normal: f.normal?.clone().transformDirection(matrix) };
}

export const onTop = { depthTest: false, transparent: true };

export class Picker {
  constructor(viewer, name) {
    this.viewer = viewer;
    this.mode = 'any'; // see PICK_MODES and setMode
    this.shafts = true; // a round side is picked as its axis, not as the flat piece that was clicked
    this.picks = []; // up to two
    this.replacing = null; // which of them the next click replaces, see replace
    this.hovered = null;
    this.group = new THREE.Group();
    this.group.name = name;
    viewer.scene.add(this.group);
    this.marks = new THREE.Group(); // on the parts
    this.group.add(this.marks);
    this.guides = new WorldGuides();
    this.group.add(this.guides);
    this.pointed = null; // see pointWorld
  }

  setEnabled(on) {
    if (on) this.viewer.setTool(this);
    else if (this.viewer.tool === this) this.viewer.setTool(null);
    if (!on) {
      this.clear();
      this.guides.visible = false; // no more updates
    } else this.drawMarks();
  }

  setMode(mode) {
    this.mode = mode;
    this.hovered = null;
    this.drawMarks();
  }

  clear() {
    this.picks = [];
    this.hovered = this.pointed = this.replacing = null;
    this.refresh();
  }

  /** What's picked changed. */
  refresh() {
    this.drawMarks();
  }

  add(found) {
    if (this.replacing !== null) this.picks[this.replacing] = found;
    else {
      if (this.picks.length === 2) this.picks = [];
      this.picks.push(found);
    }
    this.replacing = null;
    this.refresh();
  }

  /** The next pick takes the place of this one. The same one again, or null: it doesn't. */
  replace(i) {
    this.replacing = i === this.replacing ? null : i;
    this.refresh();
  }

  /** Pick a link's frame. */
  pickFrame(link) {
    this.add(this.frameOf(link));
  }

  frameOf(link) {
    return { type: 'frame', link, at: new THREE.Vector3(), shapes: shapesOf(this.view, link), key: `frame ${link}` };
  }

  /** Not picked any more. */
  unpick(i) {
    this.picks.splice(i, 1);
    this.replacing = null;
    this.refresh();
  }

  /** id: a key of WORLD. */
  pickWorld(id) {
    this.pointed = null; // picked now
    this.add({ type: 'world', world: id });
  }

  /** Light up one of the world's axes or planes, as when the mouse is on it in the 3D view. id: a key of WORLD, or null. */
  pointWorld(id) {
    this.pointed = id;
  }

  /** Can the world's axes and planes be picked now? */
  get offersWorld() {
    return true;
  }

  // ---- called by the viewer ----

  hover(x, y) {
    const found = x === null ? null : this.find(x, y);
    if (found?.key === this.hovered?.key && found?.key !== undefined) return;
    this.hovered = found;
    this.drawMarks();
  }

  click(x, y) {
    const found = this.find(x, y);
    if (found) this.add(found);
  }

  /** The robot was edited: is what was picked still there? It is if its part has the same shapes. */
  isGone(f) {
    return !f.world && (!this.view?.links.has(f.link) || shapesOf(this.view, f.link) !== f.shapes);
  }

  /** Every frame: the parts may have moved. */
  update() {
    const view = this.viewer.robot;
    if (view !== this.view) {
      this.view = view;
      this.hovered = null;
      if (this.picks.some((f) => this.isGone(f))) this.clear();
      else this.drawMarks();
    }
    if (!view) return;
    view.root.updateWorldMatrix(true, true);
    for (const m of this.marks.children) m.matrix.copy(view.links.get(m.userData.link).obj.matrixWorld);
    this.sizeDots();
    this.guides.show(this.worldSize(), this.offersWorld, [...this.picks, this.hovered].map((f) => f?.world).concat(this.pointed).filter(Boolean));
  }

  /** How far out the world's axes and planes are drawn: a bit past the robot. */
  worldSize() {
    const { min, max } = this.view.roughBounds();
    const far = Math.max(...[...min, ...max].map(Math.abs));
    return (Number.isFinite(far) && far * 1.25) || 1;
  }

  /** A picked thing, where it is now. */
  place(f) {
    return placed(f, f.world ? null : this.view.links.get(f.link).obj.matrixWorld);
  }

  // ---- finding ----

  /** The frame that's nearest on the screen, also when it's inside a part. */
  nearestFrame(x, y) {
    let best = null;
    for (const [link, { obj }] of this.view?.links || []) {
      const d = this.pixels(new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld), x, y);
      if (d < (best?.d ?? FRAME_SNAP)) best = { d, link };
    }
    return best && this.frameOf(best.link);
  }

  find(x, y) {
    if (this.mode === 'frame') {
      const frame = this.nearestFrame(x, y);
      if (frame) return frame;
    }
    let pick = this.viewer.pick(x, y);
    let world = null;
    if (!pick && this.view && this.offersWorld) {
      const id = worldAt(this.viewer.raycaster.ray, this.worldSize(), (p) => SNAP * 0.8 * this.viewer.metersPerPixel(p));
      if (id) world = { type: 'world', world: id, key: `world ${id}` };
      if (WORLD[id]?.b) return world; // a plane is behind everything: first look for a part close by
    }
    // Just beside a part: its outer edges and corners are easily missed.
    for (let i = 0; !pick && this.mode === 'any' && i < 8; i++) pick = this.viewer.pick(x + SNAP * 0.6 * Math.cos((i * Math.PI) / 4), y + SNAP * 0.6 * Math.sin((i * Math.PI) / 4));
    if (!pick || this.mode === 'frame') return world;
    const { robot } = pick;
    const link = pick.kind === 'joint' ? robot.joints.get(pick.name).data.child : pick.name;
    const { obj } = robot.links.get(link);
    const base = { link, shapes: shapesOf(robot, link) };
    const facesOnly = this.mode === 'face' || this.mode === 'triangle';
    if (pick.kind !== 'link') return facesOnly ? null : this.frameOf(link);
    const toLink = obj.matrixWorld.clone().invert();
    const at = pick.point.clone().applyMatrix4(toLink);
    const exact = { ...base, type: 'point', at };
    if (this.mode === 'point' || pick.faceIndex === undefined) return exact;
    const m = toLink.multiply(pick.object.matrixWorld); // from the mesh to the link
    const local = (p) => p.clone().applyMatrix4(m);
    const id = `${link} ${pick.object.id}`;
    const flat = (triangles, key) => {
      // From the corners, as a stretched mesh turns its normals.
      const [a, b, c] = triangles;
      const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      return normal.lengthSq() ? { ...base, type: 'face', at, normal, triangles, key: `${id} ${key}` } : exact;
    };
    const piece = (whole) => flat(faceOf(pick.object.geometry, pick.faceIndex, whole).map(local), `piece ${pick.faceIndex}`);
    if (this.mode === 'triangle') return piece(false);
    const topo = topologyOf(pick.object.geometry);
    if (!topo) return facesOnly ? piece(true) : exact;

    const scale = Math.cbrt(Math.abs(m.determinant()));
    const surface = surfaceAt(topo, pick.faceIndex);
    const near = !facesOnly && this.nearestEdge(topo, surface.edges, pick.object.matrixWorld, x, y, pick.point);
    if (near) {
      for (const p of [near.edge.a, near.edge.b]) {
        if (isCorner(topo, near.edge, p) && this.pixels(topo.points[p].clone().applyMatrix4(pick.object.matrixWorld), x, y) < SNAP) {
          return { ...base, type: 'corner', at: local(topo.points[p]), key: `${id} corner ${p}` };
        }
      }
      const e = edgeAt(topo, near.edge);
      const onEdge = near.point.applyMatrix4(obj.matrixWorld.clone().invert());
      if (e?.type === 'edge') {
        const [a, b] = [local(e.a), local(e.b)];
        return { ...base, type: 'edge', at: onEdge, a, b, length: a.distanceTo(b), key: `${id} edge ${a.toArray()} ${b.toArray()}` };
      }
      if (e) {
        const center = local(e.center);
        return { ...base, type: 'circle', at: center, center, radius: e.radius * scale, outline: e.points.map(local), normal: e.normal.clone().transformDirection(m), key: `${id} circle ${center.toArray()}` };
      }
      return { ...base, type: 'point', at: onEdge };
    }
    if (surface.type === 'curved' || (surface.type === 'cylinder' && !this.shafts)) return facesOnly ? piece(true) : exact;
    const triangles = [...surface.tris].flatMap((t) => [0, 1, 2].map((i) => local(topo.points[topo.corners[t * 3 + i]])));
    const key = `surface ${surface.tris.values().next().value}`;
    if (surface.type === 'cylinder') return { ...base, type: 'cylinder', at, a: local(surface.a), b: local(surface.b), radius: surface.radius * scale, triangles, key: `${id} ${key}` };
    return flat(triangles, key);
  }

  pixels(p, x, y) {
    const box = this.viewer.renderer.domElement.getBoundingClientRect();
    const s = this.viewer.toScreen(p);
    return Math.hypot(s.x + box.left - x, s.y + box.top - y);
  }

  nearestEdge(topo, edges, matrix, x, y, hit) {
    // Near on the screen can be the far side of the part: it has to be near in space too.
    const reach = SNAP * 4 * this.viewer.metersPerPixel(hit);
    const box = this.viewer.renderer.domElement.getBoundingClientRect();
    const mouse = { x: x - box.left, y: y - box.top };
    let best = null;
    for (const edge of edges) {
      const [a, b] = [edge.a, edge.b].map((p) => topo.points[p].clone().applyMatrix4(matrix));
      const [p, q] = [this.viewer.toScreen(a), this.viewer.toScreen(b)];
      const [dx, dy] = [q.x - p.x, q.y - p.y];
      const t = Math.min(1, Math.max(0, ((mouse.x - p.x) * dx + (mouse.y - p.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(p.x + dx * t - mouse.x, p.y + dy * t - mouse.y);
      if (d >= (best?.d ?? SNAP * 0.8)) continue;
      const point = a.lerp(b, t);
      if (point.distanceTo(hit) < reach) best = { d, edge, point };
    }
    return best;
  }

  drawMarks() {
    for (const m of this.marks.children) m.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose();
      o.element?.remove();
    });
    this.marks.clear();
    if (this.mode === 'frame' && this.view && this.viewer.tool === this) for (const link of this.view.links.keys()) this.marks.add(this.markOf(this.frameOf(link), COLORS.active));
    for (const f of [...this.picks, this.hovered]) if (f && !f.world) this.marks.add(this.markOf(f, f === this.hovered ? COLORS.hover : f === this.picks[this.replacing] ? COLORS.active : COLORS.mark));
  }

  markOf(f, color) {
    const g = new THREE.Group();
    g.userData.link = f.link;
    g.matrixAutoUpdate = false;
    const add = (o, order) => {
      o.raycast = () => {};
      o.frustumCulled = false;
      o.renderOrder = order;
      g.add(o);
    };
    if (f.triangles) {
      const geometry = new THREE.BufferGeometry().setFromPoints(f.triangles);
      add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ ...onTop, color, opacity: 0.5, side: THREE.DoubleSide })), 24);
    }
    const path = f.outline ? f.outline : f.a ? [f.a, f.b] : null;
    if (path && f.type === 'circle') {
      const u = f.outline[0].clone().sub(f.center).normalize();
      const v = f.normal.clone().cross(u);
      path.length = 0;
      for (let i = 0; i <= 64; i++) path.push(f.center.clone().addScaledVector(u, Math.cos((i * Math.PI) / 32) * f.radius).addScaledVector(v, Math.sin((i * Math.PI) / 32) * f.radius));
    }
    if (path) add(new Line2(new LineGeometry().setPositions(path.flatMap((p) => p.toArray())), new LineMaterial({ ...onTop, color, linewidth: 4 })), 25);
    // A face the mouse is on is lit, and a dot would stay where the mouse came in.
    if (!['edge', 'cylinder'].includes(f.type) && !(f.type === 'face' && f === this.hovered)) {
      const resting = f.type === 'frame' && color === COLORS.active;
      const radius = this.mode !== 'frame' || f.type !== 'frame' ? 3 : resting ? 5 : 6; // px
      const sphere = new THREE.SphereGeometry(1, 16, 12);
      for (const [px, look, order] of [[radius + EDGE, 0xffffff, 0], [radius, color, 0.1]]) {
        const dot = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ ...onTop, color: look }));
        dot.position.copy(f.at);
        dot.userData.dot = px;
        add(dot, (resting ? 26 : 27) + order);
      }
      if (this.mode === 'frame' && f === this.hovered) {
        const el = document.createElement('div');
        el.className = 'label3d label3d--link';
        el.append(Object.assign(document.createElement('span'), { textContent: f.link }));
        g.add(new CSS2DObject(el));
      }
    }
    return g;
  }

  /** Dots stay the same size on the screen. */
  sizeDots() {
    const at = new THREE.Vector3();
    for (const m of this.marks.children) {
      for (const o of m.children) if (o.userData.dot) o.scale.setScalar(o.userData.dot * this.viewer.metersPerPixel(at.copy(o.position).applyMatrix4(m.matrix)));
    }
  }
}

const shapesOf = (view, link) => {
  const { visuals, collisions } = view.model.links.get(link);
  return JSON.stringify([visuals, collisions].map((s) => s.map((v) => [v.origin, v.geometry])));
};
