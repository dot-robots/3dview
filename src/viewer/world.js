// The world's axes and planes in the 3D view, faint until they're pointed at or picked (see Picker).
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

const v = (...p) => new THREE.Vector3(...p);
const plane = (...normal) => ({ type: 'face', world: true, at: v(), normal: v(...normal) });
const axis = (...b) => ({ type: 'cylinder', world: true, at: v(), a: v(), b: v(...b) });
/** The world's own planes and axes, which can be picked too (see Picker.pickWorld). */
export const WORLD = { x: axis(1, 0, 0), y: axis(0, 1, 0), z: axis(0, 0, 1), xy: plane(0, 0, 1), xz: plane(0, 1, 0), yz: plane(1, 0, 0) };

const COLORS = { x: 0xd63333, y: 0x2a9d4a, z: 0x2f6fd0, xy: 0x2f6fd0, xz: 0x2a9d4a, yz: 0xd63333 }; // a plane has the color of the axis it's square to

/** The key in WORLD of what a ray points at: an axis within reach(point) of it, or else the nearest plane. They go out to `size`. */
export function worldAt(ray, size, reach) {
  let best = null;
  const [onRay, onAxis] = [v(), v()];
  for (const id of ['x', 'y', 'z']) {
    const end = WORLD[id].b.clone().multiplyScalar(size);
    const d = Math.sqrt(ray.distanceSqToSegment(end.clone().negate(), end, onRay, onAxis)) / reach(onAxis);
    if (d < (best?.d ?? 1)) best = { d, id };
  }
  if (best) return best.id;
  for (const id of ['xy', 'xz', 'yz']) {
    const { normal } = WORLD[id];
    if (Math.abs(ray.direction.dot(normal)) < 0.03) continue; // seen from its side
    const p = ray.intersectPlane(new THREE.Plane(normal), v());
    if (!p || Math.max(...p.toArray().map(Math.abs)) > size) continue;
    const d = p.distanceTo(ray.origin);
    if (d < (best?.d ?? Infinity)) best = { d, id };
  }
  return best?.id ?? null;
}

export class WorldGuides extends THREE.Group {
  constructor() {
    super();
    this.visible = false;
    this.shapes = Object.entries(WORLD).map(([id, { normal, b }]) => {
      const color = COLORS[id];
      const o = normal
        ? new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }))
        : new Line2(new LineGeometry().setPositions([...b.clone().negate(), ...b]), new LineMaterial({ color, transparent: true, depthWrite: false }));
      if (normal) o.quaternion.setFromUnitVectors(v(0, 0, 1), normal);
      o.name = id;
      o.raycast = () => {};
      o.renderOrder = normal ? 20 : 21;
      this.add(o);
      return o;
    });
  }

  /** offered: they can be picked now. bright: the keys of the ones that are pointed at or picked, which show anyway. */
  show(size, offered, bright) {
    this.visible = offered || bright.length > 0;
    this.scale.setScalar(size);
    for (const o of this.shapes) {
      const on = bright.includes(o.name);
      o.visible = offered || on;
      o.material.opacity = o.isLine2 ? (on ? 1 : 0.4) : on ? 0.35 : 0.06;
      if (o.isLine2) o.material.linewidth = on ? 5 : 2;
    }
  }
}
