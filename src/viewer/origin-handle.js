// Arrows or rings in the 3D view, to move or turn an <origin> of the URDF. Each changes one of its six numbers.
import * as THREE from 'three';
import { COLORS, onTop } from './picker.js';
import { applyOrigin } from './robot.js';

const REACH = 12; // px beside an arrow or ring that still count
const ARROW = [16, 88]; // px from the origin: where one starts and ends
const RINGS = [64, 76, 88]; // px, for roll, pitch and yaw: apart, as roll and yaw turn around the same line at a pitch of 90°
const UNITS = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
const TURN = 2 * Math.PI;
const LIT = 0xf59e00; // amber: it shows on light and dark parts

/** What roll, pitch and yaw turn around, in the frame the origin is in: R = Rz(yaw) · Ry(pitch) · Rx(roll). */
export function ringAxes([, pitch, yaw]) {
  return [
    UNITS[0].clone().applyEuler(new THREE.Euler(0, pitch, yaw, 'ZYX')),
    UNITS[1].clone().applyEuler(new THREE.Euler(0, 0, yaw)),
    UNITS[2].clone(),
  ];
}

/** The nearest multiple of step, or the value itself when step is 0. */
export function snapLength(value, step) {
  return step ? Number((Math.round(value / step) * step).toPrecision(12)) + 0 : value; // not 0.07 · 100 = 7.000000000000001, nor -0
}

/** The same, for an angle: between -π and π, however far it was turned. */
export function snapAngle(value, step) {
  const angle = value - TURN * Math.round(value / TURN);
  if (!step) return angle;
  let n = Math.round(angle / step);
  if (Math.abs(n * step) > Math.PI + 1e-9) n -= Math.sign(n);
  return n * step + 0;
}

/**
 * onChange({ xyz, rpy }): at every step while it's dragged. onDone({ xyz, rpy }): let go, and it's different.
 * onGone(): what it was on isn't in the robot any more, so it's hidden.
 * snap: { move, turn } in meters and radians, 0 for none.
 */
export class OriginHandle {
  constructor(viewer, { onChange = () => {}, onDone = () => {}, onGone = () => {} } = {}) {
    Object.assign(this, { viewer, onChange, onDone, onGone });
    this.snap = { move: 0, turn: 0 };
    this.target = null; // see show
    this.view = null; // the RobotView it was found in
    this.value = null; // { xyz, rpy }, as shown
    this.hot = null; // 0, 1 or 2: the one under the mouse
    this.drag = null;
    this.group = new THREE.Group(); // in px
    this.group.name = 'origin-handle';
    this.group.visible = false;
    viewer.scene.add(this.group);
    const looks = COLORS.axes.map((color) => new THREE.MeshBasicMaterial({ ...onTop, color }));
    const [from, to] = ARROW;
    const shaft = new THREE.CylinderGeometry(1.5, 1.5, to - 18 - from, 12).rotateX(Math.PI / 2).translate(0, 0, (from + to - 18) / 2);
    const tip = new THREE.ConeGeometry(6, 18, 20).rotateX(Math.PI / 2).translate(0, 0, to - 9);
    this.parts = {
      move: looks.map((look) => new THREE.Group().add(new THREE.Mesh(shaft, look), new THREE.Mesh(tip, look))),
      turn: looks.map((look, i) => new THREE.Group().add(new THREE.Mesh(new THREE.TorusGeometry(RINGS[i], 1.5, 8, 96), look))),
    };
    this.looks = looks;
    this.group.add(...this.parts.move, ...this.parts.turn);
  }

  /** target: { kind: 'joint', name } or { kind: 'visual' | 'collision' | 'inertial', link, index }; mode: 'move' or 'turn' */
  show(target, mode) {
    this.cancel();
    if (JSON.stringify(target) !== JSON.stringify(this.target)) this.view = null;
    this.target = { ...target };
    this.mode = mode;
    this.hot = null;
    if (this.viewer.handle !== this) this.viewer.setHandle(this);
    this.follow();
  }

  hide() {
    this.cancel();
    this.target = this.view = this.hot = null;
    this.group.visible = false;
    if (this.viewer.handle === this) this.viewer.setHandle(null);
  }

