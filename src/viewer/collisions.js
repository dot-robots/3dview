// Where a robot's parts overlap: which ones, the overlapping volume in red, and how far a joint can go before it happens.
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { Brush, Evaluator, INTERSECTION } from 'three-bvh-csg';
import { MOVABLE_TYPES } from '../urdf/parser.js';
import { treeOf } from './bvh.js';
import { jointLimits } from './robot.js';

const TOUCH = 2e-4; // meters: parts resting on each other aren't colliding until they're this far in
const SETTLED = 250; // ms without movement
const SLOW = 40; // ms: overlaps that take longer to work out wait until the robot is still
// shortcut: above this only the outline of an overlap is shown, as its volume takes seconds; a worker would lift it.
const MAX_VOLUME_TRIANGLES = 500_000;
// shortcut: a collision over less than 1/120 of a joint's range can be missed; use more steps, or a swept test, if that matters.
const STEPS = 120;
const SWEEP = 8; // ms per frame for finding the ranges

const RED = 0xff2a2a;
const evaluator = new Evaluator();
evaluator.attributes = ['position'];
evaluator.useGroups = false;

const solids = new WeakMap(); // geometry -> what's worked out about it, kept as the robot is edited

function solidOf(source) {
  let solid = solids.get(source);
  if (!solid) {
    // A plain copy: the libraries below reorder and extend what they're given.
    const { position } = source.attributes;
    const points = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      points[i * 3] = position.getX(i);
      points[i * 3 + 1] = position.getY(i);
      points[i * 3 + 2] = position.getZ(i);
    }
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(points, 3));
    if (source.index) geometry.setIndex(source.index.clone());
    geometry.computeBoundingBox();
    geometry.boundsTree = treeOf(source);
    solid = { geometry, triangles: (source.index?.count ?? position.count) / 3, brushes: [new Brush(geometry), new Brush(geometry)] };
    solids.set(source, solid);
  }
  return solid;
}

/** One mesh of a link. */
class Shape {
  constructor(mesh) {
    this.mesh = mesh;
    this.solid = solidOf(mesh.geometry);
    this.box = new THREE.Box3();
    // Slightly smaller, so touching isn't overlapping.
    const local = this.solid.geometry.boundingBox;
    const size = local.getSize(new THREE.Vector3());
    const center = local.getCenter(new THREE.Vector3());
    const scale = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld);
    const shrink = (axis) => Math.max(0.5, 1 - (2 * TOUCH) / Math.max(size[axis] * scale[axis], 1e-9));
    this.smaller = new THREE.Matrix4().makeTranslation(center)
      .scale(new THREE.Vector3(shrink('x'), shrink('y'), shrink('z')))
      .multiply(new THREE.Matrix4().makeTranslation(center.clone().negate()));
  }

  place() {
    this.box.copy(this.solid.geometry.boundingBox).applyMatrix4(this.mesh.matrixWorld);
  }

  /** `b`'s matrix in this shape's frame. */
  frameOf(b) {
    return new THREE.Matrix4().copy(this.mesh.matrixWorld).invert().multiply(b.mesh.matrixWorld);
  }

  overlaps(b) {
    if (!this.box.intersectsBox(b.box)) return false;
    const smaller = this.frameOf(b).multiply(b.smaller);
    if (this.solid.geometry.boundsTree.intersectsGeometry(b.solid.geometry, smaller)) return true;
    // No surfaces cross: one may still be inside the other.
    const first = (s) => new THREE.Vector3().fromBufferAttribute(s.solid.geometry.attributes.position, 0);
    return this.contains(first(b).applyMatrix4(smaller)) || b.contains(first(this).applyMatrix4(b.frameOf(this)));
  }

  /** Whether every way out from a point leaves through the back of a face. */
  contains(point) {
    if (!this.solid.geometry.boundingBox.containsPoint(point)) return false;
    return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].every((d) => {
      const ray = new THREE.Ray(point, new THREE.Vector3(...d));
      const hit = this.solid.geometry.boundsTree.raycastFirst(ray, THREE.DoubleSide);
      return hit && hit.face.normal.dot(ray.direction) > 0;
    });
  }
}

