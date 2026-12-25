import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matches, parseConfig, parseImage } from '../src/config.js';

test('short form and defaults', () => {
  const c = parseConfig('model: arm.urdf\nparts:\n  hand:\n  arm: {match: upper*, color: blue, hover: {label: Hi}}\n');
  assert.deepEqual(c.models.get('model'), { src: 'arm.urdf', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 });
  assert.equal(c.grid, true);
  assert.equal(c.fadeEdges, false);
  assert.equal(c.perspective, true);
  assert.equal(parseConfig('perspective: false').perspective, false);
  assert.equal(parseConfig('fadeEdges: true').fadeEdges, true);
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
  bad('perspective: off', /perspective must be true or false/);
  bad('parts: {a: {hover: {fade: no}}}', /parts\.a\.hover\.fade must be true or false/);
  bad('objects: {a: {type: point, onTop: yes}}', /objects\.a\.onTop must be true or false/);
  bad('mouse: solidwork', /mouse: unknown "solidwork"/);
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

test('pictures', () => {
  const c = parseImage('image: a.webp\nparts:\n  led: {circle: [5, 6, 2], color: red, hover: {view: {fit: led}}}\n  hat:\n');
  assert.deepEqual(c.parts.get('led').circle, [5, 6, 2]);
  assert.equal(c.parts.get('led').color, '#c73737');
  assert.deepEqual(c.parts.get('led').click, { highlight: true, view: { fit: 'led' } });
  assert.deepEqual(c.parts.get('hat').match, ['hat']);
  const bad = (yaml, message) => assert.throws(() => parseImage(yaml), message);
  bad('parts: {a: }', /image: board\.svg/);
  bad('image: a.svg\nparts: {a: {box: [0, 0, 0, 5]}}', /parts\.a\.box.*more than 0/);
  bad('image: a.svg\nparts: {a: {box: [0, 0, 5, 5], circle: [1, 1, 1]}}', /use one of/);
  bad('image: a.svg\nparts: {a: {outline: [[0, 0], [1, 1]]}}', /three or more/);
  bad('image: a.svg\nparts: {a: {hover: {joints: {}}}}', /unknown setting "joints"/);
  bad('image: a.svg\nview: front', /view must be a set/);
});
