// A cut through the robot: everything on one side of a plane is left out, and what's cut is filled in.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { volumeOf } from './masses.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

const COLOR = 0x2f6fd0;
const SNAP = 10; // px

function shown(o) {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/**
 * onDrag(at): the plane was dragged to there. It snaps to where the links' frames are, and to the world's origin.
 * format(metres) writes a length on its label.
 */
export class SectionView {
  constructor(viewer, { onDrag = () => {}, format = (v) => `${(v * 1000).toFixed(1)} mm` } = {}) {
    Object.assign(this, { viewer, onDrag, format });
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
    this.sheet.visible = this.label.visible = false;
    viewer.scene.add(this.sheet, this.label);
  }

  /** axis: 'x'|'y'|'z'; at: metres along it; flip: leave out the lower side instead. null: no cut. */
  set(cut) {
    const was = this.on;
    this.on = !!cut;
    this.at = cut && { ...cut };
    this.sheet.visible = this.on;
    if (this.on !== was) this.viewer.setHandle(cut ? this : null);
    this.viewer.cut = cut ? this.plane : null; // what's cut off can't be clicked
    if (cut) {
      const { axis, at, flip } = cut;
      this.plane.normal.copy(AXES[axis]).multiplyScalar(flip ? 1 : -1);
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
    const over = !!hit && !(pick && pick.distance < hit.distance - this.viewer.metresPerPixel(hit.point));
    this.sheet.material.opacity = over ? 0.18 : 0.08;
    this.grabbed = over ? { point: hit.point, toward: Math.sign(ray.direction.dot(AXES[this.at.axis])) || 1 } : null;
    return over;
  }

  start(x, y) {
    Object.assign(this.grabbed, { x, y, at: this.at.at });
  }

  move(x, y) {
    const { viewer, grabbed } = this;
    const { axis } = this.at;
    viewer.setRay(x, y);
    const { ray } = viewer.raycaster;
    const n = ray.direction.clone().addScaledVector(AXES[axis], -ray.direction.dot(AXES[axis]));
    const scale = viewer.metresPerPixel(grabbed.point);
    let by;
    if (n.lengthSq() > 0.05) {
      const hit = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), grabbed.point), new THREE.Vector3());
      if (!hit) return;
      by = hit[axis] - grabbed.point[axis];
    } else by = (grabbed.y - y) * scale * grabbed.toward; // looking straight at it: up pushes it away
    const [lo, hi] = this.range(axis);
    let at = Math.min(hi, Math.max(lo, grabbed.at + by));

    let frame = null;
    for (const f of this.frames()) {
      const off = Math.abs(f.point[axis] - at);
      if (off < SNAP * scale && off < (frame?.off ?? Infinity)) frame = { ...f, off };
    }
    if (frame) at = frame.point[axis];
    this.label.visible = true;
    this.label.position.copy(frame ? frame.point : grabbed.point);
    this.label.position[axis] = at;
    this.label.element.firstChild.textContent = `${axis.toUpperCase()} ${this.format(at)}${frame ? ` · ${frame.name}` : ''}`;
    this.label.element.classList.toggle('is-snapped', !!frame);
    this.set({ ...this.at, at });
    this.onDrag(at);
  }

  end() {
    this.label.visible = false;
  }

  frames() {
    const links = [...(this.viewer.robot?.links || [])].map(([name, l]) => ({ name, point: new THREE.Vector3().setFromMatrixPosition(l.obj.matrixWorld) }));
    return [...links, { name: 'world', point: new THREE.Vector3() }];
  }

  /** From where to where the robot is along an axis. */
  range(axis) {
    const box = this.viewer.sceneBounds();
    return box.isEmpty() ? [-0.5, 0.5] : [box.min[axis], box.max[axis]];
  }

  /** Again for the meshes there are now: call it when they've loaded. */
  refresh() {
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
    const box = this.viewer.sceneBounds();
    if (box.isEmpty()) return;
    const center = this.plane.projectPoint(box.getCenter(new THREE.Vector3()), new THREE.Vector3());
    const turn = new THREE.Quaternion().setFromUnitVectors(AXES.z, this.plane.normal);
    const extent = box.getSize(new THREE.Vector3());
    const size = extent.length() * 2;
    const margin = extent.length() * 0.12;
    const { axis } = this.at;
    const [u, v] = { x: 'yz', y: 'zx', z: 'xy' }[axis];
    this.sheet.position.copy(center);
    this.sheet.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(AXES[u], AXES[v], AXES[axis]));
    this.sheet.scale.set(extent[u] + margin * 2, extent[v] + margin * 2, 1);
    for (const { mesh, back, front, cap } of this.parts) {
      back.visible = front.visible = cap.visible = shown(mesh);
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
