import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { around, viewFrom } from '../src/viewer/orbit.js';

const v = (...p) => new THREE.Vector3(...p);
const near = (a, b) => assert.ok(a.distanceTo(b) < 1e-4, `${a.toArray()} is not ${b.toArray()}`);

test('the camera goes around, not through', () => {
  near(around(v(2, 0, 0), v(-1, 0, 0), 0), v(2, 0, 0));
  near(around(v(2, 0, 0), v(-1, 0, 0), 1), v(-1, 0, 0));
  assert.ok(Math.abs(around(v(2, 0, 0), v(-1, 0, 0), 0.5).length() - 1.5) < 1e-9);
  near(around(v(-1, 0.1, 0), v(-1, -0.1, 0), 0.5), v(-Math.hypot(1, 0.1), 0, 0)); // the short way
});

test('straight down has x to the right', () => {
  const d = viewFrom([0, 0, 5]);
  near(d, v(0, 0, 1));
  near(v(0, 0, 1).cross(d).normalize(), v(1, 0, 0));
  near(viewFrom([0, 3, 0]), v(0, 1, 0));
});
