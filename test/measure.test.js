import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { edgeAt, surfaceAt, topologyOf } from '../src/viewer/features.js';
import { between } from '../src/viewer/measure.js';
import { WORLD } from '../src/viewer/picker.js';

const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} is not ${b}`);
const v = (...p) => new THREE.Vector3(...p);

test('faces and edges of a box', () => {
  const topo = topologyOf(new THREE.BoxGeometry(1, 2, 3, 2, 2, 2));
  const face = surfaceAt(topo, 0);
  assert.equal(face.type, 'face');
  assert.equal(face.tris.size, 8);
  const e = edgeAt(topo, face.edges[0]);
  assert.equal(e.type, 'edge');
  assert.ok([1, 2, 3].some((l) => Math.abs(e.a.distanceTo(e.b) - l) < 1e-6)); // both halves of it
});

test('the side and the rim of a cylinder, anywhere and turned', () => {
  const place = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.4, 1, -0.3)).setPosition(5, -2, 1);
  const topo = topologyOf(new THREE.CylinderGeometry(0.02, 0.02, 0.1, 40).applyMatrix4(place));
  const side = surfaceAt(topo, 0);
  assert.equal(side.type, 'cylinder');
  close(side.radius, 0.02, 1e-5);
  close(side.a.distanceTo(side.b), 0.1);
  const rim = edgeAt(topo, side.edges[0]);
  assert.equal(rim.type, 'circle');
  close(rim.radius, 0.02, 1e-5);
  close(Math.min(...[1, -1].map((s) => v(0, s * 0.05, 0).applyMatrix4(place).distanceTo(rim.center))), 0, 1e-5);
  const cap = [...topo.normals.keys()].map((t) => surfaceAt(topo, t)).find((s) => s.type === 'face');
  assert.equal(cap.tris.size, 40);
});

test('a ball has no faces', () => {
  const topo = topologyOf(new THREE.SphereGeometry(1, 40, 24));
  assert.equal(surfaceAt(topo, 500).type, 'curved');
});

test('distances', () => {
  const point = (...p) => ({ type: 'point', at: v(...p) });
  const face = (at, normal) => ({ type: 'face', at, normal });
  const line = (type, a, b) => ({ type, at: a, a, b });
  const d = (r) => r.to.clone().sub(r.from).toArray().map((x) => +x.toFixed(9) + 0);
  assert.deepEqual(d(between(point(0, 0, 0), point(1, 2, 3))), [1, 2, 3]);
  assert.deepEqual(d(between(face(v(0, 0, 0), v(0, 0, 1)), face(v(5, 5, 2), v(0, 0, -1)))), [0, 0, 2]);
  assert.deepEqual(d(between(point(4, 1, 3), face(v(0, 0, 0), v(0, 0, 1)))), [0, 0, -3]);
  const slanted = between(face(v(0, 0, 0), v(0, 0, 1)), face(v(1, 0, 0), v(1, 0, 0)));
  close(slanted.angle, Math.PI / 2);
  assert.ok(slanted.clicked);
  // Past its end an edge stops, an axis goes on.
  assert.deepEqual(d(between(line('edge', v(0, 0, 0), v(1, 0, 0)), point(3, 1, 0))), [2, 1, 0]);
  assert.deepEqual(d(between(line('cylinder', v(0, 0, 0), v(1, 0, 0)), point(3, 1, 0))), [0, 1, 0]);
  assert.deepEqual(d(between(line('cylinder', v(0, 0, 0), v(1, 0, 0)), line('cylinder', v(0, 5, 2), v(0, 6, 2)))), [0, 0, 2]);
  assert.deepEqual(d(between(line('edge', v(0, 0, 0), v(1, 0, 0)), line('edge', v(0, 0, 4), v(1, 0, 4)))), [0, 0, 4]);
});

test('angles to the world', () => {
  const tilted = { type: 'face', at: v(1, 2, 3), normal: v(0, Math.sin(0.5), Math.cos(0.5)) };
  const r = between(tilted, WORLD.xy);
  close(r.angle, 0.5);
  assert.ok(r.angleOnly);
  close(between(tilted, WORLD.z).angle, Math.PI / 2 - 0.5);
  const flat = between({ ...tilted, normal: v(0, 0, 1) }, WORLD.xy);
  close(flat.from.distanceTo(flat.to), 3); // parallel: its height
});
