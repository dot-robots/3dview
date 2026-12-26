// A heat map of how tightly packed the triangles are, to see what makes a mesh slow to draw. They're counted in a grid
// around the mesh, and the graphics card looks each spot up in it: so the mesh stays as it is, and a big triangle beside
// a detailed hole is only hot at the hole.
import * as THREE from 'three';

export const HEAT_COLORS = ['#2b3a8c', '#2a9fb0', '#a6d854', '#fdb515', '#d7301f']; // few to many
const ACROSS = 96; // cells along the longest side of the robot
const cache = new WeakMap(); // geometry -> { key, grid }: a robot is made again at every edit
const HOT = 64; // triangles on a patch of one cell: when there are fewer everywhere, nothing gets the last color

/**
 * Triangles per patch of cell × cell, for every place in a grid around a mesh.
 * scale: [x, y, z] from the mesh's numbers to meters
 * @returns {{ values: Float32Array, size: number[], origin: number[], most: number }} origin: in cells
 */
export function densityOf(geometry, scale, cell) {
  const { index, attributes: { position } } = geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const f = scale.map((s) => Math.abs(s) / cell);
  const origin = min.toArray().map((v, i) => v * f[i] - 0.5);
  const size = max.toArray().map((v, i) => Math.ceil((v - min.getComponent(i)) * f[i]) + 2);
  const [nx, ny, nz] = size;
  const counts = new Float32Array(nx * ny * nz);
  const areas = new Float32Array(nx * ny * nz);
  const spread = (x, y, z, count, area) => {
    const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    for (let c = 0; c < 8; c++) {
      const [a, b, d] = [c & 1, (c >> 1) & 1, c >> 2];
      const w = (a ? x - i : 1 - x + i) * (b ? y - j : 1 - y + j) * (d ? z - k : 1 - z + k);
      const at = i + a + nx * (j + b + ny * (k + d));
      counts[at] += w * count;
      areas[at] += w * area;
    }
  };
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const [e1, e2] = [new THREE.Vector3(), new THREE.Vector3()];
  const corners = index?.count ?? position.count;
  for (let t = 0; t + 2 < corners; t += 3) {
    for (let i = 0; i < 3; i++) {
      const at = index ? index.getX(t + i) : t + i;
      p[i].set(position.getX(at) * f[0] - origin[0], position.getY(at) * f[1] - origin[1], position.getZ(at) * f[2] - origin[2]);
    }
    const [a, b, c] = p;
    const area = e1.subVectors(b, a).cross(e2.subVectors(c, a)).length() / 2;
    const longest = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
    // A big one counts for a bit everywhere it is.
    const parts = Math.max(1, Math.ceil(longest * 2) * Math.ceil((4 * area) / (longest || 1)));
    for (let i = 0; i < parts; i++) {
      let [u, v] = parts === 1 ? [1 / 3, 1 / 3] : [(0.5 + i * 0.7548776662466927) % 1, (0.5 + i * 0.5698402909980532) % 1];
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      const w = 1 - u - v;
      spread(a.x * w + b.x * u + c.x * v, a.y * w + b.y * u + c.y * v, a.z * w + b.z * u + c.z * v, 1 / parts, area / parts);
    }
  }
  let most = 0;
  // Over half a patch at least: a screw smaller than a cell isn't dense because it's small.
  for (let i = 0; i < counts.length; i++) most = Math.max(most, counts[i] /= Math.max(areas[i], 0.5));
  return { values: counts, size, origin, f, most };
}

function heatMaterial({ values, size, origin, f }, top, plain, keep) {
  const bytes = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) if (values[i] > 1) bytes[i] = Math.min(255, Math.round((255 * Math.log(values[i])) / Math.log(top)));
  const texture = new THREE.Data3DTexture(bytes, ...size);
  Object.assign(texture, { format: THREE.RedFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, unpackAlignment: 1, needsUpdate: true });
  const material = new THREE.MeshLambertMaterial({ side: plain.side, flatShading: !!plain.flatShading });
  const uniforms = {
    heat: { value: texture },
    heatScale: { value: new THREE.Vector3(...f) },
    heatOrigin: { value: new THREE.Vector3(...origin).subScalar(0.5) },
    heatSize: { value: new THREE.Vector3(...size) },
    heatKeep: { value: keep },
    heatColors: { value: HEAT_COLORS.map((c) => new THREE.Color(c)) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `uniform vec3 heatScale, heatOrigin, heatSize;\nvarying vec3 vHeat;\n${shader.vertexShader}`
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHeat = (position * heatScale - heatOrigin) / heatSize;');
    shader.fragmentShader = `uniform highp sampler3D heat;\nuniform vec3 heatColors[5], heatKeep;\nvarying vec3 vHeat;\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', `float hot = texture(heat, vHeat).r * 4.0;
        // Dots left out instead of see-through: what's behind shows right, whatever is drawn first.
        if ((hot < heatKeep.x * 4.0 || hot > heatKeep.y * 4.0) && fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= heatKeep.z) discard;
        diffuseColor.rgb = heatColors[0];
        for (int i = 1; i < 5; i++) diffuseColor.rgb = mix(diffuseColor.rgb, heatColors[i], clamp(hot - float(i - 1), 0.0, 1.0));`);
  };
  material.addEventListener('dispose', () => texture.dispose());
  return material;
}

/**
 * Heat maps in place of the materials of these meshes, all on one scale. length: of the longest side of it all, in meters.
 * @returns {{ low, high, keep(), remove() }} low, high: triangles per cm², where the first color ends and the last one begins.
 *   keep({ from, to, rest }): only these colors, 0 (the first) to 1 (the last), and how much is left of the others, 0 to 1
 */
export function showDensity(meshes, length) {
  const cell = (length || 1) / ACROSS;
  const grids = meshes.map((o) => {
    const scale = o.getWorldScale(new THREE.Vector3()).toArray();
    const key = [...scale, cell].map((s) => s.toPrecision(5)).join(' ');
    if (cache.get(o.geometry)?.key !== key) cache.set(o.geometry, { key, grid: densityOf(o.geometry, scale, cell) });
    return cache.get(o.geometry).grid;
  });
  const top = grids.reduce((most, g) => Math.max(most, g.most), HOT);
  const plain = meshes.map((o) => o.material);
  const kept = new THREE.Vector3(0, 1, 0);
  meshes.forEach((o, i) => (o.material = heatMaterial(grids[i], top, [plain[i]].flat()[0], kept)));
  const perCm2 = 1 / (cell * cell * 1e4);
  return {
    low: perCm2,
    high: top * perCm2,
    keep: ({ from, to, rest }) => void kept.set(from, to, rest),
    remove() {
      meshes.forEach((o, i) => {
        o.material.dispose();
        o.material = plain[i];
      });
    },
  };
}
