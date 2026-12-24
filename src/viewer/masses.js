// What each part weighs, and whether that can be right for its size.
import * as THREE from 'three';

// kg/m³. Hollow parts drawn solid can go as low as this, and hardly anything robots are made of is above it.
const LIGHTEST = 50;
const HEAVIEST = 12_000;
export const MASS_COLORS = { from: '#cfe3f5', to: '#0b3c6f', missing: '#e0332b', odd: '#e0a100' };

const volumes = new WeakMap();

/** The volume inside a geometry, or null if it isn't closed. */
export function volumeOf(geometry) {
  if (volumes.has(geometry)) return volumes.get(geometry);
  const { index, attributes: { position } } = geometry;
  const [a, b, c, n, open] = Array.from({ length: 5 }, () => new THREE.Vector3());
  const count = index?.count ?? position.count;
  let volume = 0;
  let area = 0;
  for (let i = 0; i < count; i += 3) {
    [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, index ? index.getX(i + k) : i + k));
    volume += a.dot(n.crossVectors(b, c)) / 6;
    n.crossVectors(b.sub(a), c.sub(a));
    area += n.length();
    open.add(n);
  }
  const result = open.length() < area * 1e-3 ? Math.abs(volume) : null; // the sides of something closed cancel out
  volumes.set(geometry, result);
  return result;
}

/**
 * Map of link name -> { mass (kg, or null), volume (m³, or null), density (kg/m³, or null), problem: null|'missing'|'light'|'heavy' }.
 * Links with nothing to see and no mass are only frames, so they're left out.
 */
export function linkMasses(view) {
  view.root.updateWorldMatrix(true, true);
  const out = new Map();
  for (const [name, l] of view.links) {
    const mass = l.data.inertial?.mass || null;
    const shapes = l.data.visuals.length ? l.visual : l.collision;
    if (!shapes.children.length && !mass) continue;
    let volume = 0;
    shapes.traverse((o) => {
      if (!o.isMesh || volume === null) return;
      const v = volumeOf(o.geometry);
      volume = v === null ? null : volume + v * Math.abs(o.matrixWorld.determinant());
    });
    const density = mass && volume ? mass / volume : null;
    const problem = !mass || mass < 0 ? 'missing' : density && density < LIGHTEST ? 'light' : density > HEAVIEST ? 'heavy' : null;
    out.set(name, { mass, volume: volume || null, density, problem });
  }
  return out;
}

/** A colour for each part: darker is heavier; red has no mass, amber can't be right. */
export function massColors(masses) {
  const known = [...masses.values()].filter((m) => m.mass > 0).map((m) => Math.log(m.mass));
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const [from, to] = [new THREE.Color(MASS_COLORS.from), new THREE.Color(MASS_COLORS.to)];
  return new Map([...masses].map(([name, m]) => {
    if (m.problem) return [name, m.problem === 'missing' ? MASS_COLORS.missing : MASS_COLORS.odd];
    const t = high > low ? (Math.log(m.mass) - low) / (high - low) : 0.5;
    return [name, `#${from.clone().lerp(to, t).getHexString()}`];
  }));
}

export const formatMass = (kg) => (kg === null ? 'no mass' : kg < 0.1 ? `${+(kg * 1000).toPrecision(3)} g` : `${+kg.toPrecision(3)} kg`);

/** A mass's centre and inertia for a link as if it were its bounding box: { xyz, ixx, iyy, izz }, or null if it has no shape. */
export function boxInertia(view, link, mass) {
  const l = view.links.get(link);
  view.root.updateWorldMatrix(true, true);
  const toLink = l.obj.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  (l.data.visuals.length ? l.visual : l.collision).traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    box.union(o.geometry.boundingBox.clone().applyMatrix4(toLink.clone().multiply(o.matrixWorld)));
  });
  if (box.isEmpty()) return null;
  const { x, y, z } = box.getSize(new THREE.Vector3());
  const k = mass / 12;
  return { xyz: box.getCenter(new THREE.Vector3()).toArray(), ixx: k * (y * y + z * z), iyy: k * (x * x + z * z), izz: k * (x * x + y * y) };
}
