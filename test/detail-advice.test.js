import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DETAILS, DetailAdvice } from '../src/viewer/detail-advice.js';

/** A computer that draws this many triangles in a ms, never quicker than its screen. auto: use the advice. */
function run({ speed, full, frames = 2000, auto = true, manual = 600, noise = 0.15, advice = null, said = [] }) {
  let detail = manual;
  let random = 1;
  advice ??= new DetailAdvice((d) => { said.push(d); if (auto) detail = d; });
  let slow = 0;
  for (let i = 0; i < frames; i++) {
    random = (random * 16807) % 2147483647;
    const coarse = slow >= 3 && detail < Infinity; // as in Viewer
    const triangles = coarse ? Math.min(full, 1.4 * detail * detail) : full;
    const gap = Math.max(16.7, (4 + triangles / speed) * (1 + noise * (random / 2147483647 - 0.5) * 2));
    if (slow < 3) slow = gap > 40 ? slow + 1 : 0;
    advice.add(gap, coarse ? detail : Infinity, triangles);
  }
  return { advice, said, detail };
}

test('all the detail on a quick computer', () => {
  assert.deepEqual(run({ speed: 1e6, full: 2e6 }).said, []);
});

test('the advice settles, on one that runs well', () => {
  for (const speed of [300, 1000, 3000, 10_000, 30_000, 100_000]) {
    const { said, detail } = run({ speed, full: 4e6 });
    const ms = (d) => 4 + Math.min(4e6, 1.4 * d * d) / speed;
    assert.ok(DETAILS.includes(detail) && (ms(detail) < 40 || detail === 75), `${speed}: ${detail} takes ${ms(detail)} ms`);
    assert.ok(ms(DETAILS[DETAILS.indexOf(detail) + 1]) > 28, `${speed}: ${detail} could be more`);
    assert.ok(said.length <= 6, `${speed}: ${said}`);
    assert.equal(run({ speed, full: 4e6, frames: 20_000 }).detail, detail); // and it stays
  }
});

test('it advises while something else is set by hand', () => {
  assert.ok(run({ speed: 1000, full: 4e6, auto: false, manual: Infinity }).said.at(-1) <= 300);
  assert.ok(run({ speed: 1000, full: 4e6, auto: false, manual: 2400 }).said.at(-1) <= 300);
  assert.equal(run({ speed: 30_000, full: 4e6, auto: false, manual: 75 }).advice.detail >= 150, true);
});
