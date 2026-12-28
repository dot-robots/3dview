import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

// Brand palette (docs/assets/branding/color_palette.svg)
export const DOT_RED = 0xc73737;

// "Ink" for dark marker parts (arcs, caps, prismatic axes); light in dark mode.
let INK = 0x000000;
export function setMarkerInk(dark) {
  INK = dark ? 0xeeeeee : 0x000000;
}

const SOFT_COLOR = 0xe0a100; // between a joint's soft and hard limits
// Between frames: teal, apart from the axes and the joints. Lighter at the parent, deeper at the child.
const CONNECTION_FROM = 0x5fd3c6;
const CONNECTION_TO = 0x0b6e75;
const CONNECTION_MIDDLE = new THREE.Color(CONNECTION_FROM).lerp(new THREE.Color(CONNECTION_TO), 0.5).getHex();
const AXIS_COLORS = [0xd03b3b, 0x2fa84f, 0x2f6fd0]; // RViz convention: x red, y green, z blue

// ---- shared unit geometry (all built along +Z) -------------------------------
const shaft = new THREE.CylinderGeometry(1, 1, 1, 12).rotateX(Math.PI / 2).translate(0, 0, 0.5);
const cone = new THREE.ConeGeometry(1, 1, 18).rotateX(Math.PI / 2).translate(0, 0, 0.5);
const sphere = new THREE.SphereGeometry(1, 20, 14);
const cube = new THREE.BoxGeometry(1, 1, 1);
const halfSphere = new THREE.SphereGeometry(1, 20, 7, 0, 2 * Math.PI, 0, Math.PI / 2).rotateX(Math.PI / 2);
const halfCube = new THREE.BoxGeometry(1, 1, 0.5).translate(0, 0, 0.25);
const line = new LineGeometry().setPositions([0, 0, 0, 0, 0, 1])
  .setColors([CONNECTION_FROM, CONNECTION_TO].flatMap((c) => new THREE.Color(c).toArray()));
const SHARED = new Set([shaft, cone, sphere, cube, halfSphere, halfCube]);

const lit = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.05, ...extra });
const hidden = new THREE.MeshBasicMaterial({ visible: false });

function arrow(length, radius, color, headLen = length * 0.22, headRadius = radius * 2.6, headColor = color) {
  const g = new THREE.Group();
  const mat = lit(color);
  const s = new THREE.Mesh(shaft, mat);
  s.scale.set(radius, radius, length - headLen);
  const h = new THREE.Mesh(cone, headColor === color ? mat : lit(headColor));
  h.scale.set(headRadius, headRadius, headLen);
  h.position.z = length - headLen;
  g.add(s, h);
  return g;
}

/** Rotate a +Z-built object so +Z points along `dir`. */
function alignZ(obj, dir) {
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...dir).normalize());
  return obj;
}

/** RGB axes triad for a link frame. Unit length; scale the returned group. */
export function createFrameTriad() {
  const g = new THREE.Group();
  const dirs = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  dirs.forEach((d, i) => g.add(alignZ(arrow(1, 0.035, AXIS_COLORS[i]), d)));
  const center = new THREE.Mesh(sphere, lit(0xffffff));
  center.scale.setScalar(0.07);
  g.add(center);
  // Fat invisible proxy so the triad is easy to hover.
  const proxy = new THREE.Mesh(sphere, hidden);
  proxy.scale.setScalar(0.3);
  proxy.position.set(0.15, 0.15, 0.15);
  g.add(proxy);
  return g;
}

export const JOINT_COLORS = {
  revolute: DOT_RED,
  continuous: DOT_RED,
  prismatic: null, // ink
  fixed: 0x9a9a9a,
  floating: 0x6a6a6a,
  planar: 0x6a6a6a,
};

