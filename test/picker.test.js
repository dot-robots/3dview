import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { COLORS, Picker } from '../src/viewer/picker.js';

const at = new THREE.Vector3(0, 0, 1);
const triangles = [new THREE.Vector3(), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)];
const picker = () => new Picker({ scene: new THREE.Scene(), metersPerPixel: (p) => p.length() / 100 }, 'test');
const dots = (mark) => mark.children.filter((o) => o.userData.dot);

test('no dot on the face the mouse is on, one where it was clicked', () => {
  const p = picker();
  const face = { type: 'face', link: 'a', at, triangles };
  p.hovered = face;
  assert.equal(dots(p.markOf(face, COLORS.hover)).length, 0);
  assert.equal(dots(p.markOf({ ...face }, COLORS.mark)).length, 2); // with its light edge
  const corner = { type: 'corner', link: 'a', at };
  p.hovered = corner;
  assert.equal(dots(p.markOf(corner, COLORS.hover)).length, 2);
});

test('a dot is 3 px, measured where it is', () => {
  const p = picker();
  const mark = p.markOf({ type: 'point', link: 'a', at }, COLORS.mark);
  mark.matrix.makeTranslation(0, 0, 4); // the part is elsewhere: the dot is 5 m away
  p.marks.add(mark);
  p.sizeDots();
  assert.deepEqual(dots(mark).map((o) => +(o.scale.x / 0.05).toFixed(6)), [4, 3]);
});
