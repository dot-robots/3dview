import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CollisionCheck } from '../src/viewer/collisions.js';

/** An arm 1 long that turns about z from the origin, among fixed posts at these angles (degrees). */
function check(posts, at) {
  const root = new THREE.Group();
  const box = (x, size) => new THREE.Mesh(new THREE.BoxGeometry(...size).translate(x, 0, 0));
  const visuals = { base: new THREE.Group(), arm: new THREE.Group() };
  for (const angle of posts) {
    const post = box(0.9, [0.1, 0.1, 0.1]);
    post.rotation.z = THREE.MathUtils.degToRad(angle);
    visuals.base.add(post);
  }
  visuals.arm.add(box(0.5, [1, 0.05, 0.05]));
  root.add(visuals.base, visuals.arm);
  const joint = { type: 'revolute', parent: 'base', child: 'arm', limit: { lower: -Math.PI / 2, upper: Math.PI / 2 } };
  const values = new Map();
  const view = {
    root, values,
    model: { roots: ['base'], joints: new Map([['turn', joint]]), childJoints: new Map([['base', ['turn']]]) },
    joints: new Map([['turn', { data: joint }]]),
    links: new Map(Object.entries(visuals).map(([name, visual]) => [name, { visual }])),
    setValue(name, v) { values.set(name, v); visuals.arm.rotation.z = v; },
  };
  view.setValue('turn', THREE.MathUtils.degToRad(at));
  const c = new CollisionCheck({ scene: new THREE.Scene() });
  c.view = view;
  c.collect(view);
  const { lower, upper } = c.limitsFor({ a: 'base', b: 'arm' }, 'turn');
  assert.equal(values.get('turn'), THREE.MathUtils.degToRad(at)); // put back
  return [lower, upper].map((v) => v && Math.round(THREE.MathUtils.radToDeg(v)));
}

test('a limit that keeps two parts apart', () => {
  const [lower, upper] = check([70], 70);
  assert.ok(upper > 60 && upper < 70, `upper ${upper}`);
  assert.ok(lower > 70 && lower < 80, `lower ${lower}`);
});

test('no limit when they collide again further on', () => {
  const [lower, upper] = check([70, -70], 70);
  assert.equal(upper, null);
  assert.ok(lower > 70 && lower < 80, `lower ${lower}`);
});
