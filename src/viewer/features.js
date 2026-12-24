// What can be measured on a mesh: its flat faces, edges, corners, round holes and shafts, found from the triangles.
import * as THREE from 'three';

const SMOOTH = Math.cos((25 * Math.PI) / 180); // triangles that meet at less than this are one curved surface
const FLAT = Math.cos((0.5 * Math.PI) / 180);
// shortcut: above this only points are found, as sorting out the edges takes over a second; a worker would lift it.
const MAX_TRIANGLES = 200_000;

const cache = new WeakMap(); // geometry -> its topology, or null

/** The triangles with shared corners joined, their neighbours, and the sharp edges at each corner. */
export function topologyOf(geometry) {
  if (cache.has(geometry)) return cache.get(geometry);
  const { position } = geometry.attributes;
  const { index } = geometry;
  const count = (index?.count ?? position.count) / 3;
  if (count > MAX_TRIANGLES || !count) {
    cache.set(geometry, null);
    return null;
  }
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const grid = Math.max(geometry.boundingBox.getSize(new THREE.Vector3()).length() * 1e-6, 1e-12);
  const points = [];
  const ids = new Map();
  const joined = Array.from({ length: position.count }, (_, i) => {
    const p = new THREE.Vector3().fromBufferAttribute(position, i);
    const key = `${Math.round(p.x / grid)},${Math.round(p.y / grid)},${Math.round(p.z / grid)}`;
    if (!ids.has(key)) ids.set(key, points.push(p) - 1);
    return ids.get(key);
  });
  const corners = new Int32Array(count * 3);
  for (let i = 0; i < corners.length; i++) corners[i] = joined[index ? index.getX(i) : i];

  const normals = [];
  const areas = new Float64Array(count);
  const edges = new Map(); // corner pair -> { a, b, tris }
  const edgesOf = Array.from({ length: count }, () => []);
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  for (let t = 0; t < count; t++) {
    const [a, b, c] = corners.subarray(t * 3, t * 3 + 3);
    const n = new THREE.Vector3().crossVectors(e1.subVectors(points[b], points[a]), e2.subVectors(points[c], points[a]));
    areas[t] = n.length() / 2;
    normals.push(n.normalize());
    if (a === b || b === c || c === a) continue; // at the pole of a sphere, say
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = Math.min(p, q) * points.length + Math.max(p, q);
      if (!edges.has(key)) edges.set(key, { a: p, b: q, tris: [] });
      edges.get(key).tris.push(t);
      edgesOf[t].push(edges.get(key));
    }
  }
  const sharpAt = new Map(); // corner -> its sharp edges
  for (const e of edges.values()) {
    e.sharp = e.tris.length !== 2 || normals[e.tris[0]].dot(normals[e.tris[1]]) < SMOOTH;
    if (e.sharp) for (const p of [e.a, e.b]) sharpAt.set(p, [...(sharpAt.get(p) || []), e]);
  }
  const topology = { points, corners, normals, areas, edgesOf, sharpAt, surfaces: [] };
  cache.set(geometry, topology);
  return topology;
}

function flood(topo, start, joins) {
  const found = new Set([start]);
  for (const t of found) {
    for (const e of topo.edgesOf[t]) {
      if (e.tris.length !== 2) continue;
      const next = e.tris[0] === t ? e.tris[1] : e.tris[0];
      if (!found.has(next) && joins(t, next)) found.add(next);
    }
  }
  return found;
}

const areaOf = (topo, tris) => [...tris].reduce((sum, t) => sum + topo.areas[t], 0);

/** The surface a triangle is on: { type: 'face'|'cylinder'|'curved', tris, edges (the sharp ones around it), … } */
export function surfaceAt(topo, tri) {
  if (topo.surfaces[tri]) return topo.surfaces[tri];
  const { normals } = topo;
  const flat = flood(topo, tri, (_, n) => normals[tri].dot(normals[n]) > FLAT);
  const smooth = flood(topo, tri, (t, n) => normals[t].dot(normals[n]) > SMOOTH);
  const cylinder = smooth.size > flat.size ? fitCylinder(topo, smooth) : null;
  let surface;
  if (cylinder) surface = { type: 'cylinder', tris: smooth, ...cylinder };
  else {
    // One facet of something round isn't a face; a flat side with rounded edges is.
    const beside = new Set([...flat].flatMap((t) => topo.edgesOf[t].filter((e) => !e.sharp).flatMap((e) => e.tris)).filter((t) => !flat.has(t)));
    const biggest = Math.max(0, ...[...beside].map((t) => areaOf(topo, flood(topo, t, (_, n) => normals[t].dot(normals[n]) > FLAT))));
    surface = areaOf(topo, flat) > biggest * 2 ? { type: 'face', tris: flat, normal: normals[tri] } : { type: 'curved', tris: smooth };
  }
  surface.edges = [...new Set([...surface.tris].flatMap((t) => topo.edgesOf[t]))].filter((e) => e.sharp);
  for (const t of surface.tris) topo.surfaces[t] = surface;
  return surface;
}

