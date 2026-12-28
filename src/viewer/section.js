// Cuts through the robot: everything on one side of a plane is left out, and what's cut is filled in.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { faceOf } from './features.js';
import { contourOf, isInside } from './contour.js';
import { plainMaterials } from './density.js';
import { volumeOf } from './masses.js';
import { COLORS, onTop } from './picker.js';
import { isShown } from './viewer.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Which way a cut faces: 'x', 'y', 'z' or any [x, y, z]. */
const normalOf = (axis) => AXES[axis] ?? new THREE.Vector3(...axis);

const COLOR = 0x2f6fd0;
const SNAP = 10; // px

function setSide(material, side) {
  if (material.side !== side) Object.assign(material, { side, needsUpdate: true });
}

/** How far a box goes from its middle in a direction. */
function reachOf(box, direction) {
  const half = box.getSize(new THREE.Vector3()).divideScalar(2);
  return Math.abs(direction.x) * half.x + Math.abs(direction.y) * half.y + Math.abs(direction.z) * half.z;
}

/**
 * Clicking a face puts the active plane on it, and each plane can be dragged. onChange({ id, axis, at, flip }): that one was moved, and it's the active one now.
 * It snaps to where the links' frames are, and to the world's origin. format(meters) writes a length on its label.
 */
export class SectionView {
  constructor(viewer, { onChange = () => {}, format = (v) => `${(v * 1000).toFixed(1)} mm` } = {}) {
    Object.assign(this, { viewer, onChange, format });
    this.cuts = []; // { id, axis, at, flip, normal, plane, sheet, parts: [{ mesh, name, back, front, cap }] }, those that are on
    this.current = null;
    this.filled = null;
    this.colorful = false;
    this.meshes = []; // all that are cut
    this.looks = new Map(); // their materials -> the side those had
    this.group = new THREE.Group();
    this.group.name = 'section';
    viewer.scene.add(this.group);
    viewer.renderer.localClippingEnabled = true;

    const el = document.createElement('div');
    el.className = 'label3d label3d--section';
    el.appendChild(document.createElement('span'));
    this.label = new CSS2DObject(el);
    this.face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ ...onTop, color: COLORS.hover, opacity: 0.5, side: THREE.DoubleSide }));
    this.face.raycast = () => {};
    this.face.frustumCulled = false;
    this.face.renderOrder = 24;
    this.face.visible = this.label.visible = false;
    viewer.scene.add(this.face, this.label);
  }

  /** Only this cut, or null for none. */
  set(cut) {
    this.setAll(cut ? [{ id: 0, ...cut }] : []);
    this.active = 0;
  }

  /** [{ id, axis, at, flip, on }]. axis: 'x', 'y', 'z' or a unit vector [x, y, z]; at: meters along it; flip: leave out the lower side instead; on: false for one that isn't used now. */
  setAll(cuts) {
    const were = this.cuts;
    this.cuts = cuts.filter(({ on }) => on !== false).map(({ id, axis, at, flip }) => {
      const cut = were.find((c) => c.id === id) ?? { id, plane: new THREE.Plane(), sheet: this.newSheet(), parts: [] };
      return this.place(Object.assign(cut, { axis, at, flip: !!flip }));
    });
    for (const cut of were) if (!this.cuts.includes(cut)) this.drop(cut);
    this.face.visible = false;
    if (!were.length !== !this.cuts.length) this.viewer.setHandle(this.cuts.length ? this : null);
    this.viewer.cuts = this.cuts.map(({ plane }) => plane); // what's cut off can't be clicked
    this.active = this.current;
    if (were.length !== this.cuts.length || were.some((c, i) => c !== this.cuts[i])) this.refresh();
  }

  /** The id of the cut that a click on a face moves. null: the cuts stay as they are, without their planes to drag. */
  get active() {
    return this.current;
  }

  set active(id) {
    this.current = id;
    if (id === null) {
      if (this.viewer.holding && this.viewer.handle === this) this.viewer.letGo();
      this.face.visible = false;
    }
    for (const { id: own, sheet } of this.cuts) {
      sheet.visible = id !== null;
      sheet.children[0].material.opacity = own === id ? 1 : 0.4;
    }
  }

  /**
   * true: what's cut looks solid, also in meshes that aren't closed. false: nothing is filled, so you look into the mesh.
   * null, as it is at first: only closed meshes are filled.
   */
  get solid() {
    return this.filled;
  }

  set solid(on) {
    this.filled = on;
    this.refresh();
  }

  /** Whether each part's cut faces have a color of their own, as display.partColors gives the parts. */
  get partColors() {
    return this.colorful;
  }

  set partColors(on) {
    this.colorful = on;
  }

  place(cut) {
    const { axis, at, flip, plane } = cut;
    cut.normal = normalOf(axis);
    plane.normal.copy(cut.normal).multiplyScalar(flip ? 1 : -1);
    plane.constant = flip ? -at : at;
    return cut;
  }

  /** The plane itself, to drag. */
  newSheet() {
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      color: COLOR, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    const border = new THREE.LineSegments(new THREE.EdgesGeometry(sheet.geometry), new THREE.LineBasicMaterial({ color: COLOR, transparent: true }));
    sheet.add(border);
    sheet.renderOrder = border.renderOrder = 3;
    this.viewer.scene.add(sheet);
    return sheet;
  }

  drop({ sheet, parts }) {
    sheet.removeFromParent();
    for (const o of [sheet, sheet.children[0]]) {
      o.geometry.dispose();
      o.material.dispose();
    }
    this.empty(parts);
  }

  empty(parts) {
    for (const { back, front, cap } of parts) {
      this.group.remove(back, front, cap);
      back.geometry.dispose();
      cap.geometry.dispose();
      for (const o of [back, front, cap]) o.material.dispose();
    }
    parts.length = 0;
  }

  // ---- dragging it, called by the viewer ----

  /** Is a plane under the pointer, with nothing of the robot (`pick`) in front of it? */
  over(x, y, pick) {
    if (this.current === null) return false;
    this.viewer.setRay(x, y);
    const { ray } = this.viewer.raycaster;
    const [hit] = this.viewer.raycaster.intersectObjects(this.cuts.map(({ sheet }) => sheet), false);
    const over = !!hit && !(pick && pick.distance < hit.distance - this.viewer.metersPerPixel(hit.point));
    for (const { sheet } of this.cuts) sheet.material.opacity = over && sheet === hit.object ? 0.18 : 0.08;
    const cut = over && this.cuts.find(({ sheet }) => sheet === hit.object);
    this.grabbed = over ? { cut, point: hit.point, toward: Math.sign(ray.direction.dot(cut.normal)) || 1 } : null;
    this.showFace(!this.viewer.tool && this.cuts.some(({ id }) => id === this.current) && this.isFace(ray, pick) ? pick : null); // also through the plane: a click goes to the face, dragging moves the plane
    return over;
  }

  leave() {
    this.showFace(null);
  }

  /** Light up the face a click would put the active plane on. */
  showFace(pick) {
    this.face.visible = !!pick;
    if (!pick) return;
    this.face.geometry.dispose();
    this.lit = pick.object;
    this.face.geometry = new THREE.BufferGeometry().setFromPoints(faceOf(pick.object.geometry, pick.faceIndex));
  }

  /** Put the active plane on the face that was clicked. @returns false if this click isn't about that */
  click(x, y, pick) {
    const cut = this.cuts.find(({ id }) => id === this.current);
    if (!cut || pick?.kind !== 'link' || pick.faceIndex === undefined) return false;
    this.viewer.setRay(x, y);
    const { ray } = this.viewer.raycaster;
    if (!this.isFace(ray, pick)) return true; // the cut itself: it's there already
    const { index, attributes: { position } } = pick.object.geometry;
    const [a, b, c] = [0, 1, 2].map((i) => {
      const at = pick.faceIndex * 3 + i;
      return new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(at) : at).applyMatrix4(pick.object.matrixWorld);
    });
    const normal = b.sub(a).cross(c.sub(a)).normalize();
    if (!normal.lengthSq()) return true;
    if (normal.dot(ray.direction) > 0) normal.negate(); // toward the camera, so dragging it in cuts into the part
    const along = Object.keys(AXES).find((k) => Math.abs(normal[k]) > 1 - 1e-6);
    const axis = along || normal.toArray();
    this.moved(cut, { axis, at: normalOf(axis).dot(pick.point), flip: !!along && normal[along] < 0 });
    return true;
  }

  /** Is a face under the pointer, and not the filled cut in front of it? */
  isFace(ray, pick) {
    if (pick?.kind !== 'link' || pick.faceIndex === undefined) return false;
    return !this.cuts.some((cut) => {
      const at = ray.intersectPlane(cut.plane, new THREE.Vector3());
      return at && at.distanceTo(ray.origin) < pick.distance && !this.cuts.some((c) => c !== cut && c.plane.distanceToPoint(at) < 0) && this.isFilled(cut, at);
    });
  }

  /** Is this point of its plane inside a part, so on a filled cut? */
  isFilled({ parts }, point) {
    return parts.some(({ mesh, pieces, local }) => pieces.length && isShown(mesh) && isInside(pieces, local.normal, mesh.worldToLocal(point.clone())));
  }

  moved(cut, change) {
    this.face.visible = false;
    this.place(Object.assign(cut, change));
    const { id, axis, at, flip } = cut;
    this.onChange({ id, axis, at, flip });
  }

  start(x, y) {
    this.showFace(null);
    const { cut } = this.grabbed;
    const other = cut.id !== this.current;
    this.active = cut.id;
    Object.assign(this.grabbed, { x, y, at: cut.at });
    if (other) this.moved(cut, {});
  }

  move(x, y) {
    const { viewer, grabbed } = this;
    const { axis, normal } = grabbed.cut;
    viewer.setRay(x, y);
    const { ray } = viewer.raycaster;
    const n = ray.direction.clone().addScaledVector(normal, -ray.direction.dot(normal));
    const straight = Math.abs(viewer.camera.getWorldDirection(new THREE.Vector3()).dot(normal)) > 0.96; // within 16°: too little to go by on the screen
    const scale = viewer.metersPerPixel(grabbed.point);
    let by;
    if (!straight && n.lengthSq() > 1e-4) {
      const hit = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), grabbed.point), new THREE.Vector3());
      if (!hit) return;
      by = hit.sub(grabbed.point).dot(normal);
    } else by = (grabbed.y - y) * scale * grabbed.toward; // looking straight at it: up pushes it away
    const [lo, hi] = this.range(axis);
    let at = Math.min(hi, Math.max(lo, grabbed.at + by));

    let frame = null;
    for (const f of this.frames()) {
      const off = Math.abs(f.point.dot(normal) - at);
      if (off < SNAP * scale && off < (frame?.off ?? Infinity)) frame = { ...f, off };
    }
    if (frame) at = frame.point.dot(normal);
    this.label.visible = true;
    this.label.position.copy(frame ? frame.point : grabbed.point);
    this.label.position.addScaledVector(normal, at - this.label.position.dot(normal));
    this.label.element.firstChild.textContent = `${AXES[axis] ? `${axis.toUpperCase()} ` : ''}${this.format(at)}${frame ? ` · ${frame.name}` : ''}`;
    this.label.element.classList.toggle('is-snapped', !!frame);
    this.moved(grabbed.cut, { at });
  }

  end() {
    this.label.visible = false;
  }

  frames() {
    const links = [...(this.viewer.robot?.links || [])].map(([name, l]) => ({ name, point: new THREE.Vector3().setFromMatrixPosition(l.obj.matrixWorld) }));
    return [...links, { name: 'world', point: new THREE.Vector3() }];
  }

  /** Around what's shown. Every point of it counts, so it's only worked out again when something moved. */
  bounds() {
    const pose = this.viewer.robots.map((r) => [r.root.id, ...(r.values?.values() ?? []), ...r.root.matrixWorld.elements]).join();
    if (pose !== this.pose) Object.assign(this, { pose, box: this.viewer.sceneBounds() });
    return this.box;
  }

  /** From where to where the robot is along an axis. */
  range(axis) {
    const box = this.bounds();
    if (box.isEmpty()) return [-0.5, 0.5];
    const normal = normalOf(axis);
    const [middle, half] = [box.getCenter(new THREE.Vector3()).dot(normal), reachOf(box, normal)];
    return [middle - half, middle + half];
  }

  /** Again for the meshes there are now: call it when they've loaded. */
  refresh() {
    this.pose = null;
    for (const [m, side] of this.looks) {
      m.clippingPlanes = null;
      setSide(m, side);
    }
    this.looks.clear();
    this.meshes = [];
    for (const { parts } of this.cuts) this.empty(parts);
    this.view = this.viewer.robot;
    if (!this.cuts.length || !this.view) return;
    const planes = this.cuts.map(({ plane }) => plane);
    for (const [name, l] of this.view.links) {
      for (const root of [l.visual, l.collision]) {
        root.traverse((mesh) => {
          if (!mesh.isMesh) return;
          this.meshes.push(mesh);
          const closed = volumeOf(mesh.geometry) !== null;
          const own = plainMaterials(mesh);
          [mesh.material].flat().forEach((m, i) => {
            if (!this.looks.has(m)) this.looks.set(m, own[i].side); // a heat map made during a cut has the side of that
            Object.assign(m, { clippingPlanes: planes, clipShadows: true });
            // What can be looked into shows its inside, instead of what's behind the part.
            setSide(m, this.filled === false || (this.filled && !closed) ? THREE.DoubleSide : m.side);
          });
          if (this.filled === false || (!this.filled && !closed)) return; // no inside to fill
          for (const cut of this.cuts) cut.parts.push(this.fill(cut, mesh, name));
        });
      }
    }
  }

  /**
   * What fills a mesh's cut face. Triangles from one point to each piece of its outline cover the points inside
   * more often from one side than from the other: those are counted, and the plane is drawn where they differ.
   */
  fill(cut, mesh, name) {
    const count = (side, op) => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      side, colorWrite: false, depthWrite: false, depthTest: false,
      stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
    }));
    const back = count(THREE.BackSide, THREE.IncrementWrapStencilOp);
    const front = count(THREE.FrontSide, THREE.DecrementWrapStencilOp);
    front.geometry = back.geometry;
    const cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
      clippingPlanes: this.cuts.filter((c) => c !== cut).map(({ plane }) => plane),
    }));
    cap.onAfterRender = (renderer) => renderer.clearStencil();
    // One after the other, after the robot and before what's drawn on top of it.
    const order = 1 + (this.group.children.length / 3) * 1e-4;
    back.renderOrder = front.renderOrder = order;
    cap.renderOrder = order + 5e-5;
    for (const o of [back, front, cap]) {
      o.raycast = () => {};
      o.frustumCulled = o.visible = false;
    }
    back.matrixAutoUpdate = front.matrixAutoUpdate = false;
    this.group.add(back, front, cap);
    return { mesh, name, back, front, cap, pieces: [], local: new THREE.Plane(), geometry: null };
  }

  /** The outline of a part's cut face, if the plane is elsewhere in it than before. */
  trace(part, plane) {
    const { mesh, back, local } = part;
    const now = plane.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
    if (part.geometry === mesh.geometry && now.equals(local)) return;
    Object.assign(part, { geometry: mesh.geometry });
    local.copy(now);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    part.pieces = mesh.geometry.boundingBox.intersectsPlane(now) ? contourOf(mesh.geometry, now, this.filled) : [];
    const from = part.pieces[0]?.slice(0, 3);
    back.geometry.setAttribute('position', new THREE.Float32BufferAttribute(part.pieces.flatMap((p) => [...from, ...p]), 3));
  }

  /** Every frame. */
  update() {
    if (!this.cuts.length) return;
    // Another robot, or its parts got other materials.
    if (this.view !== this.viewer.robot || this.meshes.some((mesh) => [mesh.material].flat().some((m) => !this.looks.has(m)))) this.refresh();
    if (!this.view) return;
    this.view.root.updateWorldMatrix(true, true);
    if (this.face.visible) this.lit.matrixWorld.decompose(this.face.position, this.face.quaternion, this.face.scale);
    const box = this.bounds();
    if (box.isEmpty()) return;
    const extent = box.getSize(new THREE.Vector3());
    const size = extent.length() * 2;
    const margin = extent.length() * 0.12;
    const colors = this.colorful ? this.view.partColors : null;
    for (const { plane, normal, sheet, parts } of this.cuts) {
      const center = plane.projectPoint(box.getCenter(new THREE.Vector3()), new THREE.Vector3());
      const turn = new THREE.Quaternion().setFromUnitVectors(AXES.z, plane.normal);
      // Level with the ground if it can be.
      const u = new THREE.Vector3().crossVectors(Math.abs(normal.z) > 0.999 ? AXES.y : AXES.z, normal).normalize();
      const v = new THREE.Vector3().crossVectors(normal, u);
      sheet.position.copy(center);
      sheet.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, normal));
      sheet.scale.set((reachOf(box, u) + margin) * 2, (reachOf(box, v) + margin) * 2, 1);
      for (const part of parts) {
        const { mesh, name, back, front, cap } = part;
        const shown = isShown(mesh);
        if (shown) this.trace(part, plane);
        back.visible = front.visible = cap.visible = shown && part.pieces.length > 0;
        if (!cap.visible) continue;
        for (const o of [back, front]) {
          o.matrix.copy(mesh.matrixWorld);
          o.matrixWorldNeedsUpdate = true;
        }
        cap.position.copy(center);
        cap.quaternion.copy(turn);
        cap.scale.setScalar(size);
        const [m] = [mesh.material].flat();
        if (colors?.has(name)) cap.material.color.set(colors.get(name));
        else if (m.color) cap.material.color.copy(m.color).multiplyScalar(0.82); // a little darker than the outside
      }
    }
  }
}
