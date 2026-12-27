import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { ringAxes, snapAngle, snapLength } from '../src/viewer/origin-handle.js';

const deg = Math.PI / 180;
const turned = ([r, p, y]) => new THREE.Quaternion().setFromEuler(new THREE.Euler(r, p, y, 'ZYX'));

test('each ring changes one of roll, pitch and yaw', () => {
  for (const rpy of [[0, 0, 0], [0.3, -0.7, 2], [1, Math.PI / 2, 0.4], [-2, -Math.PI / 2, 1], [0.5, 2.5, -3]]) {
    ringAxes(rpy).forEach((axis, i) => {
      const by = 0.6;
      const dragged = new THREE.Quaternion().setFromAxisAngle(axis, by).multiply(turned(rpy));
      const number = turned(rpy.map((v, k) => (k === i ? v + by : v)));
      assert.ok(dragged.angleTo(number) < 1e-6, `${['roll', 'pitch', 'yaw'][i]} at ${rpy}`);
    });
  }
});

test('the number itself snaps', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} is not ${b}`);
  near(snapAngle(7 * deg, 90 * deg), 0);
  near(snapAngle(50 * deg, 90 * deg), 90 * deg);
  near(snapAngle(7 * deg, 0), 7 * deg);
  assert.equal(snapLength(0.0123, 0.01), 0.01);
  assert.equal(snapLength(0.0163, 0.01), 0.02);
  assert.equal(snapLength(7.0001, 0.07), 7);
  assert.equal(snapLength(0.0123, 0), 0.0123);
  assert.ok(Object.is(snapLength(-0.001, 0.01), 0) && Object.is(snapAngle(-0.01, 1), 0));
});

test('turning goes on past 180°, and stays between -180° and 180°', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a / deg} is not ${b / deg}`);
  near(snapAngle(190 * deg, 0), -170 * deg);
  near(snapAngle(280 * deg, 90 * deg), -90 * deg);
  near(snapAngle(800 * deg, 0), 80 * deg);
  near(snapAngle(178 * deg, 50 * deg), 150 * deg); // 200° would be -160°, which isn't a step
  for (let a = -20; a < 20; a += 0.01) for (const step of [0, 15 * deg, 50 * deg, 90 * deg]) assert.ok(Math.abs(snapAngle(a, step)) <= Math.PI + 1e-9);
});
