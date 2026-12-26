// A cut through the robot: everything on one side of a plane is left out, and what's cut is filled in.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { faceOf } from './features.js';
import { volumeOf } from './masses.js';
import { COLORS, onTop } from './picker.js';
import { isShown } from './viewer.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Which way a cut faces: 'x', 'y', 'z' or any [x, y, z]. */
const normalOf = (axis) => AXES[axis] ?? new THREE.Vector3(...axis);

const COLOR = 0x2f6fd0;
const SNAP = 10; // px

/** How far a box goes from its middle in a direction. */
function reachOf(box, direction) {
  const half = box.getSize(new THREE.Vector3()).divideScalar(2);
  return Math.abs(direction.x) * half.x + Math.abs(direction.y) * half.y + Math.abs(direction.z) * half.z;
}

/**
 * Clicking a face puts the plane on it, and the plane can be dragged. onChange({ axis, at, flip }): it was. It snaps to where the links' frames are, and to the world's origin.
 * format(meters) writes a length on its label.
 */
export class SectionView {
  constructor(viewer, { onChange = () => {}, format = (v) => `${(v * 1000).toFixed(1)} mm` } = {}) {
    Object.assign(this, { viewer, onChange, format });
    this.plane = new THREE.Plane();
    this.on = false;
    this.parts = []; // { mesh, back, front, cap }
    this.group = new THREE.Group();
    this.group.name = 'section';
    viewer.scene.add(this.group);
    viewer.renderer.localClippingEnabled = true;

    // The plane itself, to drag.
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      color: COLOR, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    const border = new THREE.LineSegments(new THREE.EdgesGeometry(this.sheet.geometry), new THREE.LineBasicMaterial({ color: COLOR }));
    this.sheet.add(border);
    this.sheet.renderOrder = border.renderOrder = 3;
    const el = document.createElement('div');
    el.className = 'label3d label3d--section';
    el.appendChild(document.createElement('span'));
    this.label = new CSS2DObject(el);
    this.face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ ...onTop, color: COLORS.hover, opacity: 0.5, side: THREE.DoubleSide }));
    this.face.raycast = () => {};
    this.face.frustumCulled = false;
    this.face.renderOrder = 24;
    this.face.visible = false;
    viewer.scene.add(this.face);
    this.sheet.visible = this.label.visible = false;
    viewer.scene.add(this.sheet, this.label);
  }

  /** axis: 'x', 'y', 'z' or a unit vector [x, y, z]; at: meters along it; flip: leave out the lower side instead. null: no cut. */
  set(cut) {
    const was = this.on;
    this.on = !!cut;
    this.at = cut && { ...cut };
    this.normal = cut && normalOf(cut.axis);
    this.sheet.visible = this.on;
    this.face.visible = false;
    if (this.on !== was) this.viewer.setHandle(cut ? this : null);
    this.viewer.cut = cut ? this.plane : null; // what's cut off can't be clicked
    if (cut) {
      const { at, flip } = cut;
      this.plane.normal.copy(this.normal).multiplyScalar(flip ? 1 : -1);
      this.plane.constant = flip ? -at : at;
    }
    if (this.on !== was) this.refresh();
  }

  // ---- dragging it, called by the viewer ----

  /** Is the plane under the pointer, with nothing of the robot (`pick`) in front of it? */
  over(x, y, pick) {
    this.viewer.setRay(x, y);
    const { ray } = this.viewer.raycaster;
    const [hit] = this.viewer.raycaster.intersectObject(this.sheet, false);
    const over = !!hit && !(pick && pick.distance < hit.distance - this.viewer.metersPerPixel(hit.point));
    this.sheet.material.opacity = over ? 0.18 : 0.08;
    this.grabbed = over ? { point: hit.point, toward: Math.sign(ray.direction.dot(this.normal)) || 1 } : null;
    this.showFace(!this.viewer.tool && this.isFace(ray, pick) ? pick : null); // also through the plane: a click goes to the face, dragging moves the plane
    return over;
  }

  leave() {
    this.showFace(null);
  }

  /** Light up the face a click would put the plane on. */
  showFace(pick) {
    this.face.visible = !!pick;
    if (!pick) return;
    this.face.geometry.dispose();
    this.lit = pick.object;
    this.face.geometry = new THREE.BufferGeometry().setFromPoints(faceOf(pick.object.geometry, pick.faceIndex));
  }

  /** Put the plane on the face that was clicked. @returns false if this click isn't about that */
  click(x, y, pick) {
    if (pick?.kind !== 'link' || pick.faceIndex === undefined) return false;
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
    this.set({ axis, at: normalOf(axis).dot(pick.point), flip: !!along && normal[along] < 0 });
    this.onChange(this.at);
    return true;
  }

  /** Is a face under the pointer, and not the filled cut in front of it? */
  isFace(ray, pick) {
    if (pick?.kind !== 'link' || pick.faceIndex === undefined) return false;
    const cutAt = ray.intersectPlane(this.plane, new THREE.Vector3());
    return !(cutAt && cutAt.distanceTo(ray.origin) < pick.distance && this.isFilled(cutAt, ray));
  }

  /** Is this point of the plane inside a part, so on a filled cut? */
  isFilled(point, ray) {
    const far = point.distanceTo(ray.origin);
    const hits = (from, direction, mesh) => {
      const caster = new THREE.Raycaster(from, direction, 0, far);
      return caster.intersectObject(mesh, false).length;
    };
    const back = ray.direction.clone().negate();
    return this.parts.some(({ mesh }) => {
      if (!isShown(mesh)) return false;
      const entered = hits(ray.origin, ray.direction, mesh);
      // Rays only meet the side that's drawn, so going back counts the ways out.
      return [mesh.material].flat()[0].side === THREE.DoubleSide ? entered % 2 === 1 : entered > hits(point, back, mesh);
    });
  }

  start(x, y) {
    this.showFace(null);
    Object.assign(this.grabbed, { x, y, at: this.at.at });
  }

  move(x, y) {
    const { viewer, grabbed, normal } = this;
    const { axis } = this.at;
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
    this.set({ ...this.at, at });
    this.onChange(this.at);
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
    for (const { mesh, back, front, cap } of this.parts) {
      for (const m of [mesh.material].flat()) m.clippingPlanes = null;
      for (const o of [back, front, cap]) o.material.dispose();
      cap.geometry.dispose();
    }
    this.group.clear();
    this.parts = [];
    this.view = this.viewer.robot;
    if (!this.on || !this.view) return;
    const planes = [this.plane];
    for (const l of this.view.links.values()) {
      for (const root of [l.visual, l.collision]) {
        root.traverse((mesh) => {
          if (!mesh.isMesh) return;
          for (const m of [mesh.material].flat()) Object.assign(m, { clippingPlanes: planes, clipShadows: true });
          if (volumeOf(mesh.geometry) === null) return; // not closed, so there's no inside to fill
          // Where more back sides than front sides are left, the plane is inside the mesh.
          const count = (side, op) => {
            const o = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({
              side, clippingPlanes: planes, colorWrite: false, depthWrite: false, depthTest: false,
              stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
            }));
            o.matrixAutoUpdate = false;
            return o;
          };
          const back = count(THREE.BackSide, THREE.IncrementWrapStencilOp);
          const front = count(THREE.FrontSide, THREE.DecrementWrapStencilOp);
          const cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
            side: THREE.DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
            stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
          }));
          cap.onAfterRender = (renderer) => renderer.clearStencil();
          // One mesh after the other, after the robot and before what's drawn on top of it.
          const order = 1 + this.parts.length * 1e-4;
          back.renderOrder = front.renderOrder = order;
          cap.renderOrder = order + 5e-5;
          for (const o of [back, front, cap]) {
            o.raycast = () => {};
            o.frustumCulled = false;
          }
          this.group.add(back, front, cap);
          this.parts.push({ mesh, back, front, cap });
        });
      }
    }
  }

  /** Every frame. */
  update() {
    if (!this.on) return;
    // Another robot, or its parts got other materials.
    if (this.view !== this.viewer.robot || this.parts.some(({ mesh }) => [mesh.material].flat()[0].clippingPlanes?.[0] !== this.plane)) this.refresh();
    if (!this.view) return;
    this.view.root.updateWorldMatrix(true, true);
    if (this.face.visible) this.lit.matrixWorld.decompose(this.face.position, this.face.quaternion, this.face.scale);
    const box = this.bounds();
    if (box.isEmpty()) return;
    const center = this.plane.projectPoint(box.getCenter(new THREE.Vector3()), new THREE.Vector3());
    const turn = new THREE.Quaternion().setFromUnitVectors(AXES.z, this.plane.normal);
    const extent = box.getSize(new THREE.Vector3());
    const size = extent.length() * 2;
    const margin = extent.length() * 0.12;
    // Level with the ground if it can be.
    const u = new THREE.Vector3().crossVectors(Math.abs(this.normal.z) > 0.999 ? AXES.y : AXES.z, this.normal).normalize();
    const v = new THREE.Vector3().crossVectors(this.normal, u);
    this.sheet.position.copy(center);
    this.sheet.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, this.normal));
    this.sheet.scale.set((reachOf(box, u) + margin) * 2, (reachOf(box, v) + margin) * 2, 1);
    for (const { mesh, back, front, cap } of this.parts) {
      back.visible = front.visible = cap.visible = isShown(mesh);
      if (!cap.visible) continue;
      for (const o of [back, front]) {
        o.matrix.copy(mesh.matrixWorld);
        o.matrixWorldNeedsUpdate = true;
      }
      cap.position.copy(center);
      cap.quaternion.copy(turn);
      cap.scale.setScalar(size);
      const [m] = [mesh.material].flat();
      if (m.color) cap.material.color.copy(m.color).multiplyScalar(0.82); // a little darker than the outside
    }
  }
}
