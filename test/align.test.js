import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { Align, relations, solve } from '../src/viewer/align.js';
import { WORLD } from '../src/viewer/world.js';

const v = (...p) => new THREE.Vector3(...p);
const joint = (parent, child, type, axis, xyz = [0, 0, 1]) => ({ parent, child, type, axis, origin: { xyz, rpy: [0, 0, 0] } });
// An arm in the xz plane: shoulder and elbow turn about y, then a slide along the forearm.
const joints = new Map([
  ['shoulder', joint('base', 'upper', 'revolute', [0, 1, 0])],
  ['elbow', joint('upper', 'fore', 'revolute', [0, 1, 0])],
  ['slide', joint('fore', 'hand', 'prismatic', [0, 0, 1])],
  ['tip', joint('hand', 'nail', 'fixed', [0, 0, 1], [0, 0, 0.1])],
]);
const model = { joints, parentJoint: new Map([...joints].map(([n, j]) => [j.child, n])) };
const values = (shoulder, elbow, slide = 0) => new Map(Object.entries({ shoulder, elbow, slide }));
const world = (id) => ({ type: 'world', world: id });
const face = (link, normal, at = v()) => ({ type: 'face', link, at, normal });
const point = (link, at) => ({ type: 'corner', link, at });
const run = (list, from, options) => solve(model, list.map(([a, b, relation, sign = 1]) => ({ a, b, relation, sign })), from, { size: 3, ...options });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} is not ${b}`);

test('a face parallel to a world plane, by the nearest way', () => {
  const r = run([[face('upper', v(0, 0, 1)), world('xy'), 'parallel']], values(0.4, 0.7));
  close(r.get('shoulder'), 0);
  assert.ok(!r.has('elbow')); // it doesn't move that part
});

test('two together, square, and exactly the wrong way round', () => {
  const r = run([[face('upper', v(0, 0, 1)), world('xy'), 'parallel'], [face('fore', v(0, 0, 1)), face('upper', v(0, 0, 1)), 'perpendicular']], values(0.3, 0.2));
  close(r.get('shoulder'), 0);
  close(Math.abs(r.get('elbow')), Math.PI / 2);
  close(Math.abs(run([[face('upper', v(0, 0, 1)), world('xy'), 'parallel', -1]], values(0, 0)).get('shoulder')), Math.PI);
  close(Math.abs(run([[face('fore', v(0, 0, 1)), face('upper', v(0, 0, 1)), 'perpendicular']], values(0, 0)).get('elbow')), Math.PI / 2);
});

test('a point on a world plane, with a slide', () => {
  const r = run([[face('fore', v(1, 0, 0)), world('xy'), 'parallel'], [point('hand', v(0, 0, 0)), world('yz'), 'touch']], values(1, 0.4), { limits: (n) => (n === 'slide' ? { lower: -1, upper: 1 } : null) });
  const [s, e, d] = ['shoulder', 'elbow', 'slide'].map((n) => r.get(n));
  close(Math.sin(s) + Math.sin(s + e) * (1 + d), 0);
  close(Math.cos(s + e), 0);
});

test('no way, limits, and nothing to move', () => {
  assert.equal(run([[face('upper', v(0, 1, 0)), world('xy'), 'parallel']], values(0, 0)), null);
  assert.equal(run([[face('upper', v(1, 0, 0)), world('xy'), 'parallel']], values(0, 0), { limits: () => ({ lower: -1, upper: 1 }) }), null);
  assert.equal(run([[face('base', v(1, 0, 0)), world('xy'), 'parallel']], values(0, 0)), undefined);
  assert.equal(run([[face('hand', v(1, 0, 0)), face('nail', v(0, 0, 1)), 'parallel']], values(0, 0)), undefined);
});

test('what can be lined up how', () => {
  const p = { type: 'corner', at: v() };
  const hole = { type: 'circle', at: v(), normal: v(0, 0, 1) };
  assert.deepEqual(relations(p, WORLD.xy), { touch: 'On the plane' });
  assert.equal(relations(hole, WORLD.z).touch, 'In line');
  assert.equal(relations(hole, WORLD.xy).touch, 'On the plane');
  assert.equal(relations(WORLD.x, WORLD.xy).parallel, 'Parallel');
});

test('one of the two picks can be replaced, or unpicked', () => {
  const align = new Align({ scene: { add() {} } });
  const [a, b, c] = ['a', 'b', 'c'].map((key) => ({ ...point('hand', v()), key }));
  const keys = () => align.picks.map((f) => f.key).join('');
  align.find = () => align.next;
  const click = (f) => align.click((align.next = f));
  click(a);
  click(b);
  align.replace(0);
  assert.ok(align.offersWorld);
  click(c);
  assert.equal(keys(), 'cb');
  click(a); // nothing to replace any more: a new start
  click(b);
  click(a); // again
  assert.equal(keys(), 'b');
  align.replace(0);
  assert.ok(!align.offersWorld); // the world is only to line a part up with
  align.replace(0);
  assert.equal(align.replacing, null);
  align.pickWorld('xy');
  align.unpick(0);
  assert.ok(!align.offersWorld);
});
