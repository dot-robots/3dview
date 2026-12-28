// Where what's seen of a link sticks out of its collision shapes, so it could touch something without that being noticed.
import * as THREE from 'three';
import { treeOf } from './bvh.js';

const SLICE = 12; // ms of work before the page gets a turn
const ACROSS = 40; // big triangles are split until they're at most this part of the link
const FEWEST = 1e-9; // m: less than this is on the surface

const [_p, _q, _r] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/** How far a point is outside a primitive shape of a URDF, in its own frame. */
function outsideOf(geo) {
  const beyond = (x, y, z = 0) => Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0));
  switch (geo.type) {
    case 'box': return ({ x, y, z }) => beyond(Math.abs(x) - geo.size[0] / 2, Math.abs(y) - geo.size[1] / 2, Math.abs(z) - geo.size[2] / 2);
    case 'cylinder': return ({ x, y, z }) => beyond(Math.hypot(x, y) - geo.radius, Math.abs(z) - geo.length / 2);
    case 'capsule': return ({ x, y, z }) => Math.max(0, Math.hypot(x, y, Math.max(Math.abs(z) - geo.length / 2, 0)) - geo.radius);
    default: return (p) => Math.max(0, p.length() - geo.radius);
  }
}

/** [(world point, the farthest that matters) => meters outside of it, 0 inside] for each collision shape of a link */
function shapesOf(link) {
  const found = [];
  link.data.collisions.forEach(({ geometry }, i) => {
    const shape = link.collision.children[i];
    if (!shape) return;
    if (geometry.type !== 'mesh') {
      const inverse = shape.matrixWorld.clone().invert();
      const far = outsideOf(geometry);
      found.unshift((p) => far(_q.copy(p).applyMatrix4(inverse))); // the quick ones first
      return;
    }
    shape.traverse((mesh) => {
      if (!mesh.isMesh || !mesh.geometry.attributes.position?.count) return;
      const tree = treeOf(mesh.geometry);
      const inverse = mesh.matrixWorld.clone().invert();
      const least = Math.min(...AXES.map((_, i) => _r.setFromMatrixColumn(mesh.matrixWorld, i).length())) || 1;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox;
      const ray = new THREE.Ray();
      const inside = () => box.containsPoint(_q) && AXES.every((axis) => {
        ray.origin.copy(_q);
        ray.direction.copy(axis);
        const hit = tree.raycastFirst(ray, THREE.DoubleSide);
        return hit && hit.face.normal.dot(axis) > 0;
      });
      const hit = {};
      const how = (p, most) => {
        _q.copy(p).applyMatrix4(inverse);
        if (inside()) return 0;
        // shortcut: with a scale that isn't the same all around, the nearest point can be a little off; measure in world space if that matters.
        return tree.closestPointToPoint(_q, hit, 0, most / least) ? _r.copy(hit.point).applyMatrix4(mesh.matrixWorld).distanceTo(p) : Infinity;
      };
      how.mesh = mesh;
      found.push(how);
    });
  });
  return found;
}

/** Of a triangle with these three values at its corners, evenly in between: [the part of it that's above t, the sum of the values there]. */
export function above(a, b, c, t) {
  const [lo, mid, hi] = [a, b, c].sort((x, y) => x - y);
  if (hi <= t) return [0, 0];
  const mean = (lo + mid + hi) / 3;
  if (lo >= t) return [1, mean];
  if (mid <= t) {
    const part = ((hi - t) * (hi - t)) / ((hi - lo) * (hi - mid));
    return [part, (part * (hi + 2 * t)) / 3];
  }
  const under = ((t - lo) * (t - lo)) / ((mid - lo) * (hi - lo));
  return [1 - under, mean - (under * (lo + 2 * t)) / 3];
}

/**
 * Where the visual shapes of a RobotView's links are outside of all of their collision shapes together, colored by how far.
 * group: for the scene, untransformed; it follows the joints. most: the farthest of all, in meters, which has the darkest color.
 * links: [{ link, share: the part of its area that's outside (0 to 1), most, mean: meters }], or { link, missing: 'visual' | 'collision' }.
 * Links with neither are only frames, so they're left out.
 */
