// Simpler versions of detailed meshes, for computers that can't draw them quickly enough while something moves.
import * as THREE from 'three';

const FEW = 1000; // triangles: not worth simplifying
const cache = new WeakMap(); // geometry -> Map of cell size -> the simpler one, or null

/** The geometry with the corners in each cell of a grid put together, or null if that saves little. It shares its corners with the original. */
export function coarsen(geometry, cell) {
  const { index, attributes: { position } } = geometry;
  if (!index || index.count < FEW * 3) return null;
  if (!cache.has(geometry)) cache.set(geometry, new Map());
  const made = cache.get(geometry);
  if (made.has(cell)) return made.get(cell);
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const [nx, ny] = [Math.floor((max.x - min.x) / cell) + 1, Math.floor((max.y - min.y) / cell) + 1];
  const first = new Map(); // cell -> the corner that stands for it
  const stands = new Uint32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const at = Math.floor((position.getX(i) - min.x) / cell) + nx * (Math.floor((position.getY(i) - min.y) / cell) + ny * Math.floor((position.getZ(i) - min.z) / cell));
    if (!first.has(at)) first.set(at, i);
    stands[i] = first.get(at);
  }
  const left = [];
  const groups = []; // one for each material, if there are several
  for (const { start, count, materialIndex } of geometry.groups.length ? geometry.groups : [{ start: 0, count: index.count }]) {
    const from = left.length;
    for (let i = start; i < start + count; i += 3) {
      const [a, b, c] = [stands[index.getX(i)], stands[index.getX(i + 1)], stands[index.getX(i + 2)]];
      if (a !== b && b !== c && c !== a) left.push(a, b, c);
    }
    groups.push([from, left.length - from, materialIndex]);
  }
  let coarse = null;
  if (left.length < index.count * 0.6) {
    coarse = new THREE.BufferGeometry().setIndex(left);
    if (geometry.groups.length) for (const g of groups) coarse.addGroup(...g);
    Object.assign(coarse.attributes, geometry.attributes);
    coarse.boundingBox = geometry.boundingBox;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    coarse.boundingSphere = geometry.boundingSphere;
  }
  made.set(cell, coarse);
  return coarse;
}

/** Calls draw() with simpler meshes in the scene, which has its own back afterward. finest: the size of the smallest details to keep, in meters. */
export function drawCoarse(scene, finest, draw) {
  const swapped = [];
  scene.traverseVisible((o) => {
    const full = o.isMesh ? o.geometry : o.userData.full; // or what's drawn over a mesh, see setWires
    if (!full?.index || full.index.count < FEW * 3) return;
    const cell = 2 ** Math.round(Math.log2(finest / (o.matrixWorld.getMaxScaleOnAxis() || 1)));
    const coarse = coarsen(full, cell);
    if (coarse) {
      swapped.push([o, o.geometry]);
      o.geometry = coarse;
    }
  });
  try {
    draw();
  } finally {
    for (const [o, geometry] of swapped) o.geometry = geometry;
  }
}