/** A circle through points around `axis`: { center, radius }, or null if they aren't on one. */
function fitCircle(points, axis, tolerance) {
  const u = new THREE.Vector3(Math.abs(axis.x) < 0.9 ? 1 : 0, Math.abs(axis.x) < 0.9 ? 0 : 1, 0).cross(axis).normalize();
  const v = axis.clone().cross(u);
  const from = points[0];
  // Least squares for x² + y² = 2ax + 2by + c.
  const m = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
  const rhs = new THREE.Vector3();
  const size = Math.max(...points.map((p) => p.distanceTo(from))) || 1;
  const flat = points.map((p) => {
    const d = p.clone().sub(from).divideScalar(size);
    return [d.dot(u), d.dot(v)];
  });
  const s = m.elements;
  for (const [x, y] of flat) {
    const z = x * x + y * y;
    const row = [x, y, 1];
    for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) s[k * 3 + i] += row[i] * row[k];
    rhs.add(new THREE.Vector3(x * z, y * z, z));
  }
  if (Math.abs(m.determinant()) < 1e-9) return null;
  rhs.applyMatrix3(m.invert());
  const [a, b] = [rhs.x / 2, rhs.y / 2];
  const r = Math.sqrt(rhs.z + a * a + b * b);
  if (!flat.every(([x, y]) => Math.abs(Math.hypot(x - a, y - b) - r) < r * tolerance)) return null;
  return { center: from.clone().addScaledVector(u, a * size).addScaledVector(v, b * size), radius: r * size };
}

function fitCylinder(topo, tris) {
  const normals = [...tris].filter((t) => topo.areas[t] > 0).map((t) => topo.normals[t]);
  const across = normals.reduce((best, n) => (Math.abs(n.dot(normals[0])) < Math.abs(best.dot(normals[0])) ? n : best), normals[0]);
  const axis = new THREE.Vector3().crossVectors(normals[0], across);
  if (axis.length() < 0.3) return null;
  axis.normalize();
  if (!normals.every((n) => Math.abs(n.dot(axis)) < 0.02)) return null;
  const points = [...new Set([...tris].flatMap((t) => [...topo.corners.subarray(t * 3, t * 3 + 3)]))].map((i) => topo.points[i]);
  const circle = fitCircle(points, axis, 0.02);
  if (!circle) return null;
  const along = points.map((p) => p.clone().sub(circle.center).dot(axis));
  return {
    radius: circle.radius,
    a: circle.center.clone().addScaledVector(axis, Math.min(...along)),
    b: circle.center.clone().addScaledVector(axis, Math.max(...along)),
  };
}

const other = (e, p) => (e.a === p ? e.b : e.a);
const direction = (topo, e, from) => topo.points[other(e, from)].clone().sub(topo.points[from]).normalize();

/** The next sharp edge past a corner when the line goes on there, turning less than `limit` (a cosine). */
function onwards(topo, e, p, limit) {
  const at = topo.sharpAt.get(p);
  if (at.length !== 2) return null;
  const next = at[0] === e ? at[1] : at[0];
  return -direction(topo, e, p).dot(direction(topo, next, p)) > limit ? next : null;
}

export const isCorner = (topo, e, p) => !onwards(topo, e, p, SMOOTH);

/** All of the edge that a piece of it is on: { type: 'edge', a, b }, { type: 'circle', center, radius, normal }, or null for another curve. */
export function edgeAt(topo, e) {
  const follow = (limit) => {
    const chain = [e];
    const ends = [e.a, e.b];
    for (const side of [0, 1]) {
      for (let at = e, next; (next = onwards(topo, at, ends[side], limit)) && !chain.includes(next); at = next) {
        chain.push(next);
        ends[side] = other(next, ends[side]);
      }
    }
    return { chain, ends };
  };
  const curve = follow(SMOOTH);
  if (curve.chain.length >= 5) {
    const points = [...new Set(curve.chain.flatMap((x) => [x.a, x.b]))].map((i) => topo.points[i]);
    const [p, q, r] = [0, 1 / 3, 2 / 3].map((f) => points.toSorted((s, t) => s.distanceTo(points[0]) - t.distanceTo(points[0]))[Math.floor(f * points.length)]);
    const normal = q.clone().sub(p).cross(r.clone().sub(p));
    if (normal.length() > 1e-6 * p.distanceTo(q) ** 2) {
      normal.normalize();
      const circle = fitCircle(points, normal, 0.01);
      const size = circle?.radius ?? 0;
      if (circle && points.every((x) => Math.abs(x.clone().sub(p).dot(normal)) < size * 0.01)) return { type: 'circle', ...circle, normal, points };
    }
  }
  const straight = follow(Math.cos(Math.PI / 180));
  if (straight.chain.length === 1 && curve.chain.length >= 5) return null; // a piece of some other curve
  return { type: 'edge', a: topo.points[straight.ends[0]], b: topo.points[straight.ends[1]] };
}
