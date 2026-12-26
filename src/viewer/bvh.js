// Search trees for finding what's under the pointer quickly in meshes with many triangles.
import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

const MANY = 2000; // triangles: with fewer, testing them all is as quick
const trees = new WeakMap();
const sphere = new THREE.Sphere();

/** The search tree of a geometry, made when it's first needed. The geometry stays as it is. */
export function treeOf(geometry) {
  if (!trees.has(geometry)) trees.set(geometry, new MeshBVH(geometry, { indirect: true }));
  return trees.get(geometry);
}

const plainRaycast = THREE.Mesh.prototype.raycast;
THREE.Mesh.prototype.raycast = function raycast(raycaster, hits) {
  const { geometry } = this;
  const count = geometry.index?.count ?? geometry.attributes.position?.count ?? 0;
  if (count < MANY * 3 || this.isSkinnedMesh || geometry.morphAttributes.position) return plainRaycast.call(this, raycaster, hits);
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  if (!raycaster.ray.intersectsSphere(sphere.copy(geometry.boundingSphere).applyMatrix4(this.matrixWorld))) return;
  geometry.boundsTree ??= treeOf(geometry);
  acceleratedRaycast.call(this, raycaster, hits);
};
