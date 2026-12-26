// Whether a scene looks different from the last time, to draw it only then: drawing big models is far more work than this.

const float = new Float32Array(1);
const bits = new Int32Array(float.buffer);
const mix = (sum, value) => {
  float[0] = value;
  return Math.imul(sum ^ bits[0], 0x01000193) ^ (sum >>> 15);
};
const mixAll = (sum, values) => {
  for (let i = 0; i < values.length; i++) sum = mix(sum, values[i]);
  return sum;
};
const mixColor = (sum, c) => (c?.isColor ? mix(mix(mix(sum, c.r), c.g), c.b) : sum);
const versionOf = (attribute) => (attribute ? (attribute.data ?? attribute).version : 0);

function mixMaterial(sum, m) {
  sum = mix(mix(mix(mix(sum, m.id), m.version), m.opacity), m.visible ? 1 : 0);
  sum = mix(mix(mix(sum, m.linewidth ?? 0), m.depthTest ? 1 : 0), m.map?.version ?? 0);
  sum = mixColor(mixColor(sum, m.color), m.emissive);
  for (const p of m.clippingPlanes || []) sum = mix(mix(mix(mix(sum, p.normal.x), p.normal.y), p.normal.z), p.constant);
  return sum;
}

/**
 * Two numbers that change when a scene (with its matrices up to date) has to be drawn again: { all, shadows }.
 * light: the one that casts shadows. What this can't see (a uniform of a shader, say) needs Viewer.redraw().
 */
export function lookOf(scene, camera, light) {
  let all = mixAll(mixAll(mix(0, scene.environmentIntensity), camera.matrixWorld.elements), camera.projectionMatrix.elements);
  let shadows = mixAll(mixAll(0, light.matrixWorld.elements), light.shadow.camera.projectionMatrix.elements);
  scene.traverseVisible((o) => {
    const { geometry, material } = o;
    let own = mixAll(mix(0, o.id), o.matrixWorld.elements);
    if (geometry) own = mix(mix(mix(own, geometry.id), versionOf(geometry.attributes.position)), versionOf(geometry.attributes.instanceStart));
    if (Array.isArray(material)) for (const m of material) own = mixMaterial(own, m);
    else if (material) own = mixMaterial(own, material);
    if (o.isLight) own = mixColor(mixColor(mix(own, o.intensity), o.color), o.groundColor);
    all = mix(mix(all, own), o.renderOrder);
    if (o.castShadow && o.isMesh) shadows = mix(shadows, own);
  });
  return { all, shadows };
}
