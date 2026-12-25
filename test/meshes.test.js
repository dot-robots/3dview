import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cadMesh } from '../src/viewer/meshes.js';

test('faces of a CAD part with the same colour are drawn together', () => {
  const [red, blue] = [[1, 0, 0], [0, 0, 1]];
  const mesh = cadMesh({
    name: 'plate', color: blue, attributes: { position: { array: Array(36).fill(0) } }, index: { array: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    brep_faces: [{ first: 0, last: 0, color: red }, { first: 1, last: 2, color: null }, { first: 3, last: 3, color: red }],
  });
  assert.deepEqual([...mesh.geometry.index.array], [0, 1, 2, 9, 10, 11, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(mesh.geometry.groups, [{ start: 0, count: 6, materialIndex: 0 }, { start: 6, count: 6, materialIndex: 1 }]);
  assert.deepEqual(mesh.material.map((m) => m.color.getHexString()), ['ff0000', '0000ff']);
});
