import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matches, parseConfig } from '../src/config.js';

test('short form and defaults', () => {
  const c = parseConfig('model: arm.urdf\nparts:\n  hand:\n  arm: {match: upper*, color: blue, hover: {label: Hi}}\n');
  assert.deepEqual(c.models.get('model'), { src: 'arm.urdf', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 });
  assert.equal(c.grid, true);
  assert.deepEqual(c.parts.get('hand').match, ['hand']);
  assert.equal(c.parts.get('arm').color, '#2f6fd0');
  assert.deepEqual(c.parts.get('arm').hover, { highlight: true, label: 'Hi' });
  assert.deepEqual(c.parts.get('arm').click, c.parts.get('arm').hover);
});

test('objects', () => {
  const { objects } = parseConfig('objects:\n  a: {type: line, from: [0,0,0], to: [1,0,0]}\n  p: {type: plane, size: 2}\n  q: {type: plane, size: [1, 2]}\n');
  assert.deepEqual(objects.get('a').points, [[0, 0, 0], [1, 0, 0]]);
  assert.deepEqual(objects.get('p').size, [2, 2]);
  assert.deepEqual(objects.get('q').size, [1, 2]);
});

test('mistakes are named', () => {
  const bad = (yaml, message) => assert.throws(() => parseConfig(yaml), message);
  bad('gird: true', /unknown setting "gird"/);
  bad('view: frnt', /unknown view "frnt"/);
  bad('view: {zoom: 0}', /zoom/);
  bad('parts: {a: {hover: {colour: red}}}', /parts\.a\.hover: unknown setting "colour"/);
  bad('objects: {a: {type: cube}}', /type must be/);
  bad('objects: {a: {type: line, from: [0,0,0]}}', /point 2/);
  bad('objects: {a: {type: point, at: [0, 0]}}', /3 numbers/);
  bad('parts: {a: }\nobjects: {a: {type: point}}', /both parts and objects/);
  bad('models: {a: {position: [0,0,0]}}', /needs a file/);
  bad('joints: {elbow: 45deg}', /joints\.elbow must be a number/);
});

test('matching names', () => {
  assert.ok(matches('finger_*', 'finger_left'));
  assert.ok(matches('Front Wheel.001', 'Front_Wheel001') === false);
  assert.ok(matches('Front Wheel', 'front_wheel'));
  assert.ok(!matches('wheel', 'wheel_left'));
  assert.ok(matches('M3 (steel)*', 'M3 (steel) x8'));
});
