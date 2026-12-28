import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { OutsideCheck, above } from '../src/viewer/outside.js';
import { goneWires } from '../src/viewer/gone-wires.js';

const boxOf = (size) => ({ type: 'box', size });
/** links: name -> [visual shapes, collision shapes], each { geo, at, mesh: the geometry of a mesh file } */
function viewOf(links) {
  const root = new THREE.Group();
  const group = (list) => {
    const all = new THREE.Group();
    for (const { geo, at = [0, 0, 0], mesh } of list) {
      const shape = new THREE.Group().add(new THREE.Mesh(mesh ?? new THREE.BoxGeometry(...geo.size), new THREE.MeshBasicMaterial()));
      shape.position.set(...at);
      all.add(shape);
    }
    return all;
  };
  const data = (list) => list.map(({ geo }) => ({ geometry: geo ?? { type: 'mesh' } }));
  return {
    root,
    links: new Map(Object.entries(links).map(([name, [v, c]]) => {
      const link = { visual: group(v), collision: group(c), data: { visuals: data(v), collisions: data(c) } };
      root.add(new THREE.Group().add(link.visual, link.collision));
      return [name, link];
    })),
  };
}
const near = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a}, not ${b}`);

test('the part of a triangle above a value', () => {
  assert.deepEqual([above(0, 0, 0, 1), above(2, 3, 4, 1)], [[0, 0], [1, 3]]);
  near(above(0, 0, 2, 1)[0], 0.25, 1e-9);
  near(above(0, 2, 2, 1)[0], 0.75, 1e-9);
  near(above(0, 2, 2, 1)[1], 4 / 3 - (0.25 * 2) / 3, 1e-9);
});

test('how much of a link is outside its collision shapes', async () => {
  const cube = { geo: boxOf([1, 1, 1]) };
  const ring = new THREE.TorusGeometry(1, 0.3);
  const view = viewOf({
    inside: [[cube], [{ geo: boxOf([1.1, 1.1, 1.1]) }]],
    half: [[cube], [{ geo: boxOf([1, 1, 0.5]), at: [0, 0, -0.25] }]], // the upper half: 1 + 4 / 2 of its 6
    two: [[cube], [{ geo: boxOf([1, 1, 0.5]), at: [0, 0, -0.25] }, { mesh: new THREE.BoxGeometry(1, 1, 0.52), at: [0, 0, 0.25] }]],
    ball: [[cube], [{ geo: { type: 'sphere', radius: 0.5 } }].map((s) => ({ ...s, mesh: new THREE.SphereGeometry(0.5) }))],
    same: [[{ mesh: ring }], [{ mesh: ring }]],
    bare: [[{ geo: boxOf([1, 1, 1]) }], []],
    ghost: [[], [{ geo: boxOf([1, 1, 1]) }]],
    frame: [[], []],
  });
  view.links.get('half').visual.visible = false; // that doesn't matter
  view.root.position.set(5, 0, 0);
  view.root.rotation.set(1, 2, 3);
  let progress = 0;
  const check = await OutsideCheck.find(view, { tolerance: 0.001, onProgress: (v) => { assert.ok(v >= progress && v <= 1); progress = v; } });
  const { inside, half, two, ball, same, bare, ghost, frame } = Object.fromEntries(check.links.map((l) => [l.link, l]));
  assert.deepEqual([inside.share, inside.most, same.share, two.share, frame], [0, 0, 0, 0, undefined]);
  assert.deepEqual([bare, ghost], [{ link: 'bare', missing: 'collision' }, { link: 'ghost', missing: 'visual' }]);
  near(half.share, 0.5, 0.01);
  near(half.most, 0.5, 1e-6);
  near(half.mean, (1 * 0.5 + 2 * 0.25) / 3, 0.01);
  near(ball.most, Math.sqrt(3) / 2 - 0.5, 1e-6);
  near(check.most, 0.5, 1e-6);
  check.tolerance = 0.25;
  near(check.links.find((l) => l.link === 'half').share, (1 + 1) / 6, 0.01);
  // In the world, also after a joint moved
  view.links.get('half').visual.parent.position.x = 7;
  check.group.updateMatrixWorld(true);
  const mesh = view.links.get('half').visual.children[0].children[0];
  assert.ok(check.group.children.some((o) => o.matrixWorld.equals(mesh.matrixWorld)));
  check.dispose();
  assert.equal(check.group.children.length, 0);
  assert.deepEqual((await OutsideCheck.find(view, { links: ['inside'] })).links.map((l) => l.link), ['inside']);
  await assert.rejects(OutsideCheck.find(view, { signal: AbortSignal.abort() }));
});

test('the wires a simpler version does not have', () => {
  const grid = (n) => new THREE.PlaneGeometry(1, 1, n, n);
  const [before, after] = [viewOf({ a: [[{ mesh: grid(4) }], []] }), viewOf({ a: [[{ mesh: grid(2) }], []] })];
  before.root.position.set(3, 1, 0); // where the robots are doesn't matter
  assert.equal(goneWires(before, viewOf({ a: [[{ mesh: grid(4) }], []] })).count, 0);
  assert.equal(before.root.children.length, 2);
  const gone = goneWires(before, after);
  assert.equal(gone.count, 4 * 5 * 2 + 16); // the longer ones of the simpler one weren't there before
  assert.equal(gone.group.parent, before.root);
  gone.dispose();
  assert.equal(before.root.children.length, 2);

  // Without one triangle, and after the rounding of a file
  const less = new THREE.TorusGeometry(1, 0.3, 30, 60);
  const full = less.clone();
  less.setIndex([...less.index.array].slice(3));
  less.attributes.position.array.forEach((v, i, all) => { all[i] = Number(v.toPrecision(7)); });
  assert.equal(goneWires(viewOf({ a: [[{ mesh: full }], []] }), viewOf({ a: [[{ mesh: less }], []] })).count, 0); // its neighbors still have its wires
  less.setIndex([...less.index.array].slice(3));
  assert.equal(goneWires(viewOf({ a: [[{ mesh: full }], []] }), viewOf({ a: [[{ mesh: less }], []] })).count, 1); // the one between those two
});

test('a million triangles', () => {
  const [before, after] = [viewOf({ a: [[{ mesh: new THREE.SphereGeometry(1, 1000, 500) }], []] }), viewOf({ a: [[{ mesh: new THREE.SphereGeometry(1, 500, 400) }], []] })];
  const from = performance.now();
  const { count } = goneWires(before, after);
  const ms = performance.now() - from;
  assert.ok(count > 1e6 && ms < 6000, `${count} in ${ms} ms`);
  console.log(`# ${count} gone wires in ${Math.round(ms)} ms`);
});