/** The same, half in the parent's color and half, where the axis points, in the child's. White around it, as each half is on a part of that color. */
function createTwoColorMarker(joint, [parent, child]) {
  const g = new THREE.Group();
  const fixed = joint.type === 'fixed';
  const body = alignZ(new THREE.Group(), fixed ? [0, 0, 1] : joint.axis);
  const [half, whole, size] = fixed ? [halfCube, cube, 0.34] : [halfSphere, sphere, 0.22];
  [child, parent].forEach((color, i) => {
    const side = new THREE.Mesh(half, lit(color));
    side.scale.setScalar(size);
    side.rotation.x = i * Math.PI;
    body.add(side);
  });
  const edge = new THREE.Mesh(whole, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide }));
  edge.scale.setScalar(size * 1.2);
  body.add(edge);
  if (joint.type === 'prismatic') {
    const back = arrow(1, 0.045, parent);
    back.rotation.x = Math.PI;
    body.add(arrow(1, 0.045, child), back);
  } else if (joint.type === 'revolute' || joint.type === 'continuous') body.add(arrow(1.25, 0.045, parent, 0.35, 0.13, child));
  g.add(body);
  // Seen through the parts, as it's usually inside them: drawn last, and only among themselves is there a front and back.
  body.traverse((o) => {
    if (!o.isMesh) return;
    o.material.transparent = true;
    o.renderOrder = o === edge ? 8.6 : 8.7;
  });
  edge.onBeforeRender = (renderer) => renderer.clearDepth();
  g.userData.onTop = true;
  return g;
}

/** Joint origin + axis marker, in the joint frame. Unit size; scale the group. colors: [the parent link's, the child's], to show those. */
export function createJointMarker(joint, colors = null) {
  const g = colors ? createTwoColorMarker(joint, colors) : createPlainMarker(joint);
  const proxy = new THREE.Mesh(sphere, hidden);
  proxy.scale.setScalar(0.25);
  g.add(proxy);
  return g;
}

function createPlainMarker(joint) {
  const g = new THREE.Group();
  const color = JOINT_COLORS[joint.type] ?? INK;
  if (joint.type === 'fixed') {
    const c = new THREE.Mesh(cube, lit(color));
    c.scale.setScalar(0.16);
    g.add(c);
  } else {
    const s = new THREE.Mesh(sphere, lit(color));
    s.scale.setScalar(0.11);
    g.add(s);
  }
  if (joint.type === 'revolute' || joint.type === 'continuous') {
    const a = alignZ(arrow(1.25, 0.03, color), joint.axis);
    g.add(a);
  } else if (joint.type === 'prismatic') {
    g.add(alignZ(arrow(1.0, 0.03, color), joint.axis));
    g.add(alignZ(arrow(1.0, 0.03, color), joint.axis.map((v) => -v)));
  }
  return g;
}

/**
 * Line from a frame to a child frame: a dot on each, and a color that deepens toward the child, as the small
 * arrowhead points. A light edge keeps it readable over any part. It goes in the parent's frame and is drawn
 * through the meshes, as frames are usually inside them.
 * Returns { group, update(to, size) }: `to` is the child's origin in the parent's frame.
 */
