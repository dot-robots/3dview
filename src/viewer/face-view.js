// Looking square at a face: while this tool is on, a click on a face (or on one of the world's planes or axes) turns the
// camera to it. The face stays lit until the camera is there. onDone(): it is.
import * as THREE from 'three';
import { Picker } from './picker.js';

const SHOWN = 1200; // ms

export class FaceView extends Picker {
  constructor(viewer, { onDone = () => {} } = {}) {
    super(viewer, 'face-view');
    this.onDone = onDone;
    this.mode = 'face';
    this.shafts = false;
  }

  setEnabled(on) {
    clearTimeout(this.timer);
    super.setEnabled(on);
  }

  find(x, y) {
    const found = super.find(x, y);
    return ['face', 'world'].includes(found?.type) ? found : null;
  }

  add(f) {
    this.picks = [f];
    this.refresh();
    const { normal, b } = this.place(f);
    const dir = (normal || b).clone();
    const { camera } = this.viewer;
    if (f.world) this.viewer.lookFrom(dir.multiplyScalar(dir.dot(camera.position) < 0 ? -1 : 1));
    else {
      const target = new THREE.Box3().setFromPoints(f.triangles).getCenter(new THREE.Vector3()).applyMatrix4(this.view.links.get(f.link).obj.matrixWorld);
      // Some meshes have their faces inside out: it's the side that was clicked.
      this.viewer.lookFrom(dir.multiplyScalar(dir.dot(camera.position.clone().sub(target)) < 0 ? -1 : 1), target);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(this.onDone, SHOWN);
  }
}
