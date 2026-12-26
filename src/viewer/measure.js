// Measuring between two things on the robot: the distance, with its x, y and z parts, and the angle.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { COLORS, Picker, onTop } from './picker.js';

const PARALLEL = (0.5 * Math.PI) / 180;

const isLine = (f) => f.type === 'edge' || f.type === 'cylinder';

/** The nearest points of two lines. Edges end where they end; axes go on. */
function nearestOnLines(A, B) {
  const d1 = A.b.clone().sub(A.a);
  const d2 = B.b.clone().sub(B.a);
  const r = A.a.clone().sub(B.a);
  const [a, e, b, c, f] = [d1.dot(d1), d2.dot(d2), d1.dot(d2), d1.dot(r), d2.dot(r)];
  const keep = (X, t) => (X.type === 'edge' ? Math.min(1, Math.max(0, t)) : t);
  const denominator = a * e - b * b;
  // Parallel: anywhere will do, so where it was clicked.
  let s = denominator > 1e-9 * a * e ? (b * f - c * e) / denominator : A.at.clone().sub(A.a).dot(d1) / a;
  s = keep(A, s);
  const t = keep(B, (b * s + f) / e);
  s = keep(A, (b * t - c) / a);
  return [A.a.clone().addScaledVector(d1, s), B.a.clone().addScaledVector(d2, t)];
}

/** From A to B: { from, to, angle (radians, or null), clicked: true if it's just between the clicked points }. */
export function between(A, B) {
  const flip = (r) => ({ ...r, from: r.to, to: r.from });
  if (B.type === 'face' && A.type !== 'face') return flip(between(B, A));
  if (isLine(B) && !isLine(A) && A.type !== 'face') return flip(between(B, A));
  const line = (X) => X.b.clone().sub(X.a).normalize();
  if (A.type === 'face') {
    const onA = (p) => p.clone().addScaledVector(A.normal, -p.clone().sub(A.at).dot(A.normal));
    if (B.type === 'face' || isLine(B)) {
      const cos = Math.min(1, Math.abs(A.normal.dot(B.type === 'face' ? B.normal : line(B))));
      const angle = B.type === 'face' ? Math.acos(cos) : Math.asin(cos);
      // The world's planes go on forever, so at an angle there's no distance to them.
      if (angle > PARALLEL) return { from: A.at, to: B.at, angle, clicked: true, angleOnly: !!(A.world || B.world) };
      if (B.type === 'face') return { from: A.at, to: A.at.clone().addScaledVector(B.normal, B.at.clone().sub(A.at).dot(B.normal)), angle: 0 };
      const middle = B.a.clone().add(B.b).multiplyScalar(0.5);
      return { from: onA(middle), to: middle, angle: 0 };
    }
    return { from: onA(B.at), to: B.at, angle: null };
  }
  if (isLine(A) && isLine(B)) {
    const [from, to] = nearestOnLines(A, B);
    return { from, to, angle: Math.acos(Math.min(1, Math.abs(line(A).dot(line(B))))) };
  }
  if (isLine(A)) {
    const d = A.b.clone().sub(A.a);
    let t = B.at.clone().sub(A.a).dot(d) / d.dot(d);
    if (A.type === 'edge') t = Math.min(1, Math.max(0, t));
    return { from: A.a.clone().addScaledVector(d, t), to: B.at, angle: null };
  }
  return { from: A.at, to: B.at, angle: null };
}

/**
 * The measuring tool. While it's on (`setEnabled`), clicks in the 3D view pick what to measure from and to.
 * onChange({ picks: [{ type, link, length?, radius?, world? }], result: null | { distance (null: only an angle), xyz, angle, clicked } })
 * format(meters) writes a length on the labels.
 */
export class Measure extends Picker {
  constructor(viewer, { onChange = () => {}, format = (v) => `${(v * 1000).toFixed(1)} mm` } = {}) {
    super(viewer, 'measure');
    Object.assign(this, { onChange, format });
    this.lines = [COLORS.mark, ...COLORS.axes].map((color, i) => {
      const line = new Line2(new LineGeometry(), new LineMaterial({ ...onTop, color, linewidth: i ? 2 : 3, dashed: false }));
      const el = document.createElement('div');
      el.className = `label3d label3d--measure label3d--measure-${i ? 'xyz'[i - 1] : 'total'}`;
      el.appendChild(document.createElement('span'));
      const label = new CSS2DObject(el);
      line.raycast = () => {};
      line.frustumCulled = false;
      line.renderOrder = 30 - i;
      line.visible = label.visible = false;
      this.group.add(line, label);
      return { line, label };
    });
  }

  update() {
    super.update();
    if (!this.view) return;
    const [A, B] = this.picks.map((f) => this.place(f));
    const r = B ? between(A, B) : null;
    const key = r ? [...r.from, ...r.to, r.angle].map((v) => Number(v).toFixed(7)).join() : '';
    if (key === this.key) return;
    this.key = key;
    this.drawResult(r?.angleOnly ? null : r);
    this.report(r);
  }

  refresh() {
    this.key = null;
    this.drawMarks();
    if (!this.picks[1]) {
      this.drawResult(null);
      this.report(null);
      this.key = '';
    }
  }

  report(r) {
    const d = r && r.to.clone().sub(r.from);
    this.onChange({
      picks: this.picks.map(({ type, link, length, radius, world }) => ({ type, link, length, radius, world })),
      result: r && { distance: r.angleOnly ? null : d.length(), xyz: d.toArray(), angle: r.angle, clicked: !!r.clicked },
    });
  }

  drawResult(r) {
    const draw = (i, from, to, text) => {
      const { line, label } = this.lines[i];
      line.visible = label.visible = !!from && from.distanceTo(to) > 1e-7;
      if (!line.visible) return;
      line.geometry.dispose();
      line.geometry = new LineGeometry().setPositions([...from, ...to]);
      label.position.copy(from).lerp(to, 0.5);
      label.element.firstChild.textContent = text;
    };
    if (!r) return this.lines.forEach((_, i) => draw(i));
    const d = r.to.clone().sub(r.from);
    draw(0, r.from, r.to, this.format(d.length()));
    // Along x, then y, then z. When it's all along one of them, its own line says it.
    const single = d.toArray().filter((v) => Math.abs(v) > 1e-6).length < 2;
    let at = r.from.clone();
    d.toArray().forEach((v, i) => {
      const next = at.clone().setComponent(i, r.to.getComponent(i));
      draw(i + 1, single ? null : at, next, `${'XYZ'[i]} ${this.format(v)}`);
      at = next;
    });
  }
}