/** Checks the robot shown in a Viewer. Call update() every frame; it only works when something moved. */
export class CollisionCheck {
  /**
   * onChange(pairs): other parts collide. onSettled(pairs): the robot stopped moving. pairs: [{ a, b }], link names
   * rangeOf(joint) -> [from, to]: also find where in that range each joint makes parts collide, with the others as they
   * are now. That goes in `ranges` (joint -> [{ a, b, from, to }]) bit by bit while the robot is still; onRanges() at each change.
   */
  constructor(viewer, { onChange = () => {}, onSettled = () => {}, rangeOf = null, onRanges = () => {} } = {}) {
    this.viewer = viewer;
    this.rangeOf = rangeOf;
    this.onRanges = onRanges;
    this.ranges = new Map();
    this.onChange = onChange;
    this.onSettled = onSettled;
    this.options = { enabled: false, shapes: 'visual', joined: false, ignores: () => false };
    this.pairs = [];
    this.group = new THREE.Group();
    this.group.name = 'collisions';
    viewer.scene.add(this.group);
    this.volumeMaterial = new THREE.MeshStandardMaterial({
      color: RED, emissive: 0x7a0000, roughness: 0.6, flatShading: true, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    this.lineMaterial = new LineMaterial({ color: RED, linewidth: 2.5, depthTest: false, transparent: true });
  }

  /**
   * enabled; shapes: 'visual' or 'collision'; joined: also parts fixed to each other or with one joint between them;
   * ignores(a, b): whether to leave out these two links in every pose, asked with the names in either order
   */
  set(options) {
    Object.assign(this.options, options);
    this.refresh();
  }

  /** The robot's shapes changed (its meshes loaded). */
  refresh() {
    this.fresh = true;
  }

  update(now) {
    const view = this.options.enabled ? this.viewer.robot : null;
    if (this.fresh || view !== this.view) {
      this.fresh = false;
      this.view?.setClashing(null);
      this.view = view;
      if (view) this.collect(view);
      else {
        this.clear();
        this.report([]);
      }
      this.pose = null;
      this.slow = false;
      this.dropRanges(() => true);
    }
    if (!view) return;
    const pose = [...view.values.values()].join();
    if (pose !== this.pose) {
      this.pose = pose;
      // A joint's own movement changes nothing about its range.
      const moved = [...view.values.keys()].filter((j) => view.values.get(j) !== this.sweptAt?.get(j));
      this.dropRanges((j) => moved.some((m) => m !== j));
      this.sweptAt = new Map(view.values);
      this.movedAt = now;
      this.stale = true;
      this.settled = false;
    }
    const still = now - this.movedAt > SETTLED;
    if (this.stale && (now >= (this.nextAt || 0) || still)) {
      const start = performance.now();
      this.stale = false;
      this.report(this.findPairs());
      this.draw(!this.slow || still);
      // Leave time for drawing and for the pointer.
      this.nextAt = now + (performance.now() - start) * 2;
    }
    if (still && !this.settled) {
      this.settled = true;
      if (this.slow) this.draw(true);
      this.onSettled(this.pairs);
    } else if (still && this.rangeOf) this.sweepOn();
  }

  // ---- which parts ------------------------------------------------------------------------------

  collect(view) {
    view.root.updateWorldMatrix(true, true);
    this.shapes = new Map(); // link -> its shapes
    this.body = new Map(); // link -> the first of the links it's fixed together with
    this.above = new Map(); // body -> the body its joint is on
    const { model } = view;
    const walk = (name, body) => {
      this.body.set(name, body);
      const shapes = [];
      view.links.get(name)[this.options.shapes].traverse((o) => {
        if (o.isMesh && o.geometry.attributes.position?.count) shapes.push(new Shape(o));
      });
      if (shapes.length) this.shapes.set(name, shapes);
      for (const jn of model.childJoints.get(name) || []) {
        const { child, type } = model.joints.get(jn);
        if (type !== 'fixed') this.above.set(child, body);
        walk(child, type === 'fixed' ? body : child);
      }
    };
    for (const r of model.roots) walk(r, r);
    const solidBodies = new Set([...this.shapes.keys()].map((n) => this.body.get(n)));
    // Links with nothing in them (several joints in one place) don't come between two parts.
    this.next = (body) => {
      let b = this.above.get(body);
      while (b && !solidBodies.has(b)) b = this.above.get(b);
      return b;
    };
  }

  areJoined(a, b) {
    const [x, y] = [this.body.get(a), this.body.get(b)];
    return x === y || this.next(x) === y || this.next(y) === x;
  }

  leavesOut(a, b) {
    const { joined, ignores } = this.options;
    return (!joined && this.areJoined(a, b)) || ignores(a, b) || ignores(b, a);
  }

  place() {
    this.view.root.updateWorldMatrix(true, true);
    for (const shapes of this.shapes.values()) for (const s of shapes) s.place();
  }

  findPairs() {
    this.place();
    const links = [...this.shapes];
    const pairs = [];
    for (let i = 0; i < links.length; i++) {
      for (let k = i + 1; k < links.length; k++) {
        const [[a, as], [b, bs]] = [links[i], links[k]];
        if (this.leavesOut(a, b)) continue;
        const contacts = as.flatMap((x) => bs.filter((y) => x.overlaps(y)).map((y) => [x, y]));
        if (contacts.length) pairs.push({ a, b, contacts });
      }
    }
    return pairs;
  }

  report(pairs) {
    const names = (list) => list.map((p) => `${p.a}|${p.b}`).join('\n');
    const changed = names(pairs) !== names(this.pairs);
    this.pairs = pairs;
    this.view?.setClashing(pairs.length ? new Set(pairs.flatMap((p) => [p.a, p.b])) : null, this.options.shapes);
    if (changed) this.onChange(pairs);
  }

  // ---- showing it -------------------------------------------------------------------------------

  clear() {
    for (const o of this.group.children) o.geometry.dispose();
    this.group.clear();
  }

  draw(volumes) {
    this.clear();
    const points = [];
    let ms = 0;
    for (const pair of this.pairs) {
      pair.box = new THREE.Box3();
      for (const [a, b] of pair.contacts) {
        const from = points.length;
        outline(a, b, points);
        for (let i = from; i < points.length; i += 3) pair.box.expandByPoint(new THREE.Vector3().fromArray(points, i));
        if (pair.box.isEmpty()) pair.box.copy(a.box).intersect(b.box); // one is inside the other
        if (!volumes || a.solid.triangles + b.solid.triangles > MAX_VOLUME_TRIANGLES) continue;
        const start = performance.now();
        const volume = this.volume(a, b);
        if (volume) this.group.add(volume);
        ms += performance.now() - start;
      }
    }
    if (volumes) this.slow = ms > SLOW;
    const first = this.group.children[0];
    if (first) {
      // Over the parts, which would hide it, but still with a front and a back of its own.
      first.renderOrder = 7;
      first.onBeforeRender = (renderer) => {
        renderer.state.buffers.depth.setMask(true);
        renderer.clearDepth();
      };
    }
    if (points.length) {
      const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(points), this.lineMaterial);
      lines.renderOrder = 9;
      lines.frustumCulled = false;
      this.group.add(lines);
    }
  }

  /** What two shapes share, as a mesh. Meshes with holes in them can give pieces of it, or nothing. */
  volume(a, b) {
    const [x, y] = [a.solid.brushes[0], b.solid.brushes[1]];
    x.matrixWorld.copy(a.mesh.matrixWorld);
    y.matrixWorld.copy(b.mesh.matrixWorld);
    let out;
    try {
      out = evaluator.evaluate(x, y, INTERSECTION);
    } catch (err) {
      console.warn('No overlap volume:', err); // the outline still shows where it is
      return null;
    }
    if (!out.geometry.attributes.position?.count) return null;
    const mesh = new THREE.Mesh(out.geometry, this.volumeMaterial);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(a.mesh.matrixWorld);
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    return mesh;
  }

  /** Point the camera at where a pair overlaps. */
  focus(pair) {
    if (!pair.box || pair.box.isEmpty()) return;
    const { position, target } = this.viewer.fitView(pair.box.clone(), this.viewer.camera.position.clone().sub(this.viewer.controls.target).toArray(), 0.35);
    this.viewer.flyTo(position, target, true);
  }

  // ---- joints -------------------------------------------------------------------------------------

  /** The joints that move one of two links against the other, nearest first. */
  jointsBetween(a, b) {
    const { model } = this.view;
    const above = (link) => {
      const out = [];
      for (let jn = model.parentJoint.get(link); jn; jn = model.parentJoint.get(model.joints.get(jn).parent)) out.push(jn);
      return out;
    };
    const [x, y] = [above(a), above(b)];
    const between = [...y.filter((j) => !x.includes(j)), ...x.filter((j) => !y.includes(j))];
    return [...new Set(between.filter((j) => MOVABLE_TYPES.has(model.joints.get(j).type)).map((j) => this.view.resolveMimic(j).master))];
  }

  dropRanges(which) {
    this.sweep = null;
    const had = this.ranges.size;
    for (const j of [...this.ranges.keys()]) if (which(j)) this.ranges.delete(j);
    if (this.ranges.size !== had) this.onRanges();
  }

  /** A little more of `ranges`. The robot is back as it was after each bit. */
  sweepOn() {
    this.sweep ??= this.sweepJoints();
    if (this.sweep.done) return;
    const { view } = this;
    const at = new Map(view.values);
    const until = performance.now() + SWEEP;
    do this.sweep.done = this.sweep.next().done; while (!this.sweep.done && performance.now() < until);
    for (const [j, v] of at) if (view.values.get(j) !== v) view.setValue(j, v, { clamp: false });
    this.place();
  }

  *sweepJoints() {
    for (const joint of this.view.values.keys()) {
      if (this.ranges.has(joint)) continue;
      const [from, to] = this.rangeOf(joint);
      const pairs = to > from ? this.pairsMovedBy(joint) : [];
      const hits = (value, list) => {
        this.view.setValue(joint, value, { clamp: false });
        this.place();
        return list.filter(({ as, bs }) => as.some((x) => bs.some((y) => x.overlaps(y))));
      };
      const edge = (free, hit, pair) => {
        for (let n = 0; n < 10; n++) {
          const middle = (free + hit) / 2;
          if (hits(middle, [pair]).length) hit = middle;
          else free = middle;
        }
        return hit;
      };
      const found = [];
      const began = new Map(); // pair -> where
      let last = from;
      for (let i = 0; pairs.length && i <= STEPS; i++) {
        const value = from + ((to - from) * i) / STEPS;
        const now = new Set(hits(value, pairs));
        for (const pair of pairs) {
          if (now.has(pair) === began.has(pair)) continue;
          if (now.has(pair)) began.set(pair, i ? edge(last, value, pair) : from);
          else {
            found.push({ a: pair.a, b: pair.b, from: began.get(pair), to: edge(value, last, pair) });
            began.delete(pair);
          }
        }
        last = value;
        yield;
      }
      for (const [{ a, b }, start] of began) found.push({ a, b, from: start, to });
      this.ranges.set(joint, found.sort((x, y) => x.from - y.from));
      this.onRanges();
      yield;
    }
  }

  /** The pairs of links that a joint, and those that mimic it, move against each other. */
  pairsMovedBy(joint) {
    const { model } = this.view;
    const moving = new Map([...this.shapes.keys()].map((link) => {
      const above = [];
      for (let jn = model.parentJoint.get(link); jn; jn = model.parentJoint.get(model.joints.get(jn).parent)) {
        if (this.view.resolveMimic(jn).master === joint) above.push(jn);
      }
      return [link, above.join('\n')];
    }));
    const links = [...this.shapes];
    return links.flatMap(([a, as], i) => links.slice(i + 1)
      .filter(([b]) => moving.get(a) !== moving.get(b) && !this.leavesOut(a, b))
      .map(([b, bs]) => ({ a, b, as, bs })));
  }

  /**
   * Where a joint would have to stop for two colliding links to stay apart, the other joints as they are now:
   * `upper` if it's clear below that, `lower` if it's clear above that; null where it isn't, all the way to the joint's own limit.
   */
  limitsFor({ a, b }, joint) {
    const { view } = this;
    const limits = jointLimits(view.joints.get(joint).data);
    if (!limits) return { upper: null, lower: null };
    const now = view.values.get(joint);
    const collides = (value) => {
      view.setValue(joint, value, { clamp: false });
      this.place();
      return this.shapes.get(a).some((x) => this.shapes.get(b).some((y) => x.overlaps(y)));
    };
    const search = (end) => {
      const steps = 120;
      let hit = now;
      let found = null;
      for (let i = 1; i <= steps; i++) {
        let free = now + ((end - now) * i) / steps;
        if (collides(free)) {
          if (found !== null) return null; // clear for a while, but not to the end
          hit = free;
          continue;
        }
        if (found !== null) continue;
        for (let n = 0; n < 14; n++) {
          const middle = (hit + free) / 2;
          if (collides(middle)) hit = middle;
          else free = middle;
        }
        found = free;
      }
      return found;
    };
    const found = {
      upper: now > limits.lower ? search(limits.lower) : null,
      lower: now < limits.upper ? search(limits.upper) : null,
    };
    view.setValue(joint, now, { clamp: false });
    this.place();
    return found;
  }
}

/** Adds the line along which two shapes' surfaces cross, as pairs of points in the world. */
function outline(a, b, points) {
  const line = new THREE.Line3();
  a.solid.geometry.boundsTree.bvhcast(b.solid.geometry.boundsTree, a.frameOf(b), {
    intersectsTriangles(x, y) {
      if (x.intersectsTriangle(y, line, true) && line.distanceSq() > 0) {
        points.push(...line.start.applyMatrix4(a.mesh.matrixWorld).toArray(), ...line.end.applyMatrix4(a.mesh.matrixWorld).toArray());
      }
      return false;
    },
  });
}
