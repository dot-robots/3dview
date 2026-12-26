// Lining parts up: the joints are moved until faces, edges, holes and points are how they were asked to be.
import * as THREE from 'three';
import { MOVABLE_TYPES } from '../urdf/parser.js';
import { jointLimits } from './robot.js';
import { Picker, placed } from './picker.js';

const REACHED = 1e-6; // radians, or lengths as a part of the robot's size
const MET = 1e-4; // a bit more, for joint values rounded when they're saved

/** What a picked and placed thing is when lined up with `other`: a plane, a line or a point. */
function asShape(f, other) {
  if (f.type === 'face') return { kind: 'plane', p: f.at, d: f.normal };
  if (f.type === 'edge' || f.type === 'cylinder') return { kind: 'line', p: f.a, d: f.b.clone().sub(f.a).normalize() };
  // A round hole: its axis next to something with a direction, its center on a face or a point.
  if (f.type === 'circle' && ['edge', 'cylinder', 'circle'].includes(other)) return { kind: 'line', p: f.at, d: f.normal };
  return { kind: 'point', p: f.at, d: f.type === 'circle' ? f.normal : null };
}

/** The ways these two can be lined up: { parallel, perpendicular, touch } -> what to call it, for those that apply. */
export function relations(A, B) {
  const [a, b] = [asShape(A, B.type), asShape(B, A.type)];
  const kinds = [a.kind, b.kind].sort().join(' ');
  const touch = { 'plane plane': 'Flush', 'line line': 'In line', 'line plane': 'On the plane', 'plane point': 'On the plane', 'line point': 'On the line', 'point point': 'Together' }[kinds];
  return { ...(a.d && b.d ? { parallel: 'Parallel', perpendicular: 'Perpendicular' } : {}), touch };
}

/** How far off a constraint is, as numbers that are all 0 when it's met. sign: which way round, 1 or -1. */
export function errorsOf({ relation, sign }, A, B, size) {
  let [a, b] = [asShape(A, B.type), asShape(B, A.type)];
  // A line's direction is square to a plane's normal when they're parallel. A hole's rim counts as flat.
  const flat = (s) => s.kind !== 'line';
  const mixed = a.d && b.d && flat(a) !== flat(b);
  const same = () => a.d.clone().multiplyScalar(sign).sub(b.d).toArray();
  const square = () => [a.d.dot(b.d)];
  if (relation === 'parallel') return mixed ? square() : same();
  if (relation === 'perpendicular') return mixed ? same() : square();
  if (b.kind === 'plane' || (b.kind === 'line' && a.kind === 'point')) [a, b] = [b, a];
  const w = b.p.clone().sub(a.p).divideScalar(size);
  if (a.kind === 'plane') return [...(b.kind === 'plane' ? same() : b.kind === 'line' ? square() : []), w.dot(a.d)];
  if (a.kind === 'line') return [...(b.kind === 'line' ? same() : []), ...w.addScaledVector(a.d, -w.dot(a.d))];
  return w.toArray();
}

/** The way round that's nearest to how they are now. */
function nearestSign(A, B) {
  const [a, b] = [asShape(A, B.type), asShape(B, A.type)];
  return a.d && b.d && a.d.dot(b.d) < 0 ? -1 : 1;
}

function solveLinear(m, r) {
  const n = r.length;
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[best][i])) best = k;
    [m[i], m[best], r[i], r[best]] = [m[best], m[i], r[best], r[i]];
    for (let k = i + 1; k < n; k++) {
      const f = m[k][i] / m[i][i];
      for (let c = i; c < n; c++) m[k][c] -= f * m[i][c];
      r[k] -= f * r[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) r[i] -= m[i][c] * r[c];
    r[i] /= m[i][i];
  }
  return r;
}

const sumOf = (r) => r.reduce((s, v) => s + v * v, 0);

/** Levenberg-Marquardt within bounds: from x, the nearest place where the errors are smallest. */
function descend(errors, x, lower, upper) {
  let r = errors(x);
  let lambda = 1e-3;
  for (let round = 0; round < 100 && sumOf(r) > 1e-22; round++) {
    const columns = x.map((_, i) => {
      const at = (d) => errors(x.map((v, k) => (k === i ? v + d : v)));
      const [p, q] = [at(1e-6), at(-1e-6)];
      return p.map((v, k) => (v - q[k]) / 2e-6);
    });
    const slope = columns.map((c) => -c.reduce((s, v, k) => s + v * r[k], 0));
    // A joint at its limit that would go past it stays out of this step.
    const free = x.map((_, i) => i).filter((i) => !(x[i] <= lower[i] && slope[i] < 0) && !(x[i] >= upper[i] && slope[i] > 0));
    if (!free.length) break;
    let better = false;
    for (; lambda < 1e8 && !better; lambda *= better ? 1 : 8) {
      const m = free.map((i) => free.map((k) => columns[i].reduce((s, v, e) => s + v * columns[k][e], 0) + (i === k ? lambda : 0)));
      const step = solveLinear(m, free.map((i) => slope[i]));
      const next = x.slice();
      free.forEach((i, k) => (next[i] = Math.min(upper[i], Math.max(lower[i], x[i] + Math.max(-1, Math.min(1, step[k]))))));
      const found = errors(next);
      if (sumOf(found) < sumOf(r) * (1 - 1e-9)) [x, r, better] = [next, found, true];
    }
    if (!better) break;
    lambda = Math.max(lambda / 20, 1e-12);
  }
  return { x, ok: r.every((v) => Math.abs(v) < REACHED) };
}

