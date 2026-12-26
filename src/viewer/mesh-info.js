// What a robot's mesh files hold, as far as it matters for how quickly they load and draw.

const sizeOf = (a) => (a.data ?? a).array.byteLength;

/** A loaded mesh (MeshLibrary's entry.value): { triangles, corners, pieces (each is drawn separately), memory, textures: [{ width, height }] }. */
export function meshInfo({ geometry, object }) {
  const info = { triangles: 0, corners: 0, pieces: 0, memory: 0, textures: [] };
  const seen = new Set();
  const add = (g, material) => {
    const { index, attributes } = g;
    info.triangles += Math.floor((index || attributes.position).count / 3);
    info.pieces += Array.isArray(material) ? g.groups.length : 1;
    if (!seen.has(g)) {
      seen.add(g);
      info.corners += attributes.position.count;
      const buffers = new Set([index, ...Object.values(attributes)].filter(Boolean).map((a) => a.data ?? a)); // some share one
      for (const b of buffers) info.memory += sizeOf(b);
    }
    for (const m of [material].flat()) {
      for (const t of Object.values(m || {})) {
        if (!t?.isTexture || !t.image?.width || seen.has(t.source)) continue;
        seen.add(t.source);
        const { width, height } = t.image;
        info.textures.push({ width, height });
        info.memory += Math.round((width * height * 4 * 4) / 3); // with its smaller versions
      }
    }
  };
  if (geometry) add(geometry);
  else object.traverse((o) => o.isMesh && add(o.geometry, o.material));
  return info;
}

/** The mesh files a robot uses: [{ filename, visual: [links], collision: [links], state, error, bytes, ms, …meshInfo }]. */
export function robotMeshes(view) {
  const files = new Map();
  for (const [link, { visuals, collisions }] of view.model.links) {
    for (const [kind, shapes] of [['visual', visuals], ['collision', collisions]]) {
      for (const { geometry } of shapes) {
        if (geometry?.type !== 'mesh' || !geometry.filename) continue;
        if (!files.has(geometry.filename)) files.set(geometry.filename, { filename: geometry.filename, visual: [], collision: [] });
        files.get(geometry.filename)[kind].push(link);
      }
    }
  }
  return [...files.values()].map((f) => {
    const { state, error, bytes, ms, value } = view.meshLib.get(f.filename);
    return { ...f, state, error, bytes, ms, ...(value && meshInfo(value)) };
  });
}

/** The colors a loaded mesh is drawn with: [{ name, hex, picture }], each once. Empty if it has none of its own. */
export function loadedColors({ object, ownMaterials }) {
  const found = new Map();
  if (ownMaterials) object.traverse((o) => o.isMesh && [o.material].flat().forEach((m) => {
    if (m.color) found.set(`${m.name} ${m.color.getHex()}`, { name: m.name, hex: `#${m.color.getHexString()}`, picture: !!m.map });
  }));
  return [...found.values()];
}
