import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { cellsFor, densityOf, setMaxTexture3D, showDensity } from '../src/viewer/density.js';
import { faceOf } from '../src/viewer/features.js';

/** Triangles per patch at a place, in the mesh's numbers. */
const at = ({ values, size, origin, f }, p) => {
  const [i, j, k] = p.map((v, n) => Math.round(v * f[n] - origin[n]));
  return values[i + size[0] * (j + size[1] * k)];
};

test('triangles are counted where they are, and a big one everywhere it is', () => {
  const plane = new THREE.PlaneGeometry(1, 1, 100, 100); // 20,000 triangles on 1 m²
  const d = densityOf(plane, [1, 1, 1], 0.05);
  const each = 20000 * 0.05 ** 2;
  assert.ok(Math.abs(at(d, [0, 0, 0]) / each - 1) < 0.15, `${at(d, [0, 0, 0])} is not ${each}`);
  const mm = densityOf(new THREE.PlaneGeometry(1000, 1000, 100, 100), [0.001, 0.001, 0.001], 0.05);
  assert.ok(Math.abs(at(mm, [0, 0, 0]) / each - 1) < 0.15);
  const two = densityOf(new THREE.PlaneGeometry(1, 1), [1, 1, 1], 0.05);
  assert.ok([[0, 0, 0], [0.3, 0.3, 0], [-0.4, 0.2, 0]].every((p) => at(two, p) > 0 && at(two, p) < 0.02));
});

test('the colors mean the same at every resolution', () => {
  const sheet = new THREE.PlaneGeometry(1, 1, 300, 300); // 180,000 triangles on 1 m²: 18 per cm²
  const heatAt = (cells) => {
    const mesh = new THREE.Mesh(sheet, new THREE.MeshStandardMaterial());
    const heat = showDensity([mesh], 1, cells);
    const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' };
    mesh.material.onBeforeCompile(shader);
    const { data, width, height } = shader.uniforms.heat.value.image;
    return { ...heat, middle: data[Math.floor(width / 2) + width * Math.floor(height / 2)] };
  };
  setMaxTexture3D(2048);
  const [coarse, fine] = [96, 384].map(heatAt);
  assert.deepEqual([coarse.cells, fine.cells], [96, 384]);
  assert.ok(Math.abs(coarse.low / fine.low - 1) < 1e-9 && Math.abs(coarse.high / fine.high - 1) < 1e-9);
  assert.ok(coarse.middle > 100 && Math.abs(coarse.middle - fine.middle) < 12, `${coarse.middle} and ${fine.middle}`);
});

test('grids that would be too big get bigger cells', () => {
  const cube = { geometry: new THREE.BoxGeometry(1, 1, 1), scale: [1, 1, 1] };
  const sheet = { geometry: new THREE.PlaneGeometry(1, 1), scale: [1, 1, 1] };
  setMaxTexture3D(2048);
  const one = cellsFor([cube], 1, 384);
  assert.ok(one > 230 && (one + 2) ** 3 <= 16e6, `${one}`);
  const four = cellsFor([cube, cube, cube, cube], 1, 384);
  assert.ok(four > 145 && 4 * (four + 2) ** 3 <= 16e6, `${four}`);
  assert.equal(cellsFor([sheet], 1, 384), 384);
  setMaxTexture3D(256);
  assert.ok(cellsFor([sheet], 1, 384) <= 254);
});

test('a small part is not dense because it is small', () => {
  assert.ok(densityOf(new THREE.BoxGeometry(0.001, 0.001, 0.001), [1, 1, 1], 0.05).most <= 24);
});

test('whole flat faces: on a ball, a turned pipe, in a very big mesh, and one triangle', () => {
  const box = new THREE.BoxGeometry(1, 1, 1, 200, 200, 200); // 480,000 triangles: too many to sort out
  assert.equal(faceOf(box, 5).length / 3, 80000);
  assert.equal(faceOf(box, 5, false).length / 3, 1);
  assert.equal(faceOf(new THREE.BoxGeometry(1, 1, 1, 3, 3, 3), 0).length / 3, 18);
  assert.equal(faceOf(new THREE.CylinderGeometry(1, 1, 2, 24, 4), 0).length / 3, 8); // its strip from end to end
  assert.equal(faceOf(new THREE.SphereGeometry(1, 24, 16), 100).length / 3, 2);
});