export function createConnection() {
  const group = new THREE.Group();
  const add = (o, renderOrder) => {
    o.renderOrder = renderOrder; // under the active joint
    o.frustumCulled = false;
    o.raycast = () => {};
    group.add(o);
    return o;
  };
  const onTop = { depthTest: false, transparent: true };
  const edge = { ...onTop, color: 0xffffff, opacity: 0.9 };
  const flat = (geometry, look, order) => add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ ...onTop, ...look })), order);
  const lines = [
    add(new Line2(line, new LineMaterial({ ...edge, linewidth: 6 })), 8.1),
    add(new Line2(line, new LineMaterial({ ...onTop, vertexColors: true, linewidth: 3 })), 8.3),
  ];
  // One line's end is where the next one starts: always the same dot on top, or they'd flicker.
  const dots = [CONNECTION_FROM, CONNECTION_TO].map((color, i) => [flat(sphere, edge, 8.2), flat(sphere, { color }, 8.5 - i * 0.05)]);
  const head = [flat(cone, edge, 8.2), flat(cone, { color: CONNECTION_MIDDLE }, 8.4)];
  return {
    group,
    /** Where a ray hits the line itself: apart from raycast, so that looking for a mesh never finds a line. */
    hit(raycaster) {
      const hits = [];
      if (group.visible && lines[0].visible) Line2.prototype.raycast.call(lines[0], raycaster, hits);
      return hits[0] ?? null;
    },
    update(to, size) {
      const length = to.length();
      for (const o of group.children) o.visible = length > 1e-6; // frames in the same place have no line
      if (length <= 1e-6) return;
      alignZ(group, to.toArray());
      for (const l of lines) l.scale.z = length;
      const r = Math.min(size * 0.1, length * 0.12);
      dots.forEach(([outer, inner], i) => {
        outer.scale.setScalar(r * 1.45);
        inner.scale.setScalar(r);
        outer.position.z = inner.position.z = i * length;
      });
      const h = Math.min(size * 0.34, length * 0.3);
      const [outer, inner] = head;
      inner.scale.set(h * 0.34, h * 0.34, h);
      outer.scale.set(h * 0.52, h * 0.52, h * 1.4);
      inner.position.z = (length - h) / 2;
      outer.position.z = inner.position.z - h * 0.14;
    },
  };
}

/**
 * Position + limit indicator for a movable joint, built in absolute units
 * (prismatic travel is in meters, so this can't simply be scaled).
 *   revolute   -> arc from lower to upper, needle at current angle
 *   continuous -> full ring, needle at current angle
 *   prismatic  -> track from lower to upper, puck at current position
 * `soft`: the safety controller's limits. What's between them and the hard ones is amber.
 * Returns { group, update(value, outOfLimits) }.
 */