  /** The target in a robot: { origin, base: what it's relative to, object: what moves along, or null, joint }. Null if it isn't there. */
  find(view) {
    const { kind, name, link, index } = this.target;
    if (kind === 'joint') {
      const joint = view?.joints.get(name);
      return joint ? { origin: joint.data.origin, base: view.links.get(joint.data.parent).obj, object: joint.origin, joint } : null;
    }
    const l = view?.links.get(link);
    const origin = kind === 'inertial' ? l?.data.inertial?.origin : l?.data[`${kind}s`][index]?.origin;
    return origin ? { origin, base: l.obj, object: kind === 'inertial' ? null : l[kind].children[index] } : null;
  }

  // ---- called by the viewer ----

  /** Every frame: the robot may be a new one, and the camera somewhere else. */
  follow() {
    if (!this.target) return;
    const { robot } = this.viewer;
    if (robot !== this.view || !this.view) {
      this.stop();
      const found = this.find(robot);
      if (!found) {
        this.hide();
        this.onGone();
        return;
      }
      this.view = robot;
      this.found = found;
      this.value = { xyz: [...found.origin.xyz], rpy: [...found.origin.rpy] };
    }
    this.place();
  }

  place() {
    const { viewer, value, mode, found: { base } } = this;
    base.updateWorldMatrix(true, false);
    this.center = new THREE.Vector3(...value.xyz).applyMatrix4(base.matrixWorld);
    this.axes = (mode === 'move' ? UNITS : ringAxes(value.rpy)).map((v) => v.clone().transformDirection(base.matrixWorld));
    this.toward = viewer.flat ? viewer.camera.getWorldDirection(new THREE.Vector3()) : this.center.clone().sub(viewer.camera.position).normalize();
    this.group.visible = true;
    this.group.position.copy(this.center);
    this.group.scale.setScalar(viewer.metersPerPixel(this.center));
    for (const [name, parts] of Object.entries(this.parts)) {
      parts.forEach((part, i) => {
        part.visible = name === mode;
        part.quaternion.setFromUnitVectors(UNITS[2], this.axes[i]);
        for (const o of part.children) o.renderOrder = i === this.hot ? 31 : 30;
      });
    }
    this.looks.forEach((look, i) => {
      look.color.set(i === this.hot ? LIT : COLORS.axes[i]);
      look.opacity = this.isEndOn(i) ? 0.15 : this.drag && i !== this.hot ? 0.3 : 1;
    });
  }

  /** An arrow that points at the camera: there's no telling how far it's dragged. */
  isEndOn(i) {
    return this.mode === 'move' && Math.abs(this.axes[i].dot(this.toward)) > 0.98;
  }

  /** Points along an arrow or ring, in the world. */
  outline(i) {
    const size = this.viewer.metersPerPixel(this.center);
    if (this.mode === 'move') return ARROW.map((px) => this.center.clone().addScaledVector(this.axes[i], px * size));
    const turn = new THREE.Quaternion().setFromUnitVectors(UNITS[2], this.axes[i]);
    return Array.from({ length: 49 }, (_, k) => {
      const a = (k / 48) * TURN;
      return new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(RINGS[i] * size).applyQuaternion(turn).add(this.center);
    });
  }

  /** The arrow or ring nearest to the pointer on the screen, or null. */
  at(x, y) {
    const box = this.viewer.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector3(x - box.left, y - box.top, 0);
    let best = null;
    for (let i = 0; i < 3; i++) {
      if (this.isEndOn(i)) continue;
      const points = this.outline(i).map((p) => {
        const s = this.viewer.toScreen(p);
        return new THREE.Vector3(s.x, s.y, 0);
      });
      for (let k = 1; k < points.length; k++) {
        const d = new THREE.Line3(points[k - 1], points[k]).closestPointToPoint(mouse, true, new THREE.Vector3()).distanceTo(mouse);
        if (d <= REACH && d < (best?.d ?? Infinity)) best = { d, i };
      }
    }
    return best?.i ?? null;
  }

