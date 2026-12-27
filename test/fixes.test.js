import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { createConnection } from '../src/viewer/markers.js';
import { MeshLibrary } from '../src/viewer/meshes.js';

test('where two lines between frames meet, the same dot is always on top', () => {
  const orders = createConnection().group.children.filter((o) => o.geometry.type === 'SphereGeometry' && o.material.opacity === 1).map((o) => o.renderOrder);
  assert.equal(new Set(orders).size, 2);
});

test('frames in the same place have no line, not even its round ends', () => {
  const { group, update } = createConnection();
  update(new THREE.Vector3(), 1);
  assert.ok(group.children.every((o) => !o.visible));
  update(new THREE.Vector3(0, 0, 1), 1);
  assert.ok(group.children.every((o) => o.visible));
});

test('a picture that is opened again is not the old one any more', () => {
  const lib = new MeshLibrary();
  const file = new Blob(['a']);
  lib.addFiles([{ path: 'a.png', file }, { path: 'b.png', file }]);
  let gone = 0;
  lib.textures = new Map(['file:a.png', 'file:b.png'].map((key) => [key, { dispose: () => (gone += 1) }]));
  lib.addFiles([{ path: 'a.png', file }]);
  assert.deepEqual([[...lib.textures.keys()], gone], [['file:b.png'], 1]);
});
