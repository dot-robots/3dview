import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distinctColors } from '../src/viewer/colors.js';

test('every part gets a colour of its own', () => {
  const names = Array.from({ length: 60 }, (_, i) => `link_${i}`);
  const colors = distinctColors(names);
  assert.deepEqual([...colors.keys()], names);
  assert.equal(new Set(colors.values()).size, names.length);
  for (const c of colors.values()) assert.match(c, /^#[0-9a-f]{6}$/);
});
