// Finding out what a face is made of: while this tool is on, the faces with the material under the pointer have a light
// line around them, and a click on them picks it.
import { plainMaterials } from './density.js';
import { isVisualMesh } from './robot.js';

export class MaterialPick {
  /** onPick({ robot, link, index, mesh, material }), index: which of the link's visuals it is; or onPick(null) for a click beside everything */
  constructor(viewer, { onPick = () => {} } = {}) {
    Object.assign(this, { viewer, onPick });
    this.picks = []; // the last one that was clicked
    this.replacing = null; // as the other tools have
  }

  setEnabled(on) {
    if (on) this.viewer.setTool(this);
    else if (this.viewer.tool === this) this.viewer.setTool(null);
    if (!on) this.clear();
  }

  clear() {
    this.picks = [];
    this.light(null);
  }

  light(found) {
    if (found?.mesh === this.lit?.mesh && found?.material === this.lit?.material) return;
    this.lit = found;
    this.viewer.setHint(found && [{ mesh: found.mesh, materials: new Set([found.material]) }]);
  }

  // ---- called by the viewer ----

  hover(x, y) {
    this.light(x === null ? null : this.find(x, y));
  }

  click(x, y) {
    const found = this.find(x, y);
    this.picks = found ? [found] : [];
    this.onPick(found);
  }

  update() {}

  /** The visual shape there, also behind a joint's marker or a collision shape. */
  find(x, y) {
    const { viewer } = this;
    viewer.setRay(x, y);
    const { raycaster } = viewer;
    let best = null;
    for (const robot of viewer.robots) {
      const meshes = [];
      robot.root.traverseVisible((o) => o.isMesh && isVisualMesh(o) && meshes.push(o));
      const hit = raycaster.intersectObjects(meshes, false).find((h) => !(viewer.cut?.distanceToPoint(h.point) < 0));
      if (hit && (!best || hit.distance < best.hit.distance)) best = { robot, hit };
    }
    if (!best) return null;
    const { robot, hit } = best;
    // The filled cut of a section is in front of it.
    if (viewer.handle?.isFace?.(raycaster.ray, { kind: 'link', ...hit }) === false) return null;
    const mesh = hit.object;
    const materials = plainMaterials(mesh);
    const group = materials.length > 1 && mesh.geometry.groups.find(({ start, count }) => hit.faceIndex * 3 >= start && hit.faceIndex * 3 < start + count);
    let shape = mesh;
    while (!shape.parent.userData.pick) shape = shape.parent;
    return { robot, link: shape.parent.userData.pick.name, index: shape.parent.children.indexOf(shape), mesh, material: materials[group ? group.materialIndex : 0] };
  }
}
