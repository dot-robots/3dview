import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { densityOf } from '../src/viewer/density.js';
import { faceOf } from '../src/viewer/features.js';

/** Triangles per patch at a place, in the mesh's numbers. */
const at = ({ values, size, origin, f }, p) => {
  const [i, j, k] = p.map((v, n) => Math.round(v * f[n] - origin[n]));
  return values[i + size[0] * (j + size[1] * k)];
};

test('triangles are counted where they are, and a big one everywhere it is', () => {
  const plane = new THREE.PlaneGeometry(1, 1, 100, 100); // 20,000 triangles on 1 m²
  const d = densityOf(plane, [1, 1, 1], 0.05);
  const each = 20000 * 0.05 ** 2;
  assert.ok(Math.abs(at(d, [0, 0, 0]) / each - 1) < 0.15, `${at(d, [0, 0, 0])} is not ${each}`);
  const mm = densityOf(new THREE.PlaneGeometry(1000, 1000, 100, 100), [0.001, 0.001, 0.001], 0.05);
  assert.ok(Math.abs(at(mm, [0, 0, 0]) / each - 1) < 0.15);
  const two = densityOf(new THREE.PlaneGeometry(1, 1), [1, 1, 1], 0.05);
  assert.ok([[0, 0, 0], [0.3, 0.3, 0], [-0.4, 0.2, 0]].every((p) => at(two, p) > 0 && at(two, p) < 0.02));
});

test('a small part is not dense because it is small', () => {
  assert.ok(densityOf(new THREE.BoxGeometry(0.001, 0.001, 0.001), [1, 1, 1], 0.05).most <= 24);
});

test('whole flat faces: on a ball, a turned pipe, in a very big mesh, and one triangle', () => {
  const box = new THREE.BoxGeometry(1, 1, 1, 200, 200, 200); // 480,000 triangles: too many to sort out
  assert.equal(faceOf(box, 5).length / 3, 80000);
  assert.equal(faceOf(box, 5, false).length / 3, 1);
  assert.equal(faceOf(new THREE.BoxGeometry(1, 1, 1, 3, 3, 3), 0).length / 3, 18);
  assert.equal(faceOf(new THREE.CylinderGeometry(1, 1, 2, 24, 4), 0).length / 3, 8); // its strip from end to end
  assert.equal(faceOf(new THREE.SphereGeometry(1, 24, 16), 100).length / 3, 2);
});