  over(x, y) {
    if (this.drag) return true;
    this.follow();
    this.hot = this.target ? this.at(x, y) : null;
    return this.hot !== null;
  }

  leave() {
    if (!this.drag) this.hot = null;
  }

  /** A click on it isn't one on the part behind it. */
  click(x, y) {
    return this.over(x, y);
  }

  start(x, y) {
    if (this.drag) return; // a second finger
    const { center, toward, viewer } = this;
    const axis = this.axes[this.hot];
    const drag = { x, y, center: center.clone(), axis: axis.clone(), before: structuredClone(this.value), turned: 0 };
    if (this.mode === 'turn' && Math.abs(axis.dot(toward)) < 0.25) {
      // Seen from its side, a ring is a line: it goes by how far the pointer moves along that.
      const front = toward.clone().negate().addScaledVector(axis, axis.dot(toward)).normalize();
      const size = RINGS[this.hot] * viewer.metersPerPixel(center);
      const point = center.clone().addScaledVector(front, size);
      const [p, q] = [point, point.clone().addScaledVector(axis.clone().cross(front), size * 0.01)].map((v) => viewer.toScreen(v));
      drag.along = new THREE.Vector2(q.x - p.x, q.y - p.y).multiplyScalar(100); // px per radian
    }
    this.drag = drag;
    drag.from = this.measure(x, y);
    this.keys = new AbortController();
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.cancel();
    }, { capture: true, signal: this.keys.signal });
  }

  /** Where the pointer is along the arrow, in meters, or around the ring, in radians. Null if that can't be told. */
  measure(x, y) {
    const { axis, center, along } = this.drag;
    if (along) return ((x - this.drag.x) * along.x + (y - this.drag.y) * along.y) / along.lengthSq();
    this.viewer.setRay(x, y);
    const { ray } = this.viewer.raycaster;
    const move = this.mode === 'move';
    // For an arrow: the plane it's in that faces the camera.
    const normal = move ? ray.direction.clone().addScaledVector(axis, -ray.direction.dot(axis)) : axis.clone();
    if (normal.lengthSq() < 1e-6) return null;
    const hit = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), center), new THREE.Vector3())?.sub(center);
    if (!hit) return null;
    if (move) return hit.dot(axis);
    const u = new THREE.Vector3().crossVectors(axis, Math.abs(axis.x) < 0.9 ? UNITS[0] : UNITS[1]).normalize();
    return Math.atan2(hit.dot(axis.clone().cross(u)), hit.dot(u));
  }

  move(x, y) {
    const { drag, hot, mode } = this;
    if (!drag) return; // Escape, or the robot was replaced
    const now = this.measure(x, y);
    if (now === null) return;
    drag.from ??= now;
    const by = now - drag.from;
    drag.from = now;
    drag.turned += mode === 'turn' && !drag.along ? snapAngle(by, 0) : by; // the short way around, so it can go on past 180°
    const key = mode === 'move' ? 'xyz' : 'rpy';
    const next = drag.before[key][hot] + drag.turned;
    const value = mode === 'move' ? snapLength(next, this.snap.move) : snapAngle(next, this.snap.turn);
    if (value === this.value[key][hot]) return;
    this.set({ ...this.value, [key]: this.value[key].map((v, i) => (i === hot ? value : v)) });
    this.onChange(structuredClone(this.value));
  }

  /** Put it, and what's on it, there. */
  set(value) {
    this.value = value;
    const { object, joint } = this.found;
    if (object) applyOrigin(object, value);
    if (joint) this.view.updateConnection(joint);
  }

  stop() {
    this.keys?.abort();
    this.drag = null;
  }

  /** Let go. */
  end() {
    const { drag, value } = this;
    this.stop();
    if (drag && JSON.stringify(drag.before) !== JSON.stringify(value)) this.onDone(structuredClone(value));
  }

  /** Put back what's being dragged. */
  cancel() {
    if (!this.drag) return;
    const { before } = this.drag;
    this.stop();
    this.set(before);
    this.onChange(structuredClone(before));
    if (this.viewer.holding) this.viewer.letGo();
  }
}
