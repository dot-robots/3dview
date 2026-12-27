// Picking things on the robot with the mouse: faces, edges, corners, round holes and shafts. Measure and Align are built on it.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { edgeAt, isCorner, surfaceAt, topologyOf } from './features.js';

const SNAP = 10; // px
export const COLORS = { mark: 0xc026d3, hover: 0xe879f9, axes: [0xd63333, 0x2a9d4a, 0x2f6fd0] };

const v = (...p) => new THREE.Vector3(...p);
const plane = (...normal) => ({ type: 'face', world: true, at: v(), normal: v(...normal) });
const axis = (...b) => ({ type: 'cylinder', world: true, at: v(), a: v(), b: v(...b) });
/** The world's own planes and axes, which can be picked too (see pickWorld). */
export const WORLD = { x: axis(1, 0, 0), y: axis(0, 1, 0), z: axis(0, 0, 1), xy: plane(0, 0, 1), xz: plane(0, 1, 0), yz: plane(1, 0, 0) };

/** A picked thing in the world: { type, at (where it was clicked), … }. A circle stands for its centre, a cylinder for its axis. */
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
    this.snap = true; // to faces, edges and corners, instead of the exact point
    this.picks = []; // up to two
    this.hovered = null;
    this.group = new THREE.Group();
    this.group.name = name;
    viewer.scene.add(this.group);
    this.marks = new THREE.Group(); // on the parts
    this.group.add(this.marks);
  }

  setEnabled(on) {
    if (on) this.viewer.setTool(this);
    else if (this.viewer.tool === this) this.viewer.setTool(null);
    if (!on) this.clear();
  }

  clear() {
    this.picks = [];
    this.hovered = null;
    this.refresh();
  }

  /** What's picked changed. */
  refresh() {
    this.drawMarks();
  }

  add(found) {
    if (this.picks.length === 2) this.picks = [];
    this.picks.push(found);
    this.refresh();
  }

  /** id: a key of WORLD. */
  pickWorld(id) {
    this.add({ type: 'world', world: id });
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
  }

  /** A picked thing, where it is now. */
  place(f) {
    return placed(f, f.world ? null : this.view.links.get(f.link).obj.matrixWorld);
  }

  // ---- finding ----

  find(x, y) {
    let pick = this.viewer.pick(x, y);
    // Just beside a part: its outer edges and corners are easily missed.
    for (let i = 0; !pick && this.snap && i < 8; i++) pick = this.viewer.pick(x + SNAP * 0.6 * Math.cos((i * Math.PI) / 4), y + SNAP * 0.6 * Math.sin((i * Math.PI) / 4));
    if (!pick) return null;
    const { robot } = pick;
    const link = pick.kind === 'joint' ? robot.joints.get(pick.name).data.child : pick.name;
    const { obj } = robot.links.get(link);
    const base = { link, shapes: shapesOf(robot, link) };
    if (pick.kind !== 'link') return { ...base, type: 'frame', at: new THREE.Vector3(), key: `frame ${link}` };
    const toLink = obj.matrixWorld.clone().invert();
    const at = pick.point.clone().applyMatrix4(toLink);
    const exact = { ...base, type: 'point', at };
    const topo = this.snap && topologyOf(pick.object.geometry);
    if (!topo || pick.faceIndex === undefined) return exact;

    const m = toLink.multiply(pick.object.matrixWorld); // from the mesh to the link
    const local = (p) => p.clone().applyMatrix4(m);
    const scale = Math.cbrt(Math.abs(m.determinant()));
    const surface = surfaceAt(topo, pick.faceIndex);
    const id = `${link} ${pick.object.id}`;
    const near = this.nearestEdge(topo, surface.edges, pick.object.matrixWorld, x, y, pick.point);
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
    if (surface.type === 'curved') return exact;
    const triangles = [...surface.tris].flatMap((t) => [0, 1, 2].map((i) => local(topo.points[topo.corners[t * 3 + i]])));
    const key = `${id} surface ${surface.tris.values().next().value}`;
    if (surface.type === 'cylinder') return { ...base, type: 'cylinder', at, a: local(surface.a), b: local(surface.b), radius: surface.radius * scale, triangles, key };
    // From the corners, as a stretched mesh turns its normals.
    const big = triangles.slice(0, 3);
    return { ...base, type: 'face', at, normal: big[1].clone().sub(big[0]).cross(big[2].clone().sub(big[0])).normalize(), triangles, key };
  }

  pixels(p, x, y) {
    const box = this.viewer.renderer.domElement.getBoundingClientRect();
    const s = this.viewer.toScreen(p);
    return Math.hypot(s.x + box.left - x, s.y + box.top - y);
  }

  nearestEdge(topo, edges, matrix, x, y, hit) {
    // Near on the screen can be the far side of the part: it has to be near in space too.
    const reach = SNAP * 4 * this.viewer.metresPerPixel(hit);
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
    });
    this.marks.clear();
    for (const f of [...this.picks, this.hovered]) if (f && !f.world) this.marks.add(this.markOf(f, f === this.hovered ? COLORS.hover : COLORS.mark));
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
      add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ ...onTop, color, opacity: 0.35, side: THREE.DoubleSide })), 24);
    }
    const path = f.outline ? f.outline : f.a ? [f.a, f.b] : null;
    if (path && f.type === 'circle') {
      const u = f.outline[0].clone().sub(f.center).normalize();
      const v = f.normal.clone().cross(u);
      path.length = 0;
      for (let i = 0; i <= 64; i++) path.push(f.center.clone().addScaledVector(u, Math.cos((i * Math.PI) / 32) * f.radius).addScaledVector(v, Math.sin((i * Math.PI) / 32) * f.radius));
    }
    if (path) add(new Line2(new LineGeometry().setPositions(path.flatMap((p) => p.toArray())), new LineMaterial({ ...onTop, color, linewidth: 4 })), 25);
    if (!['edge', 'cylinder'].includes(f.type)) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ ...onTop, color }));
      dot.position.copy(f.at);
      dot.userData.dot = true;
      add(dot, 26);
    }
    return g;
  }

  /** Dots stay the same size on the screen. */
  sizeDots() {
    const { camera, controls } = this.viewer;
    const size = camera.position.distanceTo(controls.target) * 0.006;
    for (const m of this.marks.children) for (const o of m.children) if (o.userData.dot) o.scale.setScalar(size);
  }
}

const shapesOf = (view, link) => {
  const { visuals, collisions } = view.model.links.get(link);
  return JSON.stringify([visuals, collisions].map((s) => s.map((v) => [v.origin, v.geometry])));
};
