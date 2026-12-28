import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { setMaxTexture3D } from './density.js';
import { createFrameTriad } from './markers.js';
import { DetailAdvice } from './detail-advice.js';
import { Outline } from './outline.js';
import { NAVIGATION, dragAction } from './navigation.js';
import { FrameLog } from './frames.js';
import { around, viewFrom } from './orbit.js';
import { ViewAxes } from './view-axes.js';
import { drawCoarse } from './coarse.js';
import { lookOf } from './look.js';
import './bvh.js';

const _v = new THREE.Vector3();
const REDRAW = 2000; // ms: drawn again after this anyway, in case a change was missed
const SLOW = 40; // ms per frame while something moves: from here on big meshes are drawn simpler until it's still
const STILL = 150; // ms

const MOUSE = { orbit: THREE.MOUSE.ROTATE, pan: THREE.MOUSE.PAN, zoom: THREE.MOUSE.DOLLY };

const GRID_COLORS = {
  light: { major: 0xb4b4b4, minor: 0xdedede, shadow: 0.14 },
  dark: { major: 0x4a4a4a, minor: 0x303030, shadow: 0.35 },
};

/**
 * Owns the renderer, camera, lights, grid and pointer interaction for every robot in the scene.
 * Picks carry the RobotView they belong to as `pick.robot`.
 * Callbacks: hover(pick|null, x, y), click(pick), dragJoint(robot, master, value),
 *            dragStart(robot, joint), dragEnd(robot, joint), canDrag(robot), frame(now)
 */
