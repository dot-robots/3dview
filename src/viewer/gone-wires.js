// The edges of triangles that a simpler version of a robot or 3D file no longer has.
import * as THREE from 'three';

const NEAR = 5e-6; // of the size: corners this close are the same one
const LIFT = 0.004; // of the size: that much toward the camera, or the simpler surface would cover many

/** A table of whole numbers -> their place in the order they came in, for millions of them. */
class Numbers {
  constructor(most) {
    this.slots = new Int32Array(2 ** Math.ceil(Math.log2(most * 1.6 + 2))).fill(-1);
    this.keys = new Float64Array(most);
    this.count = 0;
  }

  slot(key) {
    const mask = this.slots.length - 1;
    let at = Math.imul((key % 4294967296) ^ Math.imul(key / 4294967296, 0x9e3779b1), 0x85ebca6b);
    at = (at ^ (at >>> 15)) & mask;
    while (this.slots[at] >= 0 && this.keys[this.slots[at]] !== key) at = (at + 1) & mask;
    return at;
  }

  /** -1 if it isn't there */
  find(key) {
    return this.slots[this.slot(key)];
  }

  /** @returns {number} its place, also if it was there already */
  add(key) {
    const at = this.slot(key);
    if (this.slots[at] < 0) {
      this.keys[this.count] = key;
      this.slots[at] = this.count++;
    }
    return this.slots[at];
  }
}

/** The meshes that are seen of a RobotView, and where they are in it. */
function meshesOf(view) {
  view.root.updateWorldMatrix(true, true);
  const back = view.root.matrixWorld.clone().invert();
  const found = [];
  for (const { visual } of view.links.values()) {
    visual.traverse((mesh) => {
      const position = mesh.isMesh && mesh.geometry.attributes.position;
      if (!position?.count) return;
      const matrix = back.clone().multiply(mesh.matrixWorld);
      const e = matrix.elements;
      const points = new Float64Array(position.count * 3);
      for (let i = 0; i < position.count; i++) {
        const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
        for (let k = 0; k < 3; k++) points[i * 3 + k] = e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k];
      }
      found.push({ mesh, points, index: mesh.geometry.index?.array ?? null, count: mesh.geometry.index?.count ?? position.count });
    });
  }
  return found;
}

/**
 * The wires of the RobotView `before` that `after`, a simpler version in the same pose, doesn't have, in red. `after` isn't needed any more then.
 * @returns {{ group, count, dispose() }} group: in before.root. count: how many wires that are
 */
export function goneWires(before, after) {
  const [old, now] = [before, after].map(meshesOf);
  const [min, max] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (const { points } of [...old, ...now]) {
    for (let i = 0; i < points.length; i++) {
      if (points[i] < min[i % 3]) min[i % 3] = points[i];
      if (points[i] > max[i % 3]) max[i % 3] = points[i];
    }
  }
  const size = Math.hypot(...max.map((v, k) => v - min[k])) || 1;
  const cell = size * NEAR;
  const across = Math.ceil(1 / NEAR) + 4; // cells
  const keyOf = (x, y, z) => ((x + 1) * across + y + 1) * across + z + 1; // under 2^53

  const sum = (list, of) => list.reduce((total, m) => total + of(m), 0);
  const places = new Numbers(sum(now, (m) => m.points.length / 3));
  const wires = new Numbers(sum(now, (m) => m.count));
  const wireOf = (a, b) => (a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a);
  for (const { points, index, count } of now) {
    const ids = new Int32Array(points.length / 3);
    for (let i = 0; i < ids.length; i++) ids[i] = places.add(keyOf(...[0, 1, 2].map((k) => Math.round((points[i * 3 + k] - min[k]) / cell))));
    for (let i = 0; i < count; i++) {
      const j = i % 3 === 2 ? i - 2 : i + 1;
      wires.add(wireOf(ids[index ? index[i] : i], ids[index ? index[j] : j]));
    }
  }

  // The same corner after a round trip through a file can be just across the border of a cell, so there it's looked for on both sides.
  const placeOf = (points, i) => {
    const at = [0, 1, 2].map((k) => (points[i * 3 + k] - min[k]) / cell);
    const sides = at.map((v) => {
      const near = Math.round(v);
      const off = v - near;
      return Math.abs(off) > 0.4 ? [near, near + Math.sign(off)] : [near];
    });
    for (const x of sides[0]) for (const y of sides[1]) for (const z of sides[2]) {
      const id = places.find(keyOf(x, y, z));
      if (id >= 0) return id;
    }
    return -1;
  };

  const material = new THREE.LineBasicMaterial({ color: 0xff2015 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      if (isPerspectiveMatrix(projectionMatrix)) mvPosition.xyz -= normalize(mvPosition.xyz) * ${(size * LIFT).toExponential()};
      else mvPosition.z += ${(size * LIFT).toExponential()};
      gl_Position = projectionMatrix * mvPosition;`);
  };
  material.customProgramCacheKey = () => `gone wires ${size}`;
  const group = new THREE.Group();
  let total = 0;
  for (const { mesh, points, index, count } of old) {
    const ids = new Int32Array(points.length / 3);
    for (let i = 0; i < ids.length; i++) ids[i] = placeOf(points, i);
    const gone = [];
    const own = new Numbers(count); // two triangles share most of them
    for (let i = 0; i < count; i++) {
      const j = i % 3 === 2 ? i - 2 : i + 1;
      const [a, b] = [index ? index[i] : i, index ? index[j] : j];
      if (ids[a] >= 0 && ids[b] >= 0 && wires.find(wireOf(ids[a], ids[b])) >= 0) continue;
      const known = own.count;
      own.add(wireOf(a, b));
      if (own.count > known) gone.push(a, b);
    }
    if (!gone.length) continue;
    total += gone.length / 2;
    const geometry = new THREE.BufferGeometry().setIndex(gone).setAttribute('position', mesh.geometry.attributes.position);
    const lines = new THREE.LineSegments(geometry, material);
    lines.updateMatrixWorld = () => {
      mesh.updateWorldMatrix(true, false);
      lines.matrixWorld.copy(mesh.matrixWorld);
    };
    lines.raycast = () => {};
    lines.onBeforeRender = () => (material.clippingPlanes = [mesh.material].flat()[0].clippingPlanes);
    lines.frustumCulled = false;
    lines.renderOrder = 1;
    group.add(lines);
  }
  before.root.add(group);
  return {
    group,
    count: total,
    dispose() {
      for (const { geometry } of group.children) geometry.dispose();
      material.dispose();
      group.removeFromParent();
    },
  };
}