/**
 * Joint values that meet every constraint, moving as little as it can.
 * @param model { joints: Map, parentJoint: Map } of the URDF
 * @param constraints [{ a, b, relation, sign }], a and b as Picker finds them
 * @param values Map of joint -> value now, for the joints that don't follow another
 * @param options size: of the robot; limits(joint) => { lower, upper } | null; mimic(joint) => { master, factor, offset };
 *   base: where the robot is
 * @returns Map of joint -> value for those that can help, null if there's no way, or undefined if no joint moves one from the other
 */
export function solve(model, constraints, values, { size = 1, limits = () => null, mimic = (n) => ({ master: n, factor: 1, offset: 0 }), base = new THREE.Matrix4() } = {}) {
  const chains = new Map();
  const chainOf = (link) => {
    if (!chains.has(link)) {
      const chain = [];
      for (let n = model.parentJoint.get(link); n; n = model.parentJoint.get(model.joints.get(n).parent)) chain.unshift(n);
      chains.set(link, chain);
    }
    return chains.get(link);
  };
  const names = new Set();
  for (const { a, b } of constraints) {
    const [A, B] = [a, b].map((f) => (f.world ? [] : chainOf(f.link)));
    const between = [...A.filter((n) => !B.includes(n)), ...B.filter((n) => !A.includes(n))].filter((n) => MOVABLE_TYPES.has(model.joints.get(n).type));
    if (!between.length) return undefined;
    for (const n of between) names.add(mimic(n).master);
  }
  const vars = [...names].filter((n) => values.has(n));
  if (!vars.length) return undefined;

  const parts = new Map([...chains.values()].flat().map((n) => {
    const { origin, axis, type } = model.joints.get(n);
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...origin.rpy, 'ZYX')).setPosition(...origin.xyz);
    return [n, { origin: m, axis: new THREE.Vector3(...axis).normalize(), type, ...mimic(n) }];
  }));
  // Sliding joints count in robot sizes, so a meter isn't the same as a radian.
  const unit = vars.map((n) => (model.joints.get(n).type === 'prismatic' ? size : 1));
  const errors = (x) => {
    const at = (n) => (vars.includes(n) ? x[vars.indexOf(n)] * unit[vars.indexOf(n)] : values.get(n) ?? 0);
    const poses = new Map();
    for (const [link, chain] of chains) {
      const m = base.clone();
      for (const n of chain) {
        const j = parts.get(n);
        m.multiply(j.origin);
        const q = at(j.master) * j.factor + j.offset;
        if (j.type === 'prismatic') m.multiply(new THREE.Matrix4().makeTranslation(j.axis.clone().multiplyScalar(q)));
        else if (MOVABLE_TYPES.has(j.type)) m.multiply(new THREE.Matrix4().makeRotationAxis(j.axis, q));
      }
      poses.set(link, m);
    }
    return constraints.flatMap((c) => errorsOf(c, placed(c.a, poses.get(c.a.link)), placed(c.b, poses.get(c.b.link)), size));
  };

  const bounds = vars.map((n, i) => {
    const l = limits(n);
    return l ? [l.lower / unit[i], l.upper / unit[i]] : [-Infinity, Infinity];
  });
  const [lower, upper] = [bounds.map((b) => b[0]), bounds.map((b) => b[1])];
  const start = vars.map((n, i) => Math.min(upper[i], Math.max(lower[i], values.get(n) / unit[i])));
  let best = descend(errors, start, lower, upper);
  if (!best.ok) {
    // Stuck there, or the wrong way round (exactly opposite has no slope): from other poses, the same ones every time.
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const cost = (x) => sumOf(x.map((v, i) => v - start[i]));
    for (let i = 0; i < 24; i++) {
      const from = start.map((v, k) => {
        const [lo, hi] = [Math.max(lower[k], v - Math.PI), Math.min(upper[k], v + Math.PI)];
        return i < 8 ? Math.min(hi, Math.max(lo, v + (random() - 0.5) * 0.6)) : lo + random() * (hi - lo);
      });
      const found = descend(errors, from, lower, upper);
      if (found.ok && (!best.ok || cost(found.x) < cost(best.x))) best = found;
    }
  }
  return best.ok ? new Map(vars.map((n, i) => [n, best.x[i] * unit[i]])) : null;
}

