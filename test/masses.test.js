import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { inertiaBox, principalInertia } from '../src/viewer/masses.js';

const close = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} is not ${b}`));
// A box of 2 kg
const size = [0.1, 0.2, 0.3];
const own = [0.2 ** 2 + 0.3 ** 2, 0.1 ** 2 + 0.3 ** 2, 0.1 ** 2 + 0.2 ** 2].map((v) => (v * 2) / 12);

test('the inertia of a turned box gives that box back', () => {
  const turned = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.4, -1.1, 2));
  const m = turned.clone().multiply(new THREE.Matrix4().makeScale(...own)).multiply(turned.clone().transpose()).elements;
  const { moments, axes } = principalInertia({ ixx: m[0], ixy: m[1], ixz: m[2], iyy: m[5], iyz: m[6], izz: m[10] });
  close([...moments].sort(), [...own].sort());
  close(inertiaBox(2, moments).sort(), size);
  assert.ok(Math.abs(axes.determinant() - 1) < 1e-9); // turned, not mirrored
  const back = axes.clone().multiply(new THREE.Matrix4().makeScale(...moments)).multiply(axes.clone().transpose()).elements;
  close(back, m);
});

test('inertias nothing real can have', () => {
  close(inertiaBox(2, own), size);
  assert.equal(inertiaBox(1, [1, 1, 3]), null);
  assert.equal(inertiaBox(1, [1, 1, -0.1]), null);
  assert.equal(inertiaBox(0, [1, 1, 1]), null);
  assert.ok(inertiaBox(1, [0.5, 0.5, 1.001])); // a thin plate, rounded
});
