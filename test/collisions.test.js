import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CollisionCheck } from '../src/viewer/collisions.js';

/** An arm 1 long that turns about z from the origin, among fixed posts at these angles (degrees). */
function setup(posts, at, options) {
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
    model: { roots: ['base'], joints: new Map([['turn', joint]]), childJoints: new Map([['base', ['turn']]]), parentJoint: new Map([['arm', 'turn']]) },
    resolveMimic: (master) => ({ master }),
    setClashing() {},
    joints: new Map([['turn', { data: joint }]]),
    links: new Map(Object.entries(visuals).map(([name, visual]) => [name, { visual }])),
    setValue(name, v) { values.set(name, v); visuals.arm.rotation.z = v; },
  };
  view.setValue('turn', THREE.MathUtils.degToRad(at));
  return new CollisionCheck({ scene: new THREE.Scene(), robot: view }, options);
}

function check(posts, at) {
  const c = setup(posts, at);
  const { values } = (c.view = c.viewer.robot);
  c.collect(c.view);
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

test('where along its range a joint makes parts collide', () => {
  let changes = 0;
  const c = setup([70, -40], 10, { rangeOf: () => [-Math.PI / 2, Math.PI / 2], onRanges: () => changes++ });
  c.set({ enabled: true, joined: true });
  const { robot } = c.viewer;
  const run = (from) => { for (let t = from; t < from + 20_000; t += 100) c.update(t); };
  run(0);
  assert.equal(robot.values.get('turn'), THREE.MathUtils.degToRad(10)); // put back
  const found = c.ranges.get('turn');
  assert.deepEqual(found.map(({ a, b, from, to }) => [a, b, ...[from, to].map((v) => Math.round(THREE.MathUtils.radToDeg(v)))]), [['base', 'arm', -45, -35], ['base', 'arm', 65, 75]]);
  // Moving the joint itself keeps them; other shapes don't.
  robot.setValue('turn', 0);
  run(30_000);
  assert.equal(c.ranges.get('turn'), found);
  assert.equal(changes, 1);
  c.set({ joined: false }); // the two have one joint between them
  run(60_000);
  assert.deepEqual(c.ranges.get('turn'), []);
});

test('a pair to ignore is left out in every pose, others are still found', () => {
  const c = setup([70], 70, { rangeOf: () => [-Math.PI / 2, Math.PI / 2] });
  const { robot } = c.viewer;
  // A wall fixed to the base, in the same place as the post.
  const wall = robot.links.get('base').visual.clone();
  robot.root.add(wall);
  robot.links.set('wall', { visual: wall });
  robot.model.joints.set('hold', { type: 'fixed', parent: 'base', child: 'wall' });
  robot.model.childJoints.get('base').push('hold');
  robot.model.parentJoint.set('wall', 'hold');
  let t = 0;
  const found = (options) => {
    c.set({ enabled: true, joined: true, ...options });
    for (const end = t + 20_000; t < end; t += 100) c.update(t);
    return [c.pairs, c.ranges.get('turn')].map((list) => list.map(({ a, b }) => [a, b].sort().join()).sort());
  };
  const all = [['arm,base', 'arm,wall', 'base,wall'], ['arm,base', 'arm,wall']];
  assert.deepEqual(found(), all);
  // The names in one order only, whichever order they're asked in.
  for (const [x, y] of [['arm', 'base'], ['base', 'arm']]) {
    assert.deepEqual(found({ ignores: (a, b) => a === x && b === y }), [['arm,wall', 'base,wall'], ['arm,wall']]);
  }
  robot.setValue('turn', THREE.MathUtils.degToRad(68));
  assert.deepEqual(found(), [['arm,wall', 'base,wall'], ['arm,wall']]);
  assert.deepEqual(found({ ignores: () => false }), all);
});