/**
 * The tool. While it's on (`setEnabled`), clicks pick two things (or pickWorld for one of them); `apply` lines them up,
 * and keeps the earlier ones lined up too. Nothing is moved when there's no way to do it.
 * A click on something that's picked unpicks it; replace(i) and unpick(i) change one of the two.
 * onChange({ picks, replacing, world: can one of the world's be picked now, options: { relation: name }, constraints: [{ a, b, relation, name, turnable, met }], moved })
 * onMove(Map of joint -> value): set these.
 */
export class Align extends Picker {
  constructor(viewer, { onChange = () => {}, onMove = () => {} } = {}) {
    super(viewer, 'align');
    Object.assign(this, { onChange, onMove });
    this.constraints = [];
    this.before = null; // the joints when it was opened
  }

  setEnabled(on) {
    this.constraints = [];
    this.before = null;
    super.setEnabled(on);
  }

  /** Only to line a part up with. */
  get offersWorld() {
    const other = this.replacing === null ? this.picks.length === 1 && this.picks[0] : this.picks[1 - this.replacing];
    return !!other && !other.world;
  }

  click(x, y) {
    const found = this.find(x, y);
    const again = found?.key === undefined ? -1 : this.picks.findIndex((f) => f.key === found.key);
    if (again >= 0 && this.replacing === null) this.unpick(again);
    else if (found) this.add(found);
  }

  refresh() {
    super.refresh();
    this.key = null;
  }

  update() {
    const was = this.view;
    super.update();
    if (!this.view) return;
    if (was !== this.view) {
      this.constraints = this.constraints.filter((c) => !this.isGone(c.a) && !this.isGone(c.b));
      this.before = null; // the joints may have other zeros now
      this.key = null;
    }
    this.before ??= new Map(this.view.values);
    const met = this.constraints.map((c) => errorsOf(c, this.place(c.a), this.place(c.b), this.size).every((v) => Math.abs(v) < MET));
    const moved = [...this.before].some(([n, v]) => Math.abs(v - this.view.values.get(n)) > 1e-9);
    const key = JSON.stringify([met, moved]);
    if (key === this.key) return;
    this.key = key;
    const about = ({ type, link, length, radius, world }) => ({ type, link, length, radius, world });
    this.onChange({
      picks: this.picks.map(about),
      replacing: this.replacing,
      world: this.offersWorld,
      options: this.picks[1] ? relations(...this.picks.map((f) => this.place(f))) : {},
      constraints: this.constraints.map((c, i) => ({ ...c, a: about(c.a), b: about(c.b), met: met[i] })),
      moved,
    });
  }

  get size() {
    return this.view.roughBounds().getSize(new THREE.Vector3()).length() || 1;
  }

  /** Move the joints so all of these are met. @returns 'ok', 'fixed' (no joint between them), 'limits' (only past them) or 'no' */
  meet(constraints) {
    const { view } = this;
    const options = { size: this.size, mimic: (n) => view.resolveMimic(n), base: view.root.matrixWorld };
    const limits = (n) => (view.respectLimits ? jointLimits(view.joints.get(n).data) : null);
    const found = solve(view.model, constraints, view.values, { ...options, limits });
    if (found === undefined) return 'fixed';
    if (!found) return view.respectLimits && solve(view.model, constraints, view.values, options) ? 'limits' : 'no';
    this.constraints = constraints;
    this.key = null;
    this.onMove(found);
    return 'ok';
  }

  /** Line up the two picked things. Like meet(), or 'same' when they're on one part. */
  apply(relation) {
    const [a, b] = this.picks;
    if ((a.world && b.world) || a.link === b.link) return 'same';
    const [A, B] = [this.place(a), this.place(b)];
    const c = { a, b, relation, sign: nearestSign(A, B), name: relations(A, B)[relation] };
    c.turnable = errorsOf(c, A, B, 1).some((v, i) => Math.abs(v - errorsOf({ ...c, sign: -c.sign }, A, B, 1)[i]) > 1e-9);
    const result = this.meet([...this.constraints, c]);
    if (result === 'ok') this.clear();
    return result;
  }

  /** The other way round: 180° from how it is. */
  turn(i) {
    return this.meet(this.constraints.map((c, k) => (k === i ? { ...c, sign: -c.sign } : c)));
  }

  /** Forget one. The parts stay where they are. */
  remove(i) {
    this.constraints.splice(i, 1);
    this.key = null;
  }

  /** The joints as they were when the tool was opened. */
  putBack() {
    this.constraints = [];
    this.clear();
    this.onMove(this.before);
  }
}
