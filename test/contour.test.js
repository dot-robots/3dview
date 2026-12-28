import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { contourOf, isInside } from '../src/viewer/contour.js';
import { weld } from '../src/viewer/meshes.js';

const level = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.013);
/** Is the cut face there at these places along x? */
const filled = (geometry, xs, solid = true, plane = level) => {
  const pieces = contourOf(geometry, plane, solid);
  return xs.map((x) => isInside(pieces, plane.normal, new THREE.Vector3(x, 0.02, 0.013)));
};
/** Boxes in one geometry. inward: seen from inside, as the wall of a cavity. without: triangles to leave out */
function boxes(...list) {
  const corners = [];
  for (const { size, at = 0, inward = false, without = [] } of list) {
    const { array } = new THREE.BoxGeometry(size, size, size).translate(at, 0, 0).toNonIndexed().attributes.position;
    for (let t = 0; t < 12; t++) {
      if (without.includes(t)) continue;
      const tri = [0, 1, 2].map((k) => [...array.slice(t * 9 + k * 3, t * 9 + k * 3 + 3)]);
      corners.push(...(inward ? tri.reverse() : tri).flat());
    }
  }
  return weld(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(corners), 3)));
}

test('the cut face of a closed mesh, with its cavity open', () => {
  assert.deepEqual(filled(boxes({ size: 2 }), [0, 0.9, 1.1]), [true, true, false]);
  assert.deepEqual(filled(boxes({ size: 2 }, { size: 1, inward: true }), [0, 0.7, 1.1]), [false, true, false]);
  assert.deepEqual(filled(boxes({ size: 2 }, { size: 1 }), [0, 0.7, 1.1]), [true, true, false]); // a part inside a part
  assert.deepEqual(filled(boxes({ size: 2 }), [0], true, new THREE.Plane(new THREE.Vector3(0, 0, 1), -3)), [false]);
});

test('meshes that are not closed are filled too', () => {
  // Without +x (triangles 0, 1); both ends open, of a flat one; and all inside out
  assert.deepEqual(filled(boxes({ size: 2, without: [0, 1] }), [-0.9, 0, 0.9, 1.1]), [true, true, true, false]);
  assert.deepEqual(filled(boxes({ size: 2, without: [0, 1, 2, 3] }).scale(1, 0.5, 1), [-0.9, 0, 0.9, 1.1]), [true, true, true, false]);
  assert.deepEqual(filled(boxes({ size: 2, without: [0, 1], inward: true }), [-0.9, 0, 0.9, 1.1]), [true, true, true, false]);
  // A gap in the outside leaves the cavity open
  assert.deepEqual(filled(boxes({ size: 2, without: [1] }, { size: 1, inward: true }), [0, 0.7, 1.1]), [false, true, false]);
  // Two open boxes beside each other stay two
  assert.deepEqual(filled(boxes({ size: 1, at: -2, without: [0, 1] }, { size: 1, at: 2, without: [2, 3] }), [-2, 0, 2]), [true, false, true]);
});

test('triangles that face any way', () => {
  const ball = new THREE.SphereGeometry(1, 40, 24).toNonIndexed();
  const { array } = ball.attributes.position;
  for (let t = 0; t < array.length / 9; t += 3) for (let k = 0; k < 3; k++) [array[t * 9 + k], array[t * 9 + 3 + k]] = [array[t * 9 + 3 + k], array[t * 9 + k]];
  assert.deepEqual(filled(ball, [-0.9, 0, 0.9, 1.1]), [true, true, true, false]);
});

test('a million triangles are cut quickly enough to drag', () => {
  const ball = new THREE.SphereGeometry(1, 1000, 500);
  contourOf(ball, level, true);
  const from = performance.now();
  contourOf(ball, level, true);
  const ms = performance.now() - from;
  assert.ok(ms < 100, `${ms} ms`);
});
