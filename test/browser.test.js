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

  const { parseURDF } = await import('/parser.js');
  for (const [type, warns] of [['fixed', false], ['floating', false], ['revolute', true], ['planar', true]]) {
    const { model, diagnostics } = parseURDF(`<robot name="r"><link name="a"/><link name="b"/><joint name="j" type="${type}"><parent link="a"/><child link="b"/><axis xyz="0 0 0"/></joint></robot>`);
    if (diagnostics.some((d) => d.message.includes('axis')) !== warns) wrong.push(`a zero axis on a ${type} joint: ${warns ? 'no ' : ''}warning`);
    if (model.joints.get('j').axis.join() !== '1,0,0') wrong.push(`a ${type} joint keeps a zero axis`);
  }

  const { DEFAULT_DISPLAY, Measure, MeshLibrary, RobotView, Viewer } = await import('/dist-engine/engine.js');
  document.body.innerHTML = '<div style="position:relative;width:600px;height:400px"></div>';
  const viewer = new Viewer(document.body.firstChild);
  for (const [button, stopped] of [[0, false], [1, true]]) {
    const event = new MouseEvent('mouseup', { button, bubbles: true, cancelable: true });
    viewer.renderer.domElement.dispatchEvent(event);
    if (event.defaultPrevented !== stopped) wrong.push(`button ${button} ${stopped ? 'pastes' : 'is stopped'}`);
  }

  // A mesh file's own colors, and a material that goes before them
  const { model } = parseURDF('<robot name="r"><link name="a"><visual><geometry><box size="1 1 1"/></geometry></visual></link><link name="b"/><joint name="j" type="fixed"><parent link="a"/><child link="b"/></joint></robot>');
  const plain = new RobotView(model, new MeshLibrary(), { display: { ...DEFAULT_DISPLAY } });
  const box = plain.links.get('a').visual.children[0].children[0];
  const own = box.clone();
  own.material = box.material.clone();
  own.material.color.set('#00ff00');
  const colorWith = (material) => {
    const lib = new MeshLibrary();
    lib.get = () => ({ state: 'ok', value: { kind: 'object', object: own, ownMaterials: true } });
    const [visual] = model.links.get('a').visuals;
    model.links.get('a').visuals = [{ ...visual, geometry: { type: 'mesh', filename: 'a.dae', scale: [1, 1, 1] }, material }];
    const view = new RobotView(model, lib, { display: { ...DEFAULT_DISPLAY } });
    model.links.get('a').visuals = [visual];
    let color = '';
    view.links.get('a').visual.traverse((o) => { if (o.isMesh) color = o.material.color.getHexString(); });
    return color;
  };
  if (colorWith({ color: [1, 0, 0, 1] }) !== '00ff00') wrong.push("a mesh lost its file's color");
  if (colorWith({ color: [1, 0, 0, 1], recolored: true }) !== 'ff0000') wrong.push('a recolored material is not shown');

  // Pointing at a flat face of very many triangles
  const big = new box.geometry.constructor(1, 1, 1, 310, 310, 1);
  const { start, count } = big.groups[4];
  big.setIndex([...big.index.array.slice(start, start + count)]);
  big.clearGroups();
  box.geometry = big;
  viewer.scene.add(plain.root);
  viewer.setRobots([plain]);
  viewer.controls.target.set(0, 0, 0);
  viewer.camera.position.set(0.2, -0.2, 3);
  const measure = new Measure(viewer, {});
  measure.setEnabled(true);
  viewer.render(true);
  const r = viewer.renderer.domElement.getBoundingClientRect();
  try {
    measure.hover(r.left + 300, r.top + 200);
    if (measure.hovered?.type !== 'face') wrong.push(`a big face is a ${measure.hovered?.type}`);
  } catch (e) {
    wrong.push(`a big face: ${e.message}`);
  }
  viewer.dispose();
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
