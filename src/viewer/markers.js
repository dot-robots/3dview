import * as THREE from 'three';

// Brand palette (docs/assets/branding/color_palette.svg)
export const DOT_RED = 0xc73737;
export const DOT_BLACK = 0x000000;
export const DOT_GRAY = 0xe6e6e6;

// "Ink" for dark marker parts (arcs, caps, prismatic axes); light in dark mode.
let INK = 0x000000;
export function setMarkerInk(dark) {
  INK = dark ? 0xeeeeee : 0x000000;
}

const AXIS_COLORS = [0xd03b3b, 0x2fa84f, 0x2f6fd0]; // RViz convention: x red, y green, z blue

// ---- shared unit geometry (all built along +Z) -------------------------------
const shaft = new THREE.CylinderGeometry(1, 1, 1, 12).rotateX(Math.PI / 2).translate(0, 0, 0.5);
const cone = new THREE.ConeGeometry(1, 1, 18).rotateX(Math.PI / 2).translate(0, 0, 0.5);
const sphere = new THREE.SphereGeometry(1, 20, 14);
const cube = new THREE.BoxGeometry(1, 1, 1);
const SHARED = new Set([shaft, cone, sphere, cube]);

const lit = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.05, ...extra });
const hidden = new THREE.MeshBasicMaterial({ visible: false });

function arrow(length, radius, color, headLen = length * 0.22, headRadius = radius * 2.6) {
  const g = new THREE.Group();
  const mat = lit(color);
  const s = new THREE.Mesh(shaft, mat);
  s.scale.set(radius, radius, length - headLen);
  const h = new THREE.Mesh(cone, mat);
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

/** Joint origin + axis marker, in the joint frame. Unit size; scale the group. */
export function createJointMarker(joint) {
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
  const proxy = new THREE.Mesh(sphere, hidden);
  proxy.scale.setScalar(0.25);
  g.add(proxy);
  return g;
}

/**
 * Position + limit indicator for a movable joint, built in absolute units
 * (prismatic travel is in metres, so this can't simply be scaled).
 *   revolute   -> arc from lower to upper, needle at current angle
 *   continuous -> full ring, needle at current angle
 *   prismatic  -> track from lower to upper, puck at current position
 * Returns { group, update(value, outOfLimits) }.
 */
export function createLimitMarker(joint, size, limits) {
  const group = alignZ(new THREE.Group(), joint.axis);
  const tube = size * 0.028;
  const ink = INK;
  const arcMat = new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.45, depthWrite: false });
  const faintMat = new THREE.MeshBasicMaterial({ color: ink, transparent: true, opacity: 0.12, depthWrite: false });
  const capMat = lit(ink);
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
    if (!o.isMesh) return;
    if (o.userData.ownGeometry) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) if (m && m !== hidden) m.dispose();
  });
}
