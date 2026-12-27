// A heat map of how tightly packed the triangles are, to see what makes a mesh slow to draw. They're counted in a grid
// around the mesh, and the graphics card looks each spot up in it: so the mesh stays as it is, and a big triangle beside
// a detailed hole is only hot at the hole.
import * as THREE from 'three';

export const HEAT_COLORS = ['#2b3a8c', '#2a9fb0', '#a6d854', '#fdb515', '#d7301f']; // few to many
const SCALE = 96; // the colors are about patches of the longest side / 96, whatever the resolution
const MOST_CELLS = 16e6; // of all grids together: 9 bytes each while they're made
const cache = new WeakMap(); // geometry -> { key, grid, most }: a robot is made again at every edit
const plainOf = new WeakMap(); // mesh -> its own material(s), while it has a heat map's
const HOT = 64; // triangles on a patch: when there are fewer everywhere, nothing gets the last color

let maxSide = 256; // what every graphics card can do
export function setMaxTexture3D(size) {
  maxSide = size;
}

/** The materials of a mesh, also while a heat map is in their place. */
export const plainMaterials = (mesh) => [plainOf.get(mesh) ?? mesh.material].flat();

/** Cells in each direction for a grid around a mesh. */
function gridSize(geometry, scale, cell) {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  return max.toArray().map((v, i) => Math.ceil(((v - min.getComponent(i)) * Math.abs(scale[i])) / cell) + 2);
}

/** The resolution to use: `cells` along `length`, or fewer if the grids get too big. sized: [{ geometry, scale }] */
export function cellsFor(sized, length, cells) {
  const fits = () => {
    const sizes = sized.map(({ geometry, scale }) => gridSize(geometry, scale, length / cells));
    return sizes.every((s) => Math.max(...s) <= maxSide) && sizes.reduce((sum, [x, y, z]) => sum + x * y * z, 0) <= MOST_CELLS;
  };
  while (cells > 1 && !fits()) cells = Math.floor(cells * 0.98);
  return cells;
}

/**
 * Triangles per patch of cell × cell, for every place in a grid around a mesh.
 * scale: [x, y, z] from the mesh's numbers to meters
 * @returns {{ values: Float32Array, size: number[], origin: number[], most: number }} origin: in cells
 */
export function densityOf(geometry, scale, cell) {
  const { index, attributes: { position } } = geometry;
  const size = gridSize(geometry, scale, cell);
  const { min } = geometry.boundingBox;
  const f = scale.map((s) => Math.abs(s) / cell);
  const origin = min.toArray().map((v, i) => v * f[i] - 0.5);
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

/** patch: how many cells' worth of surface the numbers of the colors are about */
function heatMaterial({ values, size, origin, f }, patch, top, plain, keep) {
  const bytes = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) if (values[i] * patch > 1) bytes[i] = Math.min(255, Math.round((255 * Math.log(values[i] * patch)) / Math.log(top)));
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
 * wanted: cells along that side.
 * @returns {{ cells, wanted, low, high, keep(), remove() }} cells: how many it became, see cellsFor. low, high: triangles per cm², where the first color ends and the last one begins.
 *   keep({ from, to, rest }): only these colors, 0 (the first) to 1 (the last), and how much is left of the others, 0 to 1
 */
export function showDensity(meshes, length, wanted) {
  length ||= 1;
  const sized = meshes.map((o) => ({ geometry: o.geometry, scale: o.getWorldScale(new THREE.Vector3()).toArray() }));
  const cells = cellsFor(sized, length, wanted);
  const [cell, patch] = [length / cells, length / SCALE];
  const grids = sized.map(({ geometry, scale }) => {
    const key = [...scale, cell].map((s) => s.toPrecision(5)).join(' ');
    if (cache.get(geometry)?.key !== key) {
      const grid = densityOf(geometry, scale, cell);
      // Smaller cells find higher peaks: the top of the scale comes from patches, so it's the same at every resolution.
      cache.set(geometry, { key, grid, most: cells === SCALE ? grid.most : densityOf(geometry, scale, patch).most });
    }
    return cache.get(geometry);
  });
  const top = grids.reduce((most, g) => Math.max(most, g.most), HOT);
  const plain = meshes.map((o) => o.material);
  const kept = new THREE.Vector3(0, 1, 0);
  meshes.forEach((o, i) => {
    plainOf.set(o, plain[i]);
    o.material = heatMaterial(grids[i].grid, (cells / SCALE) ** 2, top, [plain[i]].flat()[0], kept);
  });
  const perCm2 = 1 / (patch * patch * 1e4);
  return {
    cells,
    wanted,
    low: perCm2,
    high: top * perCm2,
    keep: ({ from, to, rest }) => void kept.set(from, to, rest),
    remove() {
      meshes.forEach((o, i) => {
        o.material.dispose();
        o.material = plain[i];
        plainOf.delete(o);
      });
    },
  };
}
