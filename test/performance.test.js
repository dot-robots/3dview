import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { FrameLog } from '../src/viewer/frames.js';
import { meshInfo } from '../src/viewer/mesh-info.js';

test('frame rate, without the pauses when nothing was drawn', () => {
  const log = new FrameLog();
  assert.equal(log.read(0).fps, null);
  for (let i = 0; i < 10; i++) log.add({ at: i * 20, ms: 5 });
  assert.equal(Math.round(log.read(200).fps), 50);
  for (let i = 0; i < 10; i++) log.add({ at: 9000 + i * 100, ms: 30 });
  const r = log.read(9950);
  assert.equal(Math.round(r.fps), 10);
  assert.deepEqual([r.slowest, r.ms, r.still, r.gaps.length], [100, 30, false, 9]);
  assert.ok(log.read(12000).still);
  for (let i = 0; i < 500; i++) log.add({ at: 20000 + i * 10, ms: 1 });
  assert.ok(log.frames.length <= 120 && Math.round(log.read(25000).fps) === 100);
});

test('what a mesh holds: shared geometry and textures count once', () => {
  const g = new THREE.BoxGeometry();
  const m = new THREE.MeshStandardMaterial();
  m.map = m.emissiveMap = new THREE.DataTexture(new Uint8Array(64 * 32 * 4), 64, 32);
  const object = new THREE.Group().add(new THREE.Mesh(g, m), new THREE.Mesh(g, m), new THREE.Mesh(g, Array(6).fill(m)));
  const info = meshInfo({ object });
  assert.deepEqual([info.triangles, info.corners, info.pieces, info.textures], [36, 24, 8, [{ width: 64, height: 32 }]]);
  assert.equal(info.memory, 24 * 8 * 4 + 36 * 2 + Math.round((64 * 32 * 16) / 3));
  assert.equal(meshInfo({ geometry: g }).triangles, 12);
});