export class OutsideCheck {
  /** links: their names, or all. tolerance: meters that don't count. onProgress(0 to 1). */
  static async find(view, { links = null, tolerance = 0.001, signal, onProgress = () => {} } = {}) {
    view.root.updateWorldMatrix(true, true);
    const names = [...(links ?? view.links.keys())].filter((name) => view.links.has(name));
    const parts = [];
    const missing = new Map();
    let turn = performance.now();
    const rest = async (done) => {
      if (performance.now() - turn < SLICE) return;
      onProgress(done);
      await new Promise((resolve) => setTimeout(resolve));
      signal?.throwIfAborted();
      turn = performance.now();
    };
    signal?.throwIfAborted();
    for (const [n, name] of names.entries()) {
      const link = view.links.get(name);
      const { visuals, collisions } = link.data;
      if (!visuals.length || !collisions.length) {
        if (visuals.length || collisions.length) missing.set(name, visuals.length ? 'collision' : 'visual');
        continue;
      }
      const meshes = [];
      link.visual.traverse((o) => o.isMesh && o.geometry.attributes.position?.count && meshes.push(o));
      const shapes = shapesOf(link);
      if (!meshes.length || !shapes.length) { // files that weren't found
        missing.set(name, shapes.length ? 'visual' : 'collision');
        continue;
      }
      const box = new THREE.Box3();
      for (const mesh of meshes) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      }
      const longest = box.getSize(new THREE.Vector3()).length() / ACROSS;
      for (const [m, mesh] of meshes.entries()) {
        // The same file for both, in the same place: nothing is outside, and there's no need to look for long.
        const same = shapes.some(({ mesh: o }) => o?.geometry === mesh.geometry && o.matrixWorld.elements.every((v, i) => Math.abs(v - mesh.matrixWorld.elements[i]) < 1e-9));
        parts.push({ link: name, mesh, ...(await measure(mesh, same ? [() => 0] : shapes, longest, (done) => rest((n + (m + done) / meshes.length) / names.length))) });
      }
    }
    onProgress(1);
    return new OutsideCheck(parts, missing, names, tolerance);
  }

  constructor(parts, missing, names, tolerance) {
    Object.assign(this, { parts, missing, names });
    this.most = parts.reduce((most, p) => Math.max(most, p.most), 0);
    this.group = new THREE.Group();
    this.uniforms = { tolerance: { value: 0 }, most: { value: this.most || 1 } };
    this.material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, flatShading: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = `attribute float outside;\nvarying float vOutside;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvOutside = outside;');
      shader.fragmentShader = `uniform float tolerance, most;\nvarying float vOutside;\n${shader.fragmentShader}`.replace('#include <color_fragment>', `
        if (vOutside <= tolerance) discard;
        diffuseColor.rgb = mix(vec3(1.0, 0.36, 0.28), vec3(0.23, 0.0, 0.01), clamp(vOutside / most, 0.0, 1.0));`);
    };
    for (const { mesh, points, far, corners } of parts) {
      const index = [];
      for (let i = 0; i < corners.length; i += 3) if (far[corners[i]] > FEWEST || far[corners[i + 1]] > FEWEST || far[corners[i + 2]] > FEWEST) index.push(corners[i], corners[i + 1], corners[i + 2]);
      if (!index.length) continue;
      const geometry = new THREE.BufferGeometry().setIndex(index)
        .setAttribute('position', new THREE.BufferAttribute(points, 3))
        .setAttribute('outside', new THREE.BufferAttribute(far, 1));
      this.group.add(follow(new THREE.Mesh(geometry, this.material), mesh));
    }
    this.tolerance = tolerance;
  }

  get tolerance() {
    return this.uniforms.tolerance.value;
  }

  /** Meters. Quick: nothing has to be measured again. */
  set tolerance(meters) {
    this.uniforms.tolerance.value = Math.max(meters, FEWEST);
    this.material.needsUpdate = true; // so it's drawn again
    this.links = this.names.flatMap((link) => {
      if (this.missing.has(link)) return [{ link, missing: this.missing.get(link) }];
      const own = this.parts.filter((p) => p.link === link);
      if (!own.length) return [];
      let [all, out, sum, most] = [0, 0, 0, 0];
      for (const { far, corners, areas } of own) {
        areas.forEach((area, t) => {
          const [a, b, c] = [far[corners[t * 3]], far[corners[t * 3 + 1]], far[corners[t * 3 + 2]]];
          const [part, total] = above(a, b, c, this.tolerance);
          all += area;
          out += area * part;
          sum += area * total;
          if (part) most = Math.max(most, a, b, c);
        });
      }
      return [{ link, share: all ? out / all : 0, most, mean: out ? sum / out : 0 }];
    });
  }

  dispose() {
    for (const { geometry } of this.group.children) geometry.dispose();
    this.group.clear();
    this.group.removeFromParent();
    this.material.dispose();
  }
}

/** Keep something where a mesh is, also when a joint moves it. */
function follow(o, mesh) {
  o.updateMatrixWorld = () => {
    mesh.updateWorldMatrix(true, false);
    o.matrixWorld.copy(mesh.matrixWorld);
  };
  o.raycast = () => {};
  o.onBeforeRender = (renderer, scene, camera, geometry, material) => (material.clippingPlanes = [mesh.material].flat()[0].clippingPlanes); // cut by the section too
  o.frustumCulled = false;
  return o;
}

/** A mesh with its big triangles split, and how far each corner is outside: { points, far, corners, areas (m²), most } */
async function measure(mesh, shapes, longest, rest) {
  const { index, attributes: { position } } = mesh.geometry;
  const { matrixWorld } = mesh;
  const points = [];
  const world = [];
  for (let i = 0; i < position.count; i++) {
    _p.fromBufferAttribute(position, i);
    points.push(_p.x, _p.y, _p.z);
    _p.applyMatrix4(matrixWorld);
    world.push(_p.x, _p.y, _p.z);
  }
  const middles = new Map(); // edge -> the corner in the middle of it
  const middle = (a, b) => {
    const key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a;
    let m = middles.get(key);
    if (m === undefined) {
      middles.set(key, (m = points.length / 3));
      for (const list of [points, world]) for (let k = 0; k < 3; k++) list.push((list[a * 3 + k] + list[b * 3 + k]) / 2);
    }
    return m;
  };
  const length = (a, b) => Math.hypot(world[a * 3] - world[b * 3], world[a * 3 + 1] - world[b * 3 + 1], world[a * 3 + 2] - world[b * 3 + 2]);
  const corners = [];
  const areas = [];
  const count = index?.count ?? position.count;
  const todo = [];
  for (let i = 0; i + 2 < count; i += 3) {
    todo.push(index ? index.getX(i) : i, index ? index.getX(i + 1) : i + 1, index ? index.getX(i + 2) : i + 2);
    while (todo.length) {
      const [c, b, a] = [todo.pop(), todo.pop(), todo.pop()];
      const [ab, bc, ca] = [length(a, b), length(b, c), length(c, a)];
      const most = Math.max(ab, bc, ca);
      if (most > longest) {
        const [p, q, r] = most === ab ? [a, b, c] : most === bc ? [b, c, a] : [c, a, b];
        const m = middle(p, q);
        todo.push(p, m, r, m, q, r);
        continue;
      }
      corners.push(a, b, c);
      const s = (ab + bc + ca) / 2;
      areas.push(Math.sqrt(Math.max(0, s * (s - ab) * (s - bc) * (s - ca))));
    }
    if (i % 3000 === 0) await rest(0);
  }
  const far = new Float32Array(points.length / 3);
  let most = 0;
  for (let i = 0; i < far.length; i++) {
    _p.fromArray(world, i * 3);
    let least = Infinity;
    for (const how of shapes) if ((least = Math.min(least, how(_p, least))) === 0) break;
    far[i] = least;
    most = Math.max(most, least);
    if (i % 50 === 0) await rest(i / far.length);
  }
  return { points: new Float32Array(points), far, corners, areas, most };
}
