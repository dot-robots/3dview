// Builds 3dview and opens it in a real browser, which checks it from inside the page and reports back. Skipped without one.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'vite';

const browser = ['chromium', 'google-chrome'].find((name) => spawnSync(name, ['--version']).status === 0);

const box = '<visual><geometry><box size="0.2 0.2 1"/></geometry></visual>';
const joint = (name, parent, child, type = 'revolute') => `<joint name="${name}" type="${type}"><parent link="${parent}"/><child link="${child}"/><origin xyz="0 0 1"/><axis xyz="0 1 0"/><limit lower="-2" upper="2" effort="1" velocity="1"/></joint>`;
const FILES = {
  'arm.urdf': `<robot name="arm"><link name="base">${box}</link><link name="upper">${box}</link><link name="fore">${box}</link>${joint('shoulder', 'base', 'upper')}${joint('elbow', 'upper', 'fore')}</robot>`,
  'loop.urdf': `<robot name="loop"><link name="base">${box}</link><link name="b"/><link name="c"/>${joint('j1', 'b', 'c', 'fixed')}${joint('j2', 'c', 'b', 'fixed')}</robot>`,
  'late.urdf': '<robot name="late"><link name="base"><visual><geometry><mesh filename="late.stl"/></geometry></visual></link></robot>',
  'look.yaml': 'model: arm.urdf\nshow: [limits]\nparts:\n  fore: {opacity: 0.3, hover: {joints: {elbwo: 1}, view: {fit: foree}}}\n',
  'lines.yaml': 'model: arm.urdf\nshow: [connections]\nview: {from: [3, 0, 1.5], to: [0, 0, 1.5]}\n',
  'two.yaml': 'models: {left: arm.urdf, right: {src: arm.urdf, position: [0, 2, 0]}}\njoints: {elbow: 45}\n',
  'bad.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="top.ran = 1"><script>top.ran = 2</script>
    <image href="nope.png" width="1" height="1" onerror="top.ran = 3"/><a href="java&#10;script:top.ran=4"><rect id="chip" width="9" height="9"/></a>
    <foreignObject width="9" height="9"><iframe xmlns="http://www.w3.org/1999/xhtml" srcdoc="&lt;script&gt;top.ran = 5&lt;/script&gt;"/></foreignObject></svg>`,
};
FILES['parser.js'] = fs.readFileSync(new URL('../src/urdf/parser.js', import.meta.url), 'utf8');
const STL = 'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a\n';

// Runs in the page
async function inPage() {
  const wrong = [];
  const until = async (what, check) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    wrong.push(what);
  };
  const open = async (html, ready = 'scene') => {
    document.body.innerHTML = html;
    const el = document.body.querySelector('dot-3dview, dot-image');
    await until(`${html} loads`, () => el[ready]);
    return el;
  };

  let el = await open('<dot-image src="bad.svg"></dot-image>');
  await new Promise((resolve) => setTimeout(resolve, 300));
  el.scene.root.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  if (window.ran) wrong.push(`the SVG ran code (${window.ran})`);
  if (!el.scene.root.querySelector('#chip')) wrong.push('the SVG lost its drawing');

  el = await open('<dot-3dview src="look.yaml"></dot-3dview>');
  for (const name of ['elbwo', 'foree']) if (!el.problems.textContent.includes(name)) wrong.push(`the mistake ${name} is not shown`);
  const [mesh] = el.scene.parts.get('fore').meshes;
  const [robot] = el.scene.views;
  el.viewer.setHovered({ kind: 'link', name: 'upper', robot, object: robot.links.get('upper').visual.children[0].children[0] });
  if (robot.activeJoint !== 'shoulder') wrong.push('pointing at a part does not find its joint');
  if (mesh.material.opacity !== 0.3) wrong.push(`pointing at another part changed the opacity to ${mesh.material.opacity}`);
  const inks = () => {
    const found = new Set();
    robot.joints.get('elbow').limit.group.traverse((o) => o.material?.visible && found.add(o.material.color.getHexString()));
    return found;
  };
  if (!inks().has('000000')) wrong.push('markers are not black on a light page');
  document.body.style.color = '#eee';
  await until('markers are light on a dark page', () => inks().has('eeeeee') && !inks().has('000000'));
  document.body.style.color = '';

  // The lines between frames: base to shoulder (z 0 to 1), shoulder to elbow (z 1 to 2)
  el = await open('<dot-3dview src="lines.yaml" style="display:block;width:600px;height:400px"></dot-3dview>');
  {
    const { viewer } = el;
    const arm = el.scene.views[0];
    viewer.render(performance.now(), true);
    const at = (z, dx = 0) => {
      arm.root.updateWorldMatrix(true, true);
      const p = viewer.camera.position.clone().set(0, 0, z).project(viewer.camera);
      const r = viewer.renderer.domElement.getBoundingClientRect();
      return [r.left + ((p.x + 1) / 2) * r.width + dx, r.top + ((1 - p.y) / 2) * r.height];
    };
    const clicked = (z, dx) => {
      let got = null;
      viewer.onClick = (pick) => { got = pick; };
      const [x, y] = at(z, dx);
      viewer.down = { x, y, button: 0 };
      viewer.handleUp({ clientX: x, clientY: y });
      return got && `${got.kind} ${got.name}${got.line ? ' line' : ''}`;
    };
    const expect = (what, got, right) => got !== right && wrong.push(`${what}: ${got}, not ${right}`);
    // The boxes are around their frames: at z 1.7 the line from the shoulder (upper) runs inside the box of fore.
    expect('a line on a slide', clicked(1.7), 'link fore');
    viewer.pickLines = true;
    expect('a line in a mesh', clicked(1.7), 'link upper line');
    expect('the line below it', clicked(0.7), 'link base line');
    expect('5 px beside a line', clicked(1.7, 5), 'link upper line');
    expect('beside a line', clicked(1.7, 12), 'link fore');
    expect('beside the robot', clicked(1.7, 150), null);
    if (viewer.pick(...at(1.7)).line) wrong.push('a plain pick finds a line');
    arm.setDisplay({ ...arm.display, connections: false });
    expect('a hidden line', clicked(1.7), 'link fore');
    arm.setDisplay({ ...arm.display, connections: true, joints: true, links: false });
    expect('a joint on a line', clicked(1), 'joint shoulder');
  }

  el = await open('<dot-3dview src="two.yaml"></dot-3dview>');
  const elbows = el.scene.views.map((v) => v.values.get('elbow').toFixed(3));
  if (elbows.join() !== '0.785,0.785') wrong.push(`two robots are at ${elbows}`);
  el.scene.setJoints({ elbow: 10 });
  el.scene.dragJoint(el.scene.views[1], 'elbow', 1);
  el.scene.stepJoints(1);
  if (el.scene.views.map((v) => v.values.get('elbow').toFixed(3)).join() !== '0.175,1.000') wrong.push('dragging one robot stops the other');

  el = await open('<dot-3dview src="loop.urdf"></dot-3dview>');
  if (el.scene?.views.length !== 1) wrong.push(`a loop: ${el.problems.textContent}`);

  el = await open('<dot-3dview src="late.urdf"></dot-3dview>');
  if (!el.problems.textContent.includes('late.stl')) wrong.push('a missing model is not mentioned');
  await fetch('/late');
  el.unmount();
  await until('a model that failed is tried again', () => el.scene && !el.problems.textContent);

  el = await open('<dot-3dview src="arm.urdf"></dot-3dview>');
  const old = [];
  for (let i = 0; i < 5; i++) {
    old.push(new WeakRef(el.viewer));
    el.unmount();
    el.mount();
    await el.ready;
  }
  await until('old views are forgotten', () => {
    gc();
    return old.filter((r) => r.deref()).length <= 1;
  });

  // Looks of single shapes
  const { parseURDF } = await import('/parser.js');
  {
    const { RobotView, MeshLibrary, DEFAULT_DISPLAY, Viewer } = await import('/dist-engine/engine.js');
    document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
    const viewer = new Viewer(document.body.firstChild);
    const shape = (kind, x, inside = '<box size="0.4 0.4 0.4"/>') => `<${kind}><origin xyz="0 ${x} 0"/><geometry>${inside}</geometry></${kind}>`;
    const { model } = parseURDF(`<robot name="r"><link name="a">${shape('visual', -1)}${shape('visual', 0)}${shape('collision', 1)}${shape('collision', 2)}${shape('collision', 3, '<mesh filename="late.stl"/>')}</link></robot>`);
    const lib = new MeshLibrary();
    let load;
    const entry = { state: 'loading', promise: new Promise((resolve) => { load = resolve; }) };
    lib.get = () => entry;
    const view = new RobotView(model, lib, { display: { ...DEFAULT_DISPLAY } });
    viewer.setRobots([view]);
    viewer.scene.add(view.root);
    const { visual, collision } = view.links.get('a');
    const look = (group, i) => {
      let mesh = null;
      group.children[i].traverse((o) => { mesh = o.isMesh ? o : mesh; });
      let shown = true;
      for (let o = mesh; o; o = o.parent) shown &&= o.visible;
      return shown ? `${+mesh.material.opacity.toFixed(3)}${mesh.material.transparent ? '' : ' solid'}${mesh.castShadow ? ' shadow' : ''}` : 'hidden';
    };
    const expect = (what, right) => {
      const got = [look(visual, 0), look(visual, 1), look(collision, 0), look(collision, 1)].join(', ');
      if (got !== right) wrong.push(`${what}: ${got}, not ${right}`);
    };
    const normal = '1 solid shadow, 1 solid shadow, hidden, hidden';
    expect('no looks', normal);
    const looks = { 'a visual 0': 0.4, 'a visual 1': 0, 'a collision 0': 0.6, 'a collision 2': 0.7, 'nope visual 9': 1 };
    view.setShapeLooks(looks);
    const single = '0.4 shadow, hidden, 0.6, hidden';
    expect('looks', single);
    const pickAt = (y) => {
      viewer.camera.position.set(6, 1, 0);
      viewer.controls.target.set(0, 1, 0);
      viewer.render(performance.now(), true);
      const p = viewer.camera.position.clone().set(0.2, y, 0).project(viewer.camera);
      const r = viewer.renderer.domElement.getBoundingClientRect();
      return viewer.pick(r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height);
    };
    if (!pickAt(-1) || pickAt(0) || !pickAt(1)?.collision || pickAt(2)) wrong.push('picking goes by something else than what is shown');
    for (const display of [{ opacity: 0.3 }, { partColors: true }, { partColors: false }, { density: true }, { density: false }, { wire: 'colors' }, { wire: 'off' }]) {
      view.setDisplay(display);
      expect(JSON.stringify(display), single);
    }
    view.setClashing(new Set(['a']), 'collision');
    expect('a collision', '0.4 shadow, hidden, 0.6, 0.35');
    view.setClashing(null);
    view.highlight({ kind: 'link', name: 'a' });
    view.highlight(null);
    entry.state = 'ok';
    entry.value = { kind: 'geometry', geometry: visual.children[0].children[0].geometry, flat: true };
    load();
    await view.ready;
    expect('after loading', single);
    if (look(collision, 2) !== '0.7') wrong.push(`a mesh that loaded later: ${look(collision, 2)}`);
    view.setDisplay({ links: false });
    view.setShapeLooks({ 'a visual 1': 1 });
    expect('one of the hidden links', 'hidden, 1 solid shadow, hidden, hidden');
    view.setDisplay({ links: true, collision: true });
    view.setShapeLooks({});
    expect('back, at 0.3', '0.3, 0.3, 0.35, 0.35');
    view.setDisplay({ opacity: 1, collision: false });
    expect('back to normal', normal);
    viewer.dispose();
  }

  // Dragging an <origin>
  {
    const { OriginHandle, RobotView, MeshLibrary, DEFAULT_DISPLAY, Viewer } = await import('/dist-engine/engine.js');
    document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
    let clicks = 0;
    const viewer = new Viewer(document.body.firstChild, { onClick: () => { clicks += 1; } });
    const canvas = viewer.renderer.domElement;
    canvas.setPointerCapture = () => {}; // these pointers aren't real
    const box = '<geometry><box size="0.4 0.4 0.4"/></geometry>';
    const robot = (xyz, visual = `<visual><origin xyz="0.1 0 0"/>${box}</visual>`) => {
      const { model } = parseURDF(`<robot name="r"><link name="a"><visual>${box}</visual></link><link name="b">${visual}</link>
        <joint name="j" type="revolute"><parent link="a"/><child link="b"/><origin xyz="${xyz}" rpy="0.1 0.2 0.3"/><axis xyz="0 0 1"/><limit lower="-2" upper="2" effort="1" velocity="1"/></joint></robot>`);
      const view = new RobotView(model, new MeshLibrary(), { display: { ...DEFAULT_DISPLAY } });
      view.setValue('j', 1);
      viewer.robot?.root.removeFromParent();
      viewer.scene.add(view.root);
      viewer.setRobots([view]);
      return view;
    };
    const look = (...from) => {
      viewer.controls.target.set(0, 0, 0);
      viewer.camera.position.set(...from);
      viewer.render(performance.now(), true);
    };
    const client = (p) => {
      const r = canvas.getBoundingClientRect();
      const s = viewer.toScreen(p);
      return { clientX: r.left + s.x, clientY: r.top + s.y, target: canvas, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' };
    };
    const near = (what, got, right, off = 0.004) => right.some((v, i) => Math.abs(got[i] - v) > off) && wrong.push(`${what}: ${got}, not ${right}`);
    const same = (what, got, right) => JSON.stringify(got) !== JSON.stringify(right) && wrong.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(right)}`);

    let changes = [];
    let done = [];
    let gone = 0;
    const h = new OriginHandle(viewer, { onChange: (v) => changes.push(v), onDone: (v) => done.push(v), onGone: () => { gone += 1; } });
    let view = robot('0.5 0.2 0.3');
    look(3, -4, 2.5);
    h.show({ kind: 'joint', name: 'j' }, 'move');
    viewer.render(performance.now(), true);
    near('the handle is at the joint', h.group.position.toArray(), [0.5, 0.2, 0.3], 1e-9);
    const grab = (i, px = 50) => h.follow() ?? h.center.clone().addScaledVector(h.axes[i], px * viewer.metersPerPixel(h.center));
    const drag = (from, to, release = 'pointerup') => {
      viewer.handleDown(client(from));
      const steps = Array.isArray(to) ? to : [from.clone().lerp(to, 0.5), to];
      for (const p of steps) viewer.handleMove(client(p));
      const last = { ...client(steps.at(-1)), type: release };
      if (release) viewer.handleUp(last);
      return last;
    };
    const along = (i, d) => grab(i).addScaledVector(h.axes[i], d);
    drag(grab(0), along(0, 0.2));
    near('x', done[0].xyz, [0.7, 0.2, 0.3]);
    same('y, z and the turn stay', [done[0].xyz.slice(1), done[0].rpy], [[0.2, 0.3], [0.1, 0.2, 0.3]]);
    near('the joint moves along', view.joints.get('j').origin.position.toArray(), done[0].xyz, 1e-9);
    same('done once', done.length, 1);
    if (changes.length < 2) wrong.push('no changes while dragging');
    h.snap = { move: 0.1, turn: Math.PI / 2 };
    drag(grab(2), along(2, -0.13));
    same('z snaps', done[1].xyz[2], 0.2);

    const clicked = client(grab(1));
    viewer.handleDown(clicked);
    viewer.handleUp({ ...clicked, type: 'pointerup' });
    same('a click on it', [clicks, done.length, viewer.controls.enabled], [0, 2, true]);

    const before = structuredClone(h.value);
    let heard = 0;
    const listener = () => { heard += 1; };
    window.addEventListener('keydown', listener);
    const last = drag(grab(1), along(1, 0.4), null);
    if (h.value.xyz[1] === before.xyz[1]) wrong.push('y did not move');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    viewer.handleUp({ ...last, type: 'pointerup' });
    same('Escape', [h.value, done.length, heard, viewer.controls.enabled, clicks], [before, 2, 0, true, 0]);
    near('Escape puts the joint back', view.joints.get('j').origin.position.toArray(), before.xyz, 1e-9);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    same('Escape later', heard, 1);
    window.removeEventListener('keydown', listener);
    drag(grab(1), along(1, 0.4), 'pointercancel');
    same('a pointer that is taken away', [h.value, done.length], [before, 2]);

    // Written in the URDF: another RobotView
    view = robot('0.7 0.2 0.2');
    viewer.render(performance.now(), true);
    near('the handle stays', h.group.position.toArray(), [0.7, 0.2, 0.2], 1e-9);
    same('it is still there', [h.group.visible, gone], [true, 0]);

    // Around: each ring from a point of it to 100° further
    const around = (i, a) => {
      const u = h.axes[(i + 1) % 3].clone();
      u.addScaledVector(h.axes[i], -u.dot(h.axes[i])).normalize();
      return h.center.clone().addScaledVector(u.applyAxisAngle(h.axes[i], a), [64, 76, 88][i] * viewer.metersPerPixel(h.center));
    };
    h.snap = { move: 0, turn: 0 };
    for (const flat of [false, true]) {
      viewer.flat = flat;
      look(4, -2, 3);
      for (const i of [0, 1, 2]) {
        h.show({ kind: 'joint', name: 'j' }, 'turn');
        viewer.render(performance.now(), true);
        const start = structuredClone(h.value);
        // From where no other ring is near it
        const from = Array.from({ length: 36 }, (_, k) => k / 5.73).find((a) => { const e = client(around(i, a)); return h.at(e.clientX, e.clientY) === i; });
        done = [];
        drag(around(i, from), Array.from({ length: 10 }, (_, k) => around(i, from + ((k + 1) / 10) * 1.75)));
        near(`ring ${i}, flat ${flat}`, done[0]?.rpy ?? [], start.rpy.map((v, k) => (k === i ? v + 1.75 : v)), 0.02);
        same(`ring ${i} leaves the others`, done[0]?.rpy.filter((_, k) => k !== i), start.rpy.filter((_, k) => k !== i));
        same(`ring ${i} does not move it`, done[0]?.xyz, start.xyz);
        view = robot('0.7 0.2 0.2');
        viewer.render(performance.now(), true);
      }
    }
    viewer.flat = false;

    // A ring seen from its side: to the right turns the near side to the right
    look(0.7, -5, 0.2);
    done = [];
    const front = h.center.clone();
    front.y -= 88 * viewer.metersPerPixel(h.center);
    const to = front.clone();
    to.x += 40 * viewer.metersPerPixel(h.center);
    const e = client(front);
    h.hot = 2;
    viewer.handle.start(e.clientX, e.clientY);
    const f = client(to);
    h.move(f.clientX, f.clientY);
    h.end();
    near('yaw from its side', done[0]?.rpy ?? [], [0.1, 0.2, 0.3 + 40 / 88], 0.03);

    // The same size at any distance, and an arrow that points at the camera is left alone
    h.show({ kind: 'visual', link: 'b', index: 0 }, 'move');
    const sizes = [2, 5, 20].map((d) => {
      look(0, -d, d / 3);
      const right = h.center.clone().set(1, 0, 0).applyQuaternion(viewer.camera.quaternion);
      const [p, q] = [h.center, h.center.clone().addScaledVector(right, 88 * h.group.scale.x)].map((v) => viewer.toScreen(v));
      return Math.hypot(p.x - q.x, p.y - q.y);
    });
    near('px', sizes, [88, 88, 88], 5);
    look(h.center.x, h.center.y - 5, h.center.z);
    viewer.controls.target.copy(h.center);
    viewer.camera.position.copy(h.center).addScaledVector(h.axes[0], 5);
    viewer.render(performance.now(), true);
    if (!h.isEndOn(0) || h.isEndOn(1)) wrong.push('an arrow at the camera');

    // Not in the robot any more
    robot('0.7 0.2 0.2', '');
    viewer.render(performance.now(), true);
    same('gone', [gone, h.group.visible, viewer.handle], [1, false, null]);
    viewer.dispose();
  }
  for (const [type, warns] of [['fixed', false], ['floating', false], ['revolute', true], ['planar', true]]) {
    const { model, diagnostics } = parseURDF(`<robot name="r"><link name="a"/><link name="b"/><joint name="j" type="${type}"><parent link="a"/><child link="b"/><axis xyz="0 0 0"/></joint></robot>`);
    if (diagnostics.some((d) => d.message.includes('axis')) !== warns) wrong.push(`a zero axis on a ${type} joint: ${warns ? 'no ' : ''}warning`);
    if (model.joints.get('j').axis.join() !== '1,0,0') wrong.push(`a ${type} joint keeps a zero axis`);
  }

  // A line around faces, and picking their material
  {
    const { DEFAULT_DISPLAY, MaterialPick, MeshLibrary, RobotView, SectionView, Viewer, plainMaterials } = await import('/dist-engine/engine.js');
    document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
    const viewer = new Viewer(document.body.firstChild);
    viewer.renderer.setAnimationLoop(null);
    const robot = (inner, lib = new MeshLibrary()) => {
      const { model } = parseURDF(`<robot name="r"><link name="a">${inner}</link></robot>`);
      const view = new RobotView(model, lib, { display: { ...DEFAULT_DISPLAY } });
      viewer.robot?.root.removeFromParent();
      viewer.scene.add(view.root);
      viewer.setRobots([view]);
      return view;
    };
    const solid = (kind, xyz, size) => `<${kind}><origin xyz="${xyz}"/><geometry><box size="${size}"/></geometry></${kind}>`;
    const box = robot(solid('visual', '0 0 0', '1 1 1')).links.get('a').visual.children[0].children[0];
    // +x (toward the camera) is of the second material, the rest of the first
    const two = new box.constructor(box.geometry.clone(), [box.material.clone(), box.material.clone()]);
    two.geometry.groups.forEach((g, i) => { g.materialIndex = i === 0 ? 1 : 0; });
    two.material[0].color.set('#ffffff');
    two.material[1].color.set('#c73737');
    const lib = new MeshLibrary();
    lib.get = () => ({ state: 'ok', value: { kind: 'object', object: two, ownMaterials: true } });
    const view = robot(`${solid('visual', '0 3 0', '0.1 0.1 0.1')}<visual><geometry><mesh filename="two.dae"/></geometry></visual>${solid('visual', '1.5 0.3 0.1', '0.1 0.3 0.3')}${solid('collision', '1 0 0', '0.5 3 3')}`, lib);
    let mesh = null;
    view.links.get('a').visual.children[1].traverse((o) => { mesh = o.isMesh ? o : mesh; });
    const [white, red] = mesh.material;

    viewer.controls.target.set(0, 0, 0);
    viewer.camera.position.set(5, 1.5, 1.5);
    const page = Object.assign(document.createElement('canvas'), { width: 600, height: 400 }).getContext('2d', { willReadFrequently: true });
    const picture = () => {
      viewer.render(true);
      page.clearRect(0, 0, 600, 400);
      page.drawImage(viewer.renderer.domElement, 0, 0, 600, 400);
      return page.getImageData(0, 0, 600, 400).data;
    };
    for (let i = 0; i < 3; i++) picture();
    const spot = (x, y, z) => viewer.toScreen(viewer.camera.position.clone().set(x, y, z));
    const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([y, z]) => spot(0.5, y, z));
    // How far a pixel is outside the red face: negative is inside
    const outside = (x, y) => Math.max(...corners.map((p, i) => {
      const q = corners[(i + 1) % 4];
      return ((q.y - p.y) * (x - p.x) - (q.x - p.x) * (y - p.y)) / Math.hypot(q.x - p.x, q.y - p.y);
    }).map((d, _, all) => (all.reduce((a, b) => a + b) > 0 ? -d : d)));
    const changed = (a, b, by = 6) => {
      const found = [];
      for (let i = 0; i < a.length; i += 4) if ([0, 1, 2, 3].some((k) => Math.abs(a[i + k] - b[i + k]) > by)) found.push([(i / 4) % 600, Math.floor(i / 2400)]);
      return found;
    };
    const plain = picture();
    if (changed(plain, picture(), 0).length) wrong.push('two pictures of the same differ');
    const mark = [{ mesh, materials: new Set([red]) }];
    viewer.setMarked(mark);
    if (viewer.marked !== mark) wrong.push('viewer.marked');
    const line = changed(plain, picture());
    const off = line.map(([x, y]) => outside(x + 0.5, y + 0.5));
    // The small box in front of the face has a line around it as well, on its own side
    const cover = spot(1.5, 0.3, 0.1);
    const beside = line.filter(([x, y]) => Math.hypot(x - cover.x, y - cover.y) > 40);
    const reach = beside.map(([x, y]) => outside(x + 0.5, y + 0.5));
    if (line.length < 300) wrong.push(`a line of ${line.length} pixels`);
    if (Math.min(...reach) < -1.2 || Math.max(...off) > 4.5) wrong.push(`the line is from ${Math.min(...reach)} to ${Math.max(...off)} px beside the face`);
    viewer.setMarked(null);
    if (changed(plain, picture(), 0).length) wrong.push('it is not the same picture without the line');
    if (viewer.outline.target) wrong.push('the line keeps its memory');

    // Behind something: fainter
    const strength = () => {
      const now = picture();
      return Math.max(0, ...changed(plain, now).map(([x, y]) => Math.abs(now[(y * 600 + x) * 4] - plain[(y * 600 + x) * 4])));
    };
    viewer.setMarked(mark);
    const seen = strength();
    viewer.setMarked([{ mesh: view.links.get('a').visual.children[1].children[0].children[0], materials: new Set([red]) }, { mesh: box, materials: null }]); // box is gone
    if (strength() !== seen) wrong.push('a mesh that is gone matters');
    viewer.camera.position.set(-5, 1.5, 1.5); // the red face is on the other side now
    viewer.setMarked(null);
    const back = picture();
    viewer.setMarked(mark);
    const faint = changed(back, picture());
    if (faint.length < 200) wrong.push(`a line of ${faint.length} pixels around what is hidden`);
    view.setShapeLooks({ 'a visual 1': 0 });
    viewer.setMarked(null);
    const without = picture();
    viewer.setMarked(mark);
    if (changed(without, picture(), 0).length) wrong.push('a hidden shape has a line');
    view.setShapeLooks({});
    viewer.setMarked(null);

    // Picking
    viewer.camera.position.set(5, 1.5, 1.5);
    let got;
    const tool = new MaterialPick(viewer, { onPick: (found) => { got = found; } });
    tool.setEnabled(true);
    const click = (...p) => {
      viewer.render(true);
      const r = viewer.renderer.domElement.getBoundingClientRect();
      const s = spot(...p);
      got = 'nothing called';
      const e = { clientX: r.left + s.x, clientY: r.top + s.y, target: viewer.renderer.domElement, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', type: 'pointerup' };
      viewer.handleDown(e);
      if (viewer.drag) wrong.push('the material tool moves a joint');
      viewer.handleUp(e);
      tool.hover(e.clientX, e.clientY);
      return got && `${got.link} ${got.index} ${got.material === red ? 'red' : got.material === white ? 'white' : '?'}`;
    };
    const expect = (what, found, right) => found !== right && wrong.push(`${what}: ${found}, not ${right}`);
    view.setDisplay({ collision: true });
    const both = (how) => {
      expect(`the red face, ${how}`, click(0.5, -0.35, -0.35), 'a 1 red');
      if (tool.lit?.material !== red) wrong.push(`no light line, ${how}`);
      expect(`the top, ${how}`, click(-0.2, 0, 0.5), 'a 1 white');
    };
    both('as it is');
    view.setDisplay({ density: true });
    both('with the heat map');
    if (mesh.material === red || plainMaterials(mesh)[0] !== white || plainMaterials(mesh)[1] !== red) wrong.push('plainMaterials with the heat map');
    viewer.setMarked(mark);
    picture();
    view.setDisplay({ density: false, wire: 'plain' });
    both('as wires');
    view.setDisplay({ wire: 'off', collision: false });
    expect('beside it', click(0, -3, 0), null);
    if (tool.lit) wrong.push('a line around nothing');
    const section = new SectionView(viewer);
    section.set({ axis: 'x', at: 0.2, flip: false });
    section.update();
    expect('the filled cut', click(0.2, -0.2, -0.2), null);
    expect('what the cut leaves', click(-0.2, 0, 0.5), 'a 1 white');
    section.set(null);
    both('after the cut');
    viewer.setMarked(null);
    tool.setEnabled(false);
    picture();
    if (viewer.outline.target || viewer.tool) wrong.push('the material tool stays');
    if (viewer.renderer.getContext().getError()) wrong.push('a WebGL error');
    viewer.dispose();
  }

  // Loose lines in a mesh file, joints that stay hidden, and faces with their wires or as points
  {
    const { DEFAULT_DISPLAY, MeshLibrary, RobotView, Viewer, SectionView } = await import('/dist-engine/engine.js');
    document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
    const viewer = new Viewer(document.body.firstChild);
    viewer.renderer.setAnimationLoop(null);
    const dae = `<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="1"/><up_axis>Z_UP</up_axis></asset>
      <library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="18">0.4 -.4 -.4 0.4 .4 -.4 0.4 .4 .4 0.4 -.4 .4 0 0 0 0 0 5</float_array>
      <technique_common><accessor source="#a" count="6" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
      <triangles count="2"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2 0 2 3</p></triangles>
      <lines count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>4 5</p></lines></mesh></geometry></library_geometries>
      <library_visual_scenes><visual_scene id="s"><node id="n"><instance_geometry url="#g"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`;
    const lib = new MeshLibrary();
    lib.addFiles([{ path: 'loose.dae', file: new File([dae], 'loose.dae') }]);
    const { model } = parseURDF(`<robot name="r"><link name="a"/><link name="b"><visual><geometry><mesh filename="loose.dae"/></geometry></visual></link>
      <joint name="j" type="revolute"><parent link="a"/><child link="b"/><axis xyz="1 0 0"/><limit lower="-1" upper="1" effort="1" velocity="1"/></joint></robot>`);
    const view = new RobotView(model, lib, { display: { ...DEFAULT_DISPLAY, joints: false, limits: false } });
    viewer.scene.add(view.root);
    viewer.setRobots([view]);
    const parts = (what) => {
      const found = [];
      view.links.get('b').visual.traverse((o) => o[what] && found.push(o));
      return found;
    };
    await until('the file with loose lines', () => parts('isMesh').length && parts('isLineSegments').length);
    viewer.controls.target.set(0, 0, 0);
    viewer.camera.position.set(4, 0.01, 0.01);
    const page = Object.assign(document.createElement('canvas'), { width: 600, height: 400 }).getContext('2d', { willReadFrequently: true });
    const picture = () => {
      viewer.render(true);
      page.clearRect(0, 0, 600, 400);
      page.drawImage(viewer.renderer.domElement, 0, 0, 600, 400);
      return page.getImageData(0, 0, 600, 400).data;
    };
    picture();
    const rect = viewer.renderer.domElement.getBoundingClientRect();
    const pickAt = (y, z) => {
      const s = viewer.toScreen(viewer.camera.position.clone().set(0.4, y, z));
      return viewer.pick(rect.left + s.x, rect.top + s.y);
    };
    if (pickAt(0, 0.7)) wrong.push('a loose line is picked from beside it');
    if (view.visualBounds().max.z > 0.5) wrong.push('a loose line counts for the size');

    const hover = () => { viewer.setHovered(null); viewer.setHovered(pickAt(0.1, 0.1)); return view.joints.get('j').limit.group.visible; };
    if (hover()) wrong.push('pointing at a part shows its joint, which is hidden');
    if (viewer.draggableJoint(viewer.hovered) !== 'j') wrong.push('a part cannot be dragged while joints are hidden');
    view.setDisplay({ joints: true });
    if (!hover()) wrong.push('pointing at a part does not show its joint');
    view.setDisplay({ joints: false });
    viewer.setHovered(null);

    // Pixels of the part: its own white ones, dark ones, and hot or cold ones (blue)
    const count = (display) => {
      view.setDisplay({ wire: 'off', density: false, ...display });
      const px = picture();
      const n = { own: 0, dark: 0, blue: 0 };
      for (let y = 100; y < 300; y++) for (let x = 200; x < 400; x++) {
        const [r, g, b, a] = px.subarray((y * 600 + x) * 4);
        if (a < 200) continue;
        if (r > 90 && Math.abs(r - b) <= 20 && Math.abs(r - g) <= 20) n.own++;
        else if (r + g + b < 170) n.dark++;
        else if (b > r + 20) n.blue++;
      }
      return n;
    };
    viewer.setGrid(false);
    const solid = count({});
    const surface = count({ wire: 'surface' });
    const points = count({ wire: 'points' });
    const heat = count({ wire: 'points', density: true });
    const both = count({ wire: 'surface', density: true });
    const said = JSON.stringify({ solid, surface, points, heat, both });
    if (solid.own < 2000 || surface.own < solid.own * 0.8 || surface.dark < solid.dark + 100) wrong.push(`surface: ${said}`);
    if (points.own + points.dark < 12 || points.own + points.dark > 120) wrong.push(`points: ${said}`);
    if (heat.blue < 4 || both.dark < solid.dark + 100 || both.blue < 5000) wrong.push(`with the heat map: ${said}`);
    for (const wire of ['points', 'surface']) {
      view.setDisplay({ wire, density: false });
      picture();
      if (pickAt(0.1, 0.1)?.name !== 'b') wrong.push(`${wire}: not picked`);
      const section = new SectionView(viewer);
      section.set({ axis: 'z', at: 0, flip: false });
      section.update();
      picture();
      if (pickAt(0.1, 0.2)) wrong.push(`${wire}: picked where it was cut off`);
      section.set(null);
    }
    view.setDisplay({ wire: 'off' });
    const again = count({});
    if (JSON.stringify(again) !== JSON.stringify(solid)) wrong.push(`not as before: ${JSON.stringify(again)}`);
    if (viewer.renderer.getContext().getError()) wrong.push('a WebGL error with wires');
    viewer.dispose();
  }

  // Several section cuts, and what fills them
  {
    const { DEFAULT_DISPLAY, MeshLibrary, RobotView, SectionView, Viewer } = await import('/dist-engine/engine.js');
    document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
    const viewer = new Viewer(document.body.firstChild);
    viewer.renderer.setAnimationLoop(null);
    viewer.setGrid(false);
    const { model } = parseURDF('<robot name="r"><link name="a"><visual><geometry><box size="1 1 1"/></geometry></visual></link></robot>');
    const view = new RobotView(model, new MeshLibrary(), { display: { ...DEFAULT_DISPLAY } });
    viewer.scene.add(view.root);
    viewer.setRobots([view]);
    const [box] = view.links.get('a').visual.children[0].children;
    box.material.color.set('#ff0000');
    viewer.controls.target.set(0, 0, 0);
    viewer.camera.position.set(3, 2.2, 1.8);
    const page = Object.assign(document.createElement('canvas'), { width: 600, height: 400 }).getContext('2d', { willReadFrequently: true });
    const moves = [];
    const section = new SectionView(viewer, { onChange: (c) => moves.push(c) });
    viewer.render(true);
    const rect = viewer.renderer.domElement.getBoundingClientRect();
    const at = (...p) => { const s = viewer.toScreen(viewer.camera.position.clone().set(...p)); return [rect.left + s.x, rect.top + s.y]; };
    const color = (...p) => {
      section.update();
      for (const { sheet } of section.cuts) sheet.visible = false;
      viewer.render(true);
      for (const { sheet } of section.cuts) sheet.visible = true;
      page.clearRect(0, 0, 600, 400);
      page.drawImage(viewer.renderer.domElement, 0, 0, 600, 400);
      const s = viewer.toScreen(viewer.camera.position.clone().set(...p));
      return [...page.getImageData(Math.round(s.x), Math.round(s.y), 1, 1).data].map((v) => Math.round(v / 8)).join();
    };
    const cuts = [{ id: 'x', axis: 'x', at: 0.1, flip: false, on: true }, { id: 'y', axis: 'y', at: 0.2, flip: false, on: true }, { id: 'z', axis: 'z', at: 0.3, flip: false, on: false }];
    section.setAll(cuts);
    section.active = 'x';
    const [onX, onY, top] = [color(0.1, 0, 0), color(-0.2, 0.2, 0), color(-0.2, 0, 0.5)];
    if (onX !== onY || !onX.endsWith(',32') || onX === top) wrong.push(`the filled cuts are ${onX} and ${onY}, the top ${top}`);
    if (color(0.1, 0.4, -0.45) === onX || color(0.4, 0.2, -0.45) === onX) wrong.push('a filled cut is not cut by the other one');
    const pick = (...p) => viewer.pick(...at(...p));
    if (section.isFace(viewer.raycaster.ray, pick(0.1, 0, 0))) wrong.push('the filled x cut counts as a face');
    pick(-0.2, 0, 0.5);
    if (!section.isFace(viewer.raycaster.ray, pick(-0.2, 0, 0.5))) wrong.push('the top does not count as a face');
    if (pick(0.5, 0.45, 0.45)) wrong.push('picked in the corner that is cut off');

    // Dragging a sheet moves that one, a click on a face the active one
    section.over(...at(-0.9, 0.2, 0.2), null) || section.over(...at(-0.55, 0.2, 0.55), null);
    if (section.grabbed?.cut.id !== 'y') wrong.push(`grabbed ${section.grabbed?.cut.id}`);
    else {
      section.start(...at(-0.55, 0.2, 0.55));
      section.move(...at(-0.55, 0.1, 0.55));
      section.end();
      const last = moves.at(-1);
      if (section.active !== 'y' || last?.id !== 'y' || last.axis !== 'y' || last.flip !== false || Math.abs(last.at - 0.1) > 0.02) wrong.push(`dragged to ${JSON.stringify(last)}`);
    }
    section.active = 'x';
    const spot = at(-0.2, 0, 0.5);
    section.click(...spot, viewer.pick(...spot));
    if (moves.at(-1).id !== 'x' || moves.at(-1).axis !== 'z' || Math.abs(moves.at(-1).at - 0.5) > 1e-6) wrong.push(`clicked: ${JSON.stringify(moves.at(-1))}`);

    section.active = null;
    if (section.over(...at(-0.55, 0.2, 0.55), null) || section.click(...spot, viewer.pick(...spot)) || section.cuts.some(({ sheet }) => sheet.visible) || viewer.cuts.length !== 2) wrong.push('no active cut');
    section.active = 'x';

    // An open box, solid or not, and a color for each part
    section.setAll([cuts[0]]);
    const whole = box.geometry;
    box.geometry = whole.clone().setIndex([...whole.index.array].slice(6)); // without +x
    const seen = {};
    for (const solid of [null, true, false]) {
      section.solid = solid;
      seen[solid] = color(0.1, 0, 0);
    }
    if (seen.true !== onX || seen.null === onX || seen.false === onX) wrong.push(`an open box: ${JSON.stringify(seen)}`);
    // Open to +x and -z, the bottom shows through the front if its inside isn't drawn
    const through = (solid, open) => {
      box.geometry = open ? whole.clone().setIndex([...whole.index.array].slice(6)) : whole;
      section.solid = solid;
      return color(-0.3, 0.1, -0.5);
    };
    if (!through(false, false).endsWith(',32') || through(false, false) === onX || box.material.side !== 2) wrong.push('looking into a cut box shows what is behind it');
    through(true, true);
    if (box.material.side !== 2) wrong.push('an open box has holes');
    through(false, false);
    view.setDisplay({ density: true });
    color(0.1, 0, 0);
    const heat = box.material;
    section.solid = true;
    if (heat.side !== 0) wrong.push('the heat map keeps both sides');
    view.setDisplay({ density: false });
    section.solid = false;
    section.update();
    if (box.material.side !== 2) wrong.push('new materials do not get both sides');
    section.setAll([]);
    if (box.material.side !== 0) wrong.push('the side is not put back');
    section.setAll([cuts[0]]);
    box.geometry = whole;
    if (color(0.1, 0, 0) === onX) wrong.push('solid = false fills a closed box');
    section.solid = true;
    section.partColors = true;
    const own = color(0.1, 0, 0);
    if (own === onX || color(-0.2, 0, 0.5) !== top) wrong.push('the colors of the parts on the cut');
    const gl = viewer.renderer.info.memory.geometries;
    section.setAll([]);
    if (viewer.handle || viewer.cuts.length || box.material.clippingPlanes || color(0.5, 0, 0) === onX || section.group.children.length || viewer.renderer.info.memory.geometries >= gl) wrong.push('something of the cuts is left');
    if (viewer.renderer.getContext().getError()) wrong.push('a WebGL error with cuts');
    viewer.dispose();
  }
  await fetch('/report', { method: 'POST', body: JSON.stringify(wrong) });
}