export function createLimitMarker(joint, size, limits, soft = null) {
  const group = alignZ(new THREE.Group(), joint.axis);
  const tube = size * 0.028;
  const ink = INK;
  const arcMat = new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.45, depthWrite: false });
  const faintMat = new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.12, depthWrite: false });
  const capMat = lit(ink);
  const softMat = lit(SOFT_COLOR);
  // The stretches between the soft and hard limits, and where the soft ones are.
  const within = (v) => (limits ? Math.min(limits.upper, Math.max(limits.lower, v)) : v);
  const softEnds = soft ? [within(soft.lower), within(soft.upper)] : [];
  const softZones = soft && limits ? [[limits.lower, softEnds[0]], [softEnds[1], limits.upper]].filter(([a, b]) => b - a > 1e-6) : [];
  const needleMat = lit(DOT_RED, { emissive: 0x200000 });

  let update;
  if (joint.type === 'revolute' || joint.type === 'continuous') {
    const R = size;
    const span = limits ? limits.upper - limits.lower : 2 * Math.PI;
    const full = joint.type === 'continuous' || !limits || span >= 2 * Math.PI - 1e-6;

    // Faint reference circle so out-of-limit positions still read clearly.
    group.add(new THREE.Mesh(new THREE.TorusGeometry(R, tube * 0.5, 6, 96), faintMat));

    if (full) {
      group.add(new THREE.Mesh(new THREE.TorusGeometry(R, tube, 8, 96), arcMat));
    } else if (span > 1e-6) {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(R, tube, 8, Math.max(8, Math.ceil(span * 24)), span), arcMat);
      arc.rotation.z = limits.lower;
      group.add(arc);
    }
    if (!full) {
      for (const a of [limits.lower, limits.upper]) {
        const cap = new THREE.Mesh(cube, capMat);
        cap.scale.set(size * 0.22, tube * 2.2, tube * 2.2);
        cap.position.set(Math.cos(a) * R, Math.sin(a) * R, 0);
        cap.rotation.z = a;
        group.add(cap);
      }
    }
    for (const [a, b] of softZones) {
      const zone = new THREE.Mesh(new THREE.TorusGeometry(R, tube * 1.25, 8, Math.max(8, Math.ceil((b - a) * 24)), b - a), softMat);
      zone.rotation.z = a;
      group.add(zone);
    }
    for (const a of softEnds) {
      const cap = new THREE.Mesh(cube, softMat);
      cap.scale.set(size * 0.16, tube * 2, tube * 2);
      cap.position.set(Math.cos(a) * R, Math.sin(a) * R, 0);
      cap.rotation.z = a;
      group.add(cap);
    }
    // Zero tick
    const zero = new THREE.Mesh(sphere, capMat);
    zero.scale.setScalar(tube * 1.6);
    zero.position.set(R, 0, 0);
    group.add(zero);

    const needle = new THREE.Group();
    const stick = new THREE.Mesh(shaft, needleMat);
    stick.rotation.y = Math.PI / 2; // +Z -> +X
    stick.scale.set(tube * 0.9, tube * 0.9, R);
    const tip = new THREE.Mesh(sphere, needleMat);
    tip.scale.setScalar(size * 0.09);
    tip.position.x = R;
    const tipProxy = new THREE.Mesh(sphere, hidden);
    tipProxy.scale.setScalar(size * 0.2);
    tipProxy.position.x = R;
    needle.add(stick, tip, tipProxy);
    group.add(needle);

    update = (value, out) => {
      needle.rotation.z = value;
      arcMat.color.setHex(out ? DOT_RED : ink);
      arcMat.opacity = out ? 0.8 : 0.45;
    };
  } else {
    // prismatic
    const lo = limits ? limits.lower : 0;
    const hi = limits ? limits.upper : 0;
    if (hi - lo > 1e-9) {
      const track = new THREE.Mesh(shaft, arcMat);
      track.scale.set(tube, tube, hi - lo);
      track.position.z = lo;
      group.add(track);
    }
    for (const z of [lo, hi]) {
      const cap = new THREE.Mesh(shaft, capMat);
      cap.scale.set(size * 0.11, size * 0.11, tube * 1.5);
      cap.position.z = z - tube * 0.75;
      group.add(cap);
    }
    for (const [a, b] of softZones) {
      const zone = new THREE.Mesh(shaft, softMat);
      zone.scale.set(tube * 1.25, tube * 1.25, b - a);
      zone.position.z = a;
      group.add(zone);
    }
    for (const z of softEnds) {
      const cap = new THREE.Mesh(shaft, softMat);
      cap.scale.set(size * 0.08, size * 0.08, tube * 1.4);
      cap.position.z = z - tube * 0.7;
      group.add(cap);
    }
    const puck = new THREE.Group();
    const p = new THREE.Mesh(sphere, needleMat);
    p.scale.setScalar(size * 0.09);
    const pProxy = new THREE.Mesh(sphere, hidden);
    pProxy.scale.setScalar(size * 0.2);
    puck.add(p, pProxy);
    group.add(puck);
    update = (value, out) => {
      puck.position.z = value;
      arcMat.color.setHex(out ? DOT_RED : ink);
      arcMat.opacity = out ? 0.8 : 0.45;
    };
  }
  group.traverse((o) => {
    if (o.isMesh && !SHARED.has(o.geometry)) o.userData.ownGeometry = true;
  });
  return { group, update };
}

/** Toggle a glow on every lit material in a marker subtree. */
export function setMarkerHighlight(root, on) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material?.visible) return;
    const m = o.material;
    if (m.emissive) {
      if (m.userData.baseEmissive === undefined) m.userData.baseEmissive = m.emissive.getHex();
      m.emissive.setHex(on ? 0x8a1818 : m.userData.baseEmissive);
    }
  });
}

/** Dispose materials, plus geometries flagged as owned (shared/cached ones are left alone). */
export function disposeTree(root) {
  root.traverse((o) => {
    if (!o.isMesh && !o.isLineSegments && !o.isPoints) return;
    if (o.userData.ownGeometry) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) if (m && m !== hidden) m.dispose();
  });
}
