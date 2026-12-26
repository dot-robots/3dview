import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { judge } from '../src/viewer/hidden.js';

const flat = (n) => new THREE.PlaneGeometry(1, 1, n, n).toNonIndexed().attributes.position.array;
const none = (n) => new Uint32Array(n);

test('one that was missed among neighbors that were seen is seen, a hidden part of a surface stays hidden', () => {
  const positions = flat(10); // 200 triangles
  const hits = none(200).fill(50);
  hits[77] = 0;
  assert.ok(judge(positions, hits, none(200), 1000)[77] > 0);
  const half = none(200).map((_, t) => (t < 100 ? 50 : 0));
  assert.equal(judge(positions, half, none(200), 1000).filter((v) => !v).length, 100);
});

test('edges that peek through a seam do not count, unless there is nothing else', () => {
  const positions = flat(1);
  assert.deepEqual([...judge(positions, none(2), none(2).fill(3), 1000)], [0, 0]);
  assert.ok(judge(positions, none(2), none(2).fill(3), 5).every((v) => v > 0));
});
