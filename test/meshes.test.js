import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { cadMesh, weld } from '../src/viewer/meshes.js';
import { coarsen } from '../src/viewer/coarse.js';

test('faces of a CAD part with the same color are drawn together', () => {
  const [red, blue] = [[1, 0, 0], [0, 0, 1]];
  const mesh = cadMesh({
    name: 'plate', color: blue, attributes: { position: { array: Array(36).fill(0) } }, index: { array: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    brep_faces: [{ first: 0, last: 0, color: red }, { first: 1, last: 2, color: null }, { first: 3, last: 3, color: red }],
  });
  assert.deepEqual([...mesh.geometry.index.array], [0, 1, 2, 9, 10, 11, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(mesh.geometry.groups, [{ start: 0, count: 6, materialIndex: 0 }, { start: 6, count: 6, materialIndex: 1 }]);
  assert.deepEqual(mesh.material.map((m) => m.color.getHexString()), ['ff0000', '0000ff']);
});

test('corners that are the same are shared, and nothing else changes', () => {
  const box = new THREE.BoxGeometry(1, 2, 3).toNonIndexed();
  const before = [...box.attributes.position.array];
  weld(box);
  assert.equal(box.attributes.position.count, 24); // a box has 8 corners with 3 normals each
  assert.deepEqual([...box.toNonIndexed().attributes.position.array], before.map((v) => v + 0));
  const bare = new THREE.BoxGeometry(1, 2, 3).toNonIndexed();
  for (const name of ['normal', 'uv']) bare.deleteAttribute(name);
  assert.equal(weld(bare).attributes.position.count, 8);
});

test('a simpler version of a detailed mesh, with the same corners', () => {
  const ball = weld(new THREE.SphereGeometry(1, 200, 200).toNonIndexed());
  const coarse = coarsen(ball, 0.125);
  assert.equal(coarse.attributes.position, ball.attributes.position);
  assert.ok(coarse.index.count < ball.index.count / 10 && coarse.index.count > 1000, `${coarse.index.count}`);
  assert.equal(coarsen(ball, 0.125), coarse);
  assert.equal(coarsen(ball, 0.001), null); // it would save nothing
});

test('a simpler version keeps each material on its own triangles', () => {
  const ball = weld(new THREE.SphereGeometry(1, 200, 100).toNonIndexed());
  const half = Math.floor(ball.index.count / 6) * 3;
  ball.clearGroups();
  ball.addGroup(0, half, 1);
  ball.addGroup(half, ball.index.count - half, 0);
  const { groups, index, attributes: { position } } = coarsen(ball, 0.125);
  assert.deepEqual(groups.map((g) => g.materialIndex), [1, 0]);
  assert.deepEqual([groups[0].start, groups[1].start, groups[1].start + groups[1].count], [0, groups[0].count, index.count]);
  const side = ({ start, count }) => Math.sign(Array.from({ length: count }, (_, i) => position.getY(index.getX(start + i))).reduce((a, b) => a + b));
  assert.deepEqual(groups.map(side), [1, -1]);
});