test('in a browser', { skip: !browser && 'there is no browser', timeout: 60000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '3dview-browser-'));
  await build({ logLevel: 'error', build: { outDir: path.join(tmp, 'dist'), emptyOutDir: true } });
  await build({ logLevel: 'error', mode: 'engine', build: { outDir: path.join(tmp, 'dist-engine'), emptyOutDir: true } });
  FILES[''] = `<!DOCTYPE html><body></body><script type="module">import '/dist/3dview.js'; import '/dist/image.js'; (${inPage})().catch((e) => fetch('/report', { method: 'POST', body: JSON.stringify([e.stack]) }));</script>`;
  let done;
  let late = false;
  const result = new Promise((resolve) => { done = resolve; });
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1);
    if (name === 'late') late = true;
    const file = /^dist(-engine)?\//.test(name) ? path.join(tmp, path.normalize(name)) : null;
    const text = file && fs.existsSync(file) ? fs.readFileSync(file) : name === 'late.stl' && late ? STL : FILES[name];
    if (name === 'report') {
      let body = '';
      req.on('data', (part) => { body += part; }).on('end', () => { done(JSON.parse(body)); res.end(); });
      return;
    }
    const type = { '.js': 'text/javascript', '.svg': 'image/svg+xml', '': 'text/html' }[path.extname(name)] ?? 'text/plain';
    res.writeHead(text === undefined && name !== 'late' ? 404 : 200, { 'content-type': type }).end(text);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const app = spawn(browser, ['--headless=new', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc',
    `--user-data-dir=${path.join(tmp, 'profile')}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore', detached: true });
  t.after(async () => {
    const gone = new Promise((resolve) => { app.on('exit', resolve); });
    process.kill(-app.pid);
    await gone;
    server.close();
    server.closeAllConnections();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  assert.deepEqual(await result, []);
});