export class Viewer {
  constructor(container, { onHover, onClick, onDragJoint, onDragStart, onDragEnd, canDrag, onFrame } = {}) {
    this.container = container;
    this.robots = []; // visible RobotViews
    this.manualMode = true;
    this.tool = null; // see setTool
    this.cuts = []; // the planes of a SectionView
    this.handle = null; // see setHandle
    this.overHandle = this.holding = false;
    this.viewAxes = null; // see setViewAxes
    this.dark = false;
    this.onHover = onHover || (() => {});
    this.onClick = onClick || (() => {});
    this.onDragJoint = onDragJoint || (() => {});
    this.onDragStart = onDragStart || (() => {});
    this.onDragEnd = onDragEnd || (() => {});
    this.canDrag = canDrag || (() => true);
    this.onFrame = onFrame || (() => {});

    // Renderer -----------------------------------------------------------------------
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const gl = this.renderer.getContext();
    setMaxTexture3D(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // see render
    this.look = null; // what was drawn last (lookOf)
    this.slowFrames = 0; // in a row; from 3 on it's too slow for all the detail
    this.coarse = false; // the last frame was a simpler one
    this.adviseDetail = (detail) => {}; // called when another movingDetail seems best for this computer: one of DETAILS
    this.advice = new DetailAdvice((detail) => this.adviseDetail(detail));
    this.movingDetail = 600; // how many details fit across what's shown in a simpler one. Infinity: never simpler
    this.previewUntil = 0; // see previewMoving
    this.previewDue = false;
    this.shadowsOf = null; // what the shadows were drawn from (lookOf)
    this.coarseShadows = false;
    container.appendChild(this.renderer.domElement);
    // Shrunk to a small picture (setInset): a double-click on it gives the 3D view the room back,
    // before anything else hears of the double-click (editing the robot under it, in Live).
    this.renderer.domElement.addEventListener('dblclick', (e) => {
      if (!this.inset) return;
      e.stopImmediatePropagation();
      this.insetBack?.();
    });

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'label-layer';
    container.appendChild(this.labels.domElement);

    // Scene (ROS convention: Z up) ---------------------------------------------------------
    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(1.2, 1.0, 0.8);
    this.flat = false; // true: no perspective
    this.flatCamera = new THREE.OrthographicCamera();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.setNavigation('default');

    // Everything placed in the world (robots, sensor displays) lives under this group.
    this.world = new THREE.Group();
    this.world.name = 'world';
    this.scene.add(this.world);

    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d8d8, 1.1);
    hemi.position.set(0, 0, 1);
    this.hemi = hemi;
    this.scene.add(hemi);
    this.key = new THREE.DirectionalLight(0xffffff, 1.6);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.02;
    this.scene.add(this.key, this.key.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-2, -1.5, 1);
    this.scene.add(fill);

    this.shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ opacity: 0.14 }),
    );
    this.shadowCatcher.receiveShadow = true;
    // See-through except for shadows, so it mustn't hide what's just under it (a floor tag measured
    // a few millimeters low, say).
    this.shadowCatcher.material.depthWrite = false;
    this.scene.add(this.shadowCatcher);

    // The world origin, where every fixed frame (world, map, odom…) is. Not pickable.
    this.worldFrame = createFrameTriad();
    this.worldFrame.name = 'world-frame';
    this.worldFrame.visible = false;
    const tag = document.createElement('div');
    tag.className = 'label3d label3d--world';
    tag.appendChild(document.createElement('span'));
    this.worldLabel = new CSS2DObject(tag);
    this.worldLabel.visible = false;
    this.worldFrame.add(this.worldLabel);
    this.scene.add(this.worldFrame);
    this.worldFrameScale = 1;

    this.grid = null;
    this.gridVisible = true;
    this.groundKey = '';
    this.updateGround();

    // Editor focus: outline + tag around whatever the editor cursor is on.
    this.focus = { objects: [], helpers: [], label: null };
    this.focusGroup = new THREE.Group();
    this.focusGroup.name = 'editor-focus';
    this.scene.add(this.focusGroup);
    this.outlineMaterial = new LineMaterial({ color: 0xc73737, linewidth: 2, worldUnits: false, depthTest: false, transparent: true, opacity: 0.95, dashed: false });

    this.outline = new Outline();
    this.marked = null; // see setMarked

    // Interaction -------------------------------------------------------------------------
    this.raycaster = new THREE.Raycaster();
    this.raycaster.params.Line2 = { threshold: 8 }; // px wider than drawn, both sides together
    this.hoverShowsJoint = false; // true: pointing at a part shows its joint's limits also while display.joints is off
    this.pickLines = true; // the lines between frames can be pointed at, clicked and dragged, as their parent link
    this.pointer = null; // last pointer {x, y} in client px
    this.hovered = null;
    this.drag = null;
    this.down = null;
    this.hoverDirty = false;

    const el = this.renderer.domElement;
    // Capture phase on the container runs before OrbitControls' own listener on the canvas,
    // so starting a joint drag can switch orbiting off for this gesture.
    this.listening = new AbortController(); // the container outlives this
    const { signal } = this.listening;
    container.addEventListener('pointerdown', (e) => this.handleDown(e), { capture: true, signal });
    // Same trick for the wheel: over a joint it turns the joint instead of zooming.
    container.addEventListener('wheel', (e) => this.handleWheel(e), { capture: true, passive: false, signal });
    this.wheel = null; // { robot, joint, timer } while scrolling a joint
    // On Linux a middle click pastes the selected text, into the page's text field even when the click is here.
    for (const type of ['mouseup', 'auxclick']) container.addEventListener(type, (e) => e.button === 1 && e.preventDefault(), { signal });
    el.addEventListener('pointermove', (e) => this.handleMove(e));
    el.addEventListener('pointerup', (e) => this.handleUp(e));
    el.addEventListener('pointercancel', (e) => this.handleUp(e));
    el.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.pointer = null;
      this.overHandle = false;
      this.handle?.leave?.();
      this.tool?.hover(null);
      this.setHovered(null);
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.frameLog = null; // see measureFrames
    this.nonStop = false; // true: draw all the time, at full detail
    this.renderer.setAnimationLoop(() => this.render(this.nonStop));
  }

  /** Whose mouse controls to use: a key of NAVIGATION. */
  setNavigation(id) {
    this.nav = NAVIGATION[id] || NAVIGATION.default;
    this.controls.mouseButtons = { LEFT: MOUSE.orbit, MIDDLE: MOUSE.zoom, RIGHT: MOUSE.pan };
  }

  /** Something that takes over hovering and clicking (see Measure): { hover(x, y), click(x, y), update() }, or null. The camera still moves. */
  setTool(tool) {
    if (tool) this.setHovered(null);
    this.tool = tool;
    if (!tool && this.outline.isEmpty) this.outline.free();
    this.hoverDirty = true;
    this.updateCursor();
  }

  /**
   * A line around the shape that some triangles have together, and a fainter one where they're behind something.
   * parts: [{ mesh, materials }] or null. materials: a Set of the mesh's own, or null for all of it.
   */
  setMarked(parts) {
    this.marked = parts;
    this.setOutline('marked', parts);
  }

  /** The same but lighter, for what's under the pointer. */
  setHint(parts) {
    this.setOutline('hint', parts);
  }

  setOutline(which, parts) {
    this.outline.set(which, parts);
    if (this.outline.isEmpty && !this.tool) this.outline.free();
    this.redraw();
  }

  /** Something in the scene that can be dragged (see SectionView): { over(x, y, pick), start(x, y), move(x, y), end(), click(x, y, pick) => was it for this? }, or null.
   * Also, if it has them: leave(), follow() at every frame, and cancel() for a drag that's taken away. */
  setHandle(handle) {
    if (this.holding) this.letGo();
    this.handle = handle;
    this.hoverDirty = true;
  }

  letGo() {
    this.holding = false;
    this.controls.enabled = true;
    this.hoverDirty = true;
    this.handle.end();
  }

  /**
   * The world's x, y and z as this camera sees them, in a corner. It can be dragged elsewhere.
   * at: [0, 0] is the top left of the view, [1, 1] the bottom right. onMove(at) when it was dragged.
   */
  setViewAxes({ visible, at = [1, 1], below, onMove }) {
    this.viewAxes?.dispose();
    this.viewAxes = visible ? new ViewAxes(this.container, { at, below, onMove }) : null;
  }

  /** An empty group in the world, to put a robot's root in. */
  addGroup(name) {
    const group = new THREE.Group();
    group.name = name;
    this.world.add(group);
    return group;
  }

  /** The robots that are shown (and can be hovered/dragged). */
  setRobots(views) {
    this.slowFrames = 0; // these may be quick enough
    this.robots = views;
    if (this.hovered && !views.includes(this.hovered.robot)) {
      this.hovered.robot?.highlight(null);
      this.hovered.robot?.setActiveJoint(null);
      this.hovered = null;
    }
    this.updateGround();
    this.hoverDirty = true;
  }

  get robot() {
    return this.robots[0] || null;
  }

  /** Axes at the world origin, labeled with the fixed frame names (they're all the same place). */
  setWorldFrame({ visible, names = [], markerScale = 1 }) {
    this.worldFrame.visible = this.worldLabel.visible = !!visible;
    this.worldLabel.element.firstChild.textContent = names.length ? names.join(' · ') : 'world';
    this.worldLabel.element.title = names.length > 1 ? `${names.join(', ')}: fixed frames, all at the world origin` : '';
    this.worldFrameScale = markerScale;
    this.sizeWorldFrame();
  }

  sizeWorldFrame() {
    // A bit bigger than the robots' link axes, so it stands out.
    this.worldFrame.scale.setScalar((this.gridCell || 0.1) * 2.5 * this.worldFrameScale);
  }

  setGrid(visible) {
    this.gridVisible = !!visible;
    if (this.grid) this.grid.visible = this.gridVisible;
  }

  setTheme(dark) {
    this.dark = dark;
    this.hemi.groundColor.set(dark ? 0x3a3a3a : 0xd8d8d8);
    this.scene.environmentIntensity = dark ? 0.45 : 0.55;
    this.shadowCatcher.material.opacity = GRID_COLORS[dark ? 'dark' : 'light'].shadow;
    this.outlineMaterial.color.set(dark ? 0xff6b6b : 0xc73737);
    this.groundKey = '';
    this.updateGround();
  }

  /** Bounds of every shown robot. */
  sceneBounds(views = this.robots) {
    const box = new THREE.Box3();
    for (const r of views) box.union(r.visualBounds());
    return box;
  }

  /**
   * Size the grid and shadow camera to the robots. The cell size comes from the biggest
   * robot (1, 2 or 5 x 10^n so ~10-20 cells span it); the grid covers every robot.
   */
  updateGround() {
    let size = 0;
    const all = new THREE.Box3();
    for (const r of this.robots) {
      const b = r.visualBounds();
      if (b.isEmpty()) continue;
      size = Math.max(size, b.getSize(_v).length());
      all.union(b);
    }
    if (!size) size = 1;
    size = Math.max(size, 0.05);
    const raw = size / 8;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const cell = [1, 2, 5, 10].map((m) => m * pow).find((c) => c >= raw);
    let reach = cell * 20;
    if (!all.isEmpty()) {
      for (const x of [all.min.x, all.max.x, all.min.y, all.max.y]) reach = Math.max(reach, Math.abs(x) + cell * 6);
    }
    const divisions = Math.min(400, Math.ceil(reach / cell) * 2);
    const key = `${cell}:${divisions}:${this.dark}`;
    if (key !== this.groundKey) {
      this.groundKey = key;
      if (this.grid) {
        this.scene.remove(this.grid);
        this.grid.geometry.dispose();
        this.grid.material.dispose();
      }
      const c = GRID_COLORS[this.dark ? 'dark' : 'light'];
      this.grid = new THREE.GridHelper(cell * divisions, divisions, c.major, c.minor);
      this.grid.rotation.x = Math.PI / 2;
      this.grid.material.transparent = true;
      this.grid.material.opacity = 0.9;
      this.grid.material.depthWrite = false;
      this.grid.visible = this.gridVisible;
      this.grid.renderOrder = -1;
      this.scene.add(this.grid);
      this.gridCell = cell;
      this.shadowCatcher.scale.setScalar(cell * divisions);
    }
    this.sceneSize = all.isEmpty() ? size : Math.max(size, all.getSize(_v).length());
    this.sizeWorldFrame();
    this.fitShadows(all.isEmpty() ? new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1)) : all);
    this.lastGroundCheck = performance.now();
  }

  fitShadows(box) {
    const size = Math.max(box.getSize(_v).length(), 0.05);
    const center = box.getCenter(new THREE.Vector3());
    const d = size * 1.2;
    this.key.position.set(center.x + d * 0.6, center.y + d * 0.35, center.z + d * 1.4);
    this.key.target.position.copy(center);
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -size * 0.75;
    cam.right = cam.top = size * 0.75;
    cam.near = 0.01;
    cam.far = d * 4;
    cam.updateProjectionMatrix();
    this.shadowBox = box.clone();
  }

  /** Robots driven over MQTT move around: keep the shadows (and grid) following them. */
  maybeRefitGround(now) {
    if (now - (this.lastGroundCheck || 0) < 700 || !this.robots.length) return;
    this.lastGroundCheck = now;
    const box = new THREE.Box3();
    for (const r of this.robots) box.union(r.roughBounds());
    if (box.isEmpty() || !this.shadowBox) return;
    const tol = Math.max(this.shadowBox.getSize(_v).length() * 0.08, 1e-3);
    if (box.min.distanceTo(this.shadowBox.min) > tol || box.max.distanceTo(this.shadowBox.max) > tol) this.updateGround();
  }

  // ---- editor focus ----------------------------------------------------------------------------

  /**
   * Outline objects (in their own frame, so the box turns with the part) and tag the first one.
   * Pass [] to clear.
   */
  setFocus(objects, label = '') {
    for (const h of this.focus.helpers) h.geometry.dispose();
    this.focusGroup.clear();
    this.focus = { objects: [], helpers: [], label: null };
    for (const obj of objects) {
      const box = localBounds(obj);
      if (box.isEmpty()) continue;
      box.expandByScalar(Math.max(box.getSize(_v).length() * 0.04, 1e-4));
      const helper = new LineSegments2(boxEdges(box), this.outlineMaterial);
      helper.raycast = () => {};
      helper.renderOrder = 20;
      helper.matrixAutoUpdate = false;
      helper.frustumCulled = false;
      this.focusGroup.add(helper);
      this.focus.objects.push(obj);
      this.focus.helpers.push(helper);
      if (!this.focus.label && label) {
        const el = document.createElement('div');
        el.className = 'label3d label3d--focus';
        el.innerHTML = '<span></span>';
        el.firstChild.textContent = label;
        const tag = new CSS2DObject(el);
        tag.center.set(0, 1);
        tag.userData.local = box.max.clone();
        tag.userData.target = obj;
        this.focusGroup.add(tag);
        this.focus.label = tag;
      }
    }
    this.updateFocus();
  }

  /** Outlines follow their parts as joints move. */
  updateFocus() {
    const { objects, helpers, label } = this.focus;
    objects.forEach((obj, i) => {
      obj.updateWorldMatrix(true, false);
      helpers[i].matrix.copy(obj.matrixWorld);
      helpers[i].matrixWorld.copy(obj.matrixWorld);
      helpers[i].visible = isShown(obj);
    });
    if (label) {
      const t = label.userData.target;
      label.position.copy(label.userData.local).applyMatrix4(t.matrixWorld);
      label.visible = isShown(t);
    }
  }

  /** Point the camera at the robots (or the given ones) from a 3/4 view. */
  frame(animate = false, views = this.robots) {
    const box = this.sceneBounds(views);
    if (box.isEmpty()) return;
    const { position, target } = this.fitView(box);
    this.flyTo(position, target, animate);
  }

  /** Look from a direction ([1, 0, 0]: from +x), at `target` from as far as now, or else at all of the robots. */
  lookFrom(dir, target = null) {
    const from = viewFrom(dir);
    const box = target ? null : this.sceneBounds();
    if (box?.isEmpty()) return;
    const view = box ? this.fitView(box, from) : { target, position: from.multiplyScalar(this.camera.position.distanceTo(this.controls.target)).add(target) };
    this.flyTo(view.position, view.target, true);
  }

  /** Where to put the camera to see all of `box` from direction `dir`. */
  fitView(box, dir = [1.15, 0.85, 0.75], zoom = 1) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(_v).length() / 2, 0.02);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect));
    const dist = (radius / Math.sin(fit / 2)) * 1.3 / zoom;
    return { position: center.clone().addScaledVector(new THREE.Vector3(...dir).normalize(), dist), target: center };
  }

  /** The camera to draw and pick with. The flat one follows the other, which the controls move. */
  get viewCamera() {
    if (!this.flat) return this.camera;
    const cam = this.flatCamera;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const back = (this.sceneSize || 1) * 20; // further back, so zooming in doesn't cut into the model or the grid
    cam.quaternion.copy(this.camera.quaternion);
    cam.position.copy(this.camera.position).addScaledVector(_v.set(0, 0, 1).applyQuaternion(cam.quaternion), back);
    cam.top = dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)); // the same size at the target as with perspective
    cam.bottom = -cam.top;
    cam.right = cam.top * this.camera.aspect;
    cam.left = -cam.right;
    cam.near = 0;
    cam.far = dist + back * 2;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return cam;
  }

  /** Where the camera is, to come back to it later with flyTo(). */
  get cameraView() {
    return { position: this.camera.position.clone(), target: this.controls.target.clone() };
  }

  /** Move the camera to `position`, looking at `target`. */
  flyTo(position, target, animate = false) {
    this.cameraTween = null;
    if (!animate) {
      this.controls.target.copy(target);
      this.camera.position.copy(position);
      this.controls.update();
      return;
    }
    const t0 = performance.now();
    const fromT = this.controls.target.clone();
    const [fromP, toP] = [this.camera.position.clone().sub(fromT), position.clone().sub(target)];
    this.cameraTween = (now) => {
      const t = Math.min(1, (now - t0) / 450);
      const k = 1 - (1 - t) ** 3;
      this.controls.target.lerpVectors(fromT, target, k);
      this.camera.position.copy(around(fromP, toP, k)).add(this.controls.target);
      if (t >= 1) this.cameraTween = null;
    };
  }

  /**
   * The 3D view as a small picture at rect ({left, top, width, height}: px in the view), something
   * else (a camera's picture) filling the view; null: the whole view again. onBack: a double-click
   * on the small 3D view.
   */
  setInset(rect, onBack = null) {
    this.inset = rect ? { ...rect } : null;
    this.insetBack = onBack;
    this.container.classList.toggle('has-inset', !!rect);
    for (const el of [this.renderer.domElement, this.labels.domElement]) {
      el.style.left = rect ? `${rect.left}px` : '';
      el.style.top = rect ? `${rect.top}px` : '';
    }
    this.resize();
  }

  resize() {
    const { width: w, height: h } = this.inset || { width: this.container.clientWidth, height: this.container.clientHeight };
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.redraw();
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Keep how long each frame takes, in this.frameLog. */
  measureFrames(on) {
    this.frameLog = on ? new FrameLog() : null;
  }

  /** The graphics card, as the browser names it. */
  get graphics() {
    const gl = this.renderer.getContext();
    const more = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /** Draw the next frame even if nothing seems to have changed. */
  redraw() {
    this.look = null;
  }

  /** always: also if it looks the same as what's there already. */
  render(always = true) {
    const now = performance.now();
    if (this.cameraTween) this.cameraTween(now);
    this.controls.update();
    this.updateClipping();
    this.onFrame(now);
    this.updateFocus();
    this.maybeRefitGround(now);
    if (this.hoverDirty && this.pointer && !this.drag) {
      this.hoverDirty = false;
      const { x, y } = this.pointer;
      const pick = this.pick(x, y);
      this.overHandle = this.holding || !!this.handle?.over(x, y, pick);
      if (this.overHandle) {
        this.tool?.hover(null);
        this.setHovered(null);
      } else if (this.tool) this.tool.hover(this.pointer.x, this.pointer.y);
      else this.setHovered(this.lineOr(pick, x, y));
    }
    this.updateCursor();
    this.tool?.update();
    this.handle?.follow?.();
    this.viewAxes?.update(this.camera);
    const camera = this.viewCamera;
    this.scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const look = lookOf(this.scene, camera, this.key);
    const same = look.all === this.look?.all && look.shadows === this.look.shadows;
    if (!same) {
      if (this.movedLast && this.lastDrawn) this.advice.add(now - this.movedAt, ...this.lastDrawn);
      if (this.slowFrames < 3) this.slowFrames = this.movedLast && now - this.movedAt > SLOW ? this.slowFrames + 1 : 0;
      this.movedAt = now;
    }
    this.movedLast = !same;
    const preview = now < this.previewUntil;
    if (!always && same && now - this.drawnAt < (this.slowFrames >= 3 ? REDRAW * 5 : REDRAW) && !this.previewDue && !(this.coarse && !preview && now - this.movedAt > STILL)) return;
    this.previewDue = false;
    this.look = look;
    this.drawnAt = now;
    this.coarse = !always && this.movingDetail < Infinity && (preview || (!same && this.slowFrames >= 3));
    if (look.shadows !== this.shadowsOf || (this.coarseShadows && !this.coarse)) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowsOf = look.shadows;
      this.coarseShadows = this.coarse;
    }
    let drawn;
    const draw = () => {
      this.renderer.render(this.scene, camera);
      drawn = { ...this.renderer.info.render };
      this.outline.draw(this.renderer, this.scene, camera, this.robots);
    };
    if (this.coarse) drawCoarse(this.scene, this.sceneSize / this.movingDetail, draw);
    else draw();
    this.labels.render(this.scene, camera);
    const { calls, triangles } = drawn;
    this.lastDrawn = [this.coarse ? this.movingDetail : Infinity, triangles];
    this.frameLog?.add({ at: now, ms: performance.now() - now, calls, triangles, coarse: this.coarse });
  }

  /** Show for a moment how it looks while moving on a computer that's too slow for all of it. */
  previewMoving() {
    this.previewUntil = performance.now() + 1500;
    this.previewDue = true;
  }

  /** Keep near/far proportional to the viewing distance (small robots and big maps). */
  updateClipping() {
    const dist = Math.max(this.camera.position.distanceTo(this.controls.target), 1e-4);
    const near = Math.max(dist / 2000, 1e-5);
    const far = Math.max(dist * 400, (this.sceneSize || 1) * 20, 50);
    if (Math.abs(near - this.camera.near) / this.camera.near > 0.05 || Math.abs(far - this.camera.far) / this.camera.far > 0.05) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }

  // ---- picking ----------------------------------------------------------------------------

  setRay(clientX, clientY) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.viewCamera);
  }

  /** @returns {{kind, name, robot, handle?, point, object} | null} */
  pick(clientX, clientY) {
    if (!this.robots.length) return null;
    this.setRay(clientX, clientY);
    let best = null;
    for (const robot of this.robots) {
      const p = this.pickRobot(robot);
      if (p && (!best || p.distance < best.distance)) best = p;
    }
    return best;
  }

  /** The line between two frames there, as its parent link. It's drawn over the meshes, so it wins over `pick`, unless that's a marker. */
  lineOr(pick, clientX, clientY) {
    if (!this.pickLines || (pick && pick.kind !== 'link')) return pick;
    this.setRay(clientX, clientY);
    let best = null;
    for (const robot of this.robots) {
      for (const j of robot.joints.values()) {
        const h = j.connection.hit(this.raycaster);
        if (h && (!best || h.distance < best.distance)) best = { kind: 'link', name: j.data.parent, robot, line: true, point: h.pointOnLine, object: h.object, distance: h.distance };
      }
    }
    return best ?? pick;
  }

  isCutOff(point) {
    return this.cuts.some((plane) => plane.distanceToPoint(point) < 0);
  }

  pickRobot(robot) {
    const shown = [];
    robot.root.traverseVisible((o) => o.isMesh && shown.push(o)); // loose lines and points in a file would be hit from a meter away
    const hits = this.raycaster.intersectObjects(shown, false);
    let visual = null;
    let collision = null;
    let marker = null;
    for (const h of hits) {
      const pick = pickOf(h.object);
      if (!pick) continue;
      if (pick.kind === 'link' && this.isCutOff(h.point)) continue;
      const res = { ...pick, robot, point: h.point.clone(), object: h.object, faceIndex: h.faceIndex, distance: h.distance };
      if (pick.kind !== 'link') marker = marker || res;
      else if (pick.collision) collision = collision || res;
      else visual = visual || res;
      if (visual && marker) break;
    }
    // Collision shapes are translucent overlays: they only win when nothing visual was hit.
    const mesh = visual || collision;
    // When the mesh is see-through, joints/frames inside it win the hover.
    if (marker && (!mesh || mesh === collision || robot.opacityOf(mesh.object) < 0.95 || marker.distance <= mesh.distance)) return marker;
    return mesh;
  }

  setHovered(pick) {
    const prev = this.hovered;
    this.hovered = pick;
    const same = prev && pick && prev.robot === pick.robot && prev.kind === pick.kind && prev.name === pick.name;
    if (!this.drag) {
      if (prev?.robot && prev.robot !== pick?.robot) {
        prev.robot.highlight(null);
        prev.robot.setActiveJoint(null);
      }
      pick?.robot?.highlight(pick);
      pick?.robot?.setActiveJoint(this.activeJointFor(pick));
    }
    this.updateCursor();
    if (!same || pick) this.onHover(pick, this.pointer?.x, this.pointer?.y);
  }

  /** Joint whose limits to feature while hovering `pick`. */
  activeJointFor(pick) {
    if (!pick?.robot) return null;
    if (pick.kind === 'joint') return pick.robot.joints.get(pick.name)?.limit ? pick.name : null;
    if (!this.hoverShowsJoint && !pick.robot.display?.joints) return null;
    return this.draggableJoint(pick, true);
  }

  draggableJoint(pick, ignoreLive = false) {
    const robot = pick?.robot;
    if (!robot || this.tool || !this.manualMode || (!ignoreLive && !this.canDrag(robot))) return null;
    if (pick.kind === 'joint') {
      const j = robot.joints.get(pick.name)?.data;
      return j && ['revolute', 'continuous', 'prismatic'].includes(j.type) ? pick.name : null;
    }
    if (pick.kind === 'link') return robot.findDriveJoint(pick.name);
    return null;
  }

  updateCursor() {
    const el = this.renderer.domElement;
    if (this.holding || this.overHandle) el.style.cursor = this.holding ? 'grabbing' : 'grab';
    else if (this.tool) el.style.cursor = 'crosshair';
    else if (this.drag) el.style.cursor = 'grabbing';
    else if (this.draggableJoint(this.hovered)) el.style.cursor = 'grab';
    else el.style.cursor = this.hovered ? 'pointer' : '';
  }

  // ---- pointer handling ------------------------------------------------------------------------

  handleDown(e) {
    if (e.target !== this.renderer.domElement) return;
    this.down = { x: e.clientX, y: e.clientY, t: performance.now(), button: e.button };
    this.controls.zoomSpeed = 1; // the wheel may have turned it around
    if (this.nav.drag && e.pointerType !== 'touch') {
      // OrbitControls, next to get this event, swaps orbit and pan while Ctrl or Shift is held: swapped here first.
      let action = dragAction(this.nav, e);
      if (e.ctrlKey || e.metaKey || e.shiftKey) action = { orbit: 'pan', pan: 'orbit' }[action] || action;
      const button = MOUSE[action] ?? null;
      this.controls.mouseButtons = { LEFT: button, MIDDLE: button, RIGHT: button };
      this.heldButtons = e.buttons;
    }
    // Any modifier (e.g. Alt) means "move the camera", even when starting on the robot.
    if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
    const pick = this.pick(e.clientX, e.clientY);
    if (this.handle?.over(e.clientX, e.clientY, pick)) {
      this.holding = true;
      this.controls.enabled = false;
      this.renderer.domElement.setPointerCapture(e.pointerId);
      this.handle.start(e.clientX, e.clientY);
      return;
    }
    const grabbed = this.lineOr(pick, e.clientX, e.clientY);
    const jointName = this.draggableJoint(grabbed);
    if (!jointName) return;

    // Start dragging a joint instead of orbiting.
    const robot = grabbed.robot;
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    const j = robot.joints.get(jointName);
    const { master, factor } = robot.resolveMimic(jointName);
    // Track the grabbed point in the moving frame so it follows the joint.
    robot.root.updateWorldMatrix(true, true);
    const grabLocal = j.motion.worldToLocal(grabbed.point.clone());
    this.drag = { robot, joint: jointName, master, factor, grabLocal, last: { x: e.clientX, y: e.clientY }, pick: grabbed };
    robot.highlight({ kind: 'joint', name: jointName });
    robot.setActiveJoint(jointName);
    this.updateCursor();
    this.onDragStart(robot, jointName);
  }

  /** Another button pressed or let go during a drag (FreeCAD: middle, then left too) comes as a move, not a pointerdown. */
  changeButtons(e) {
    if (!this.heldButtons || this.drag || e.buttons === this.heldButtons) return;
    this.heldButtons = e.buttons;
    const action = dragAction(this.nav, e);
    if (!action) return; // what it was doing goes on
    this.controls.mouseButtons.LEFT = MOUSE[action];
    // Private, but the only way to change what a drag does halfway (no keys passed: nothing to swap).
    this.controls._onMouseDown({ button: 0, clientX: e.clientX, clientY: e.clientY });
  }

  handleMove(e) {
    this.pointer = { x: e.clientX, y: e.clientY };
    this.changeButtons(e);
    if (this.holding) {
      if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) >= 4 || this.down.moved) { // less is a click
        this.down.moved = true;
        this.handle.move(e.clientX, e.clientY);
      }
      return;
    }
    if (this.drag) {
      this.dragTo(e.clientX, e.clientY);
      this.onHover({ kind: 'joint', name: this.drag.joint, robot: this.drag.robot, dragging: true }, e.clientX, e.clientY);
      return;
    }
    this.hoverDirty = true;
  }

  handleUp(e) {
    const down = this.down;
    this.down = null;
    this.heldButtons = 0;
    if (this.holding && e.type === 'pointercancel') this.handle.cancel?.();
    if (this.holding) this.letGo();
    if (this.drag) {
      const { joint, robot } = this.drag;
      this.drag = null;
      this.controls.enabled = true;
      robot.setActiveJoint(null);
      robot.highlight(null);
      this.hovered = null;
      this.hoverDirty = true;
      this.updateCursor();
      this.onDragEnd(robot, joint);
    }
    if (down && down.button === 0 && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) {
      if (this.tool) this.tool.click(e.clientX, e.clientY);
      else {
        const pick = this.pick(e.clientX, e.clientY);
        if (!this.handle?.click(e.clientX, e.clientY, pick)) this.onClick(this.lineOr(pick, e.clientX, e.clientY));
      }
    }
  }

  /** The joint a scroll over `pick` turns: a joint marker, or a link frame's own (parent) joint. */
  wheelJoint(pick) {
    if (pick?.kind === 'joint') return this.draggableJoint(pick);
    if (pick?.kind === 'frame' && pick.robot.model) {
      const jn = pick.robot.model.parentJoint.get(pick.name);
      return jn ? this.draggableJoint({ ...pick, kind: 'joint', name: jn }) : null;
    }
    return null;
  }

  /**
   * Scroll over a joint (marker or its frame) to move it, in steps of 2° (Shift: 0.2°), or
   * 1/50 of a prismatic joint's range (Shift: 1/500). Anywhere else the wheel zooms as usual.
   */
  handleWheel(e) {
    this.controls.zoomSpeed = this.nav.wheelBack && !e.ctrlKey ? -1 : 1; // Ctrl: a pinch, the same everywhere
    if (e.target !== this.renderer.domElement || this.drag || e.ctrlKey || e.metaKey) return; // Ctrl+wheel = pinch zoom
    const pick = this.pick(e.clientX, e.clientY);
    const name = this.wheelJoint(pick);
    if (!name) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const robot = pick.robot;
    const j = robot.joints.get(name);
    const { master, factor } = robot.resolveMimic(name);
    if (!j || !master) return;
    // Shift+wheel scrolls sideways in most browsers, so take whichever delta is set.
    const raw = e.deltaY || e.deltaX;
    const px = raw * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    const notches = Math.max(-5, Math.min(5, -px / 100)); // one wheel notch ~ 100 px; up = more
    const fine = e.shiftKey ? 0.1 : 1;
    let step;
    if (j.data.type === 'prismatic') {
      const { lower, upper } = j.data.limit || {};
      step = Number.isFinite(lower) && Number.isFinite(upper) && upper > lower ? (upper - lower) / 50 : 0.01;
    } else step = (2 * Math.PI) / 180;
    const current = robot.values.get(master) ?? 0;

    if (this.wheel?.robot !== robot || this.wheel?.joint !== name) {
      this.endWheel();
      this.wheel = { robot, joint: name };
      robot.setActiveJoint(name);
      this.onDragStart(robot, name);
    }
    clearTimeout(this.wheel.timer);
    this.wheel.timer = setTimeout(() => this.endWheel(), 700);
    this.onDragJoint(robot, master, current + (notches * step * fine) / factor);
  }

  endWheel() {
    if (!this.wheel) return;
    clearTimeout(this.wheel.timer);
    const { robot, joint } = this.wheel;
    this.wheel = null;
    this.hoverDirty = true;
    this.onDragEnd(robot, joint);
  }

  /**
   * Turn pointer motion into a joint value change.
   *  revolute/continuous: angle swept around the joint axis on the plane through the joint
   *    origin (falls back to a screen-space tangent when that plane is seen edge-on).
   *  prismatic: motion along the axis on a camera-facing plane containing the axis.
   * Each step is measured from the grabbed point's *current* position, so the grabbed
   * point tracks the cursor and clamping at limits never accumulates error.
   */
  dragTo(clientX, clientY) {
    const d = this.drag;
    const robot = d.robot;
    const j = robot.joints.get(d.joint);
    if (!j || !d.master || robot.disposed) return;
    robot.root.updateWorldMatrix(true, true);
    const origin = j.origin.getWorldPosition(new THREE.Vector3());
    const axis = j.axis.clone().transformDirection(j.origin.matrixWorld);
    const grab = j.motion.localToWorld(d.grabLocal.clone());
    this.setRay(clientX, clientY);
    const ray = this.raycaster.ray;
    let delta = 0;

    if (j.data.type === 'prismatic') {
      const n = ray.direction.clone().addScaledVector(axis, -ray.direction.dot(axis));
      if (n.lengthSq() < 1e-6) return;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), grab);
      const hit = ray.intersectPlane(plane, new THREE.Vector3());
      if (!hit) return;
      delta = hit.sub(grab).dot(axis);
    } else {
      const facing = Math.abs(ray.direction.dot(axis));
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis, origin);
      const hit = facing > 0.2 ? ray.intersectPlane(plane, new THREE.Vector3()) : null;
      const a = plane.projectPoint(grab, new THREE.Vector3()).sub(origin);
      if (hit && a.length() > 1e-6) {
        const b = hit.sub(origin);
        if (b.length() < 1e-6) return;
        delta = Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b));
      } else {
        // Edge-on: move along the screen-space direction the grabbed point travels when the joint turns.
        const tangent = axis.clone().cross(grab.clone().sub(origin));
        if (tangent.lengthSq() < 1e-12) return;
        const eps = 1e-3;
        const p0 = this.toScreen(grab);
        const p1 = this.toScreen(grab.clone().addScaledVector(tangent, eps));
        const s = { x: (p1.x - p0.x) / eps, y: (p1.y - p0.y) / eps }; // px per radian
        const s2 = s.x * s.x + s.y * s.y;
        if (s2 < 1) return;
        const m = { x: clientX - d.last.x, y: clientY - d.last.y };
        delta = (m.x * s.x + m.y * s.y) / s2;
      }
    }
    d.last = { x: clientX, y: clientY };
    if (!Number.isFinite(delta) || delta === 0) return;
    const current = robot.values.get(d.master) ?? 0;
    this.onDragJoint(robot, d.master, current + delta / d.factor);
  }

  /** Stop drawing and give the WebGL context back (browsers only allow about 16 at once). */
  dispose() {
    this.renderer.setAnimationLoop(null);
    this.listening.abort();
    this.outline.free();
    this.viewAxes?.dispose();
    this.resizeObserver.disconnect();
    clearTimeout(this.wheel?.timer);
    this.controls.dispose();
    // Cached meshes outlive this renderer, and would keep it in memory through their dispose listeners.
    this.scene.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [o.material].flat()) {
        if (!m) continue;
        for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
        m.dispose();
      }
    });
    this.scene.environment.dispose();
    this.key.shadow.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
  }

  /** How much of the world a pixel covers at `p`. */
  metersPerPixel(p) {
    const deep = this.camera.position.distanceTo(this.flat ? this.controls.target : p);
    return (2 * deep * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / this.renderer.domElement.clientHeight;
  }

  toScreen(p) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = p.clone().project(this.viewCamera);
    return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
  }
}

function pickOf(obj) {
  for (let o = obj; o; o = o.parent) if (o.userData.pick) return o.userData.pick;
  return null;
}

export function isShown(obj) {
  for (let o = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** Bounds of an object's meshes in the object's own frame. */
function localBounds(obj) {
  obj.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  const m = new THREE.Matrix4();
  obj.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    tmp.copy(o.geometry.boundingBox).applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld));
    box.union(tmp);
  });
  return box;
}

function boxEdges(b) {
  const { min: a, max: c } = b;
  const p = [
    [a.x, a.y, a.z], [c.x, a.y, a.z], [c.x, c.y, a.z], [a.x, c.y, a.z],
    [a.x, a.y, c.z], [c.x, a.y, c.z], [c.x, c.y, c.z], [a.x, c.y, c.z],
  ];
  const edges = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  const geo = new LineSegmentsGeometry();
  geo.setPositions(edges.flatMap((i) => p[i]));
  return geo;
}
