// What's drawn on or in place of a mesh's faces: the edges of its triangles, or only their corners.
import * as THREE from 'three';

const DOT = 5; // px
const DARK = 0x18222c;
const LIGHT = 0x9fb0c0; // on parts that are dark themselves

const corners = new WeakMap(); // geometry -> one that has each corner once

function cornersOf(geometry) {
  if (geometry.groups.length) return geometry; // which corner has which material goes by the triangles
  if (!corners.has(geometry)) {
    const once = new THREE.BufferGeometry();
    once.attributes = geometry.attributes;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    once.boundingSphere = geometry.boundingSphere;
    geometry.addEventListener('dispose', () => once.dispose());
    corners.set(geometry, once);
  }
  return corners.get(geometry);
}

/** Dots in the colors a material gives the faces, with its picture, heat map and highlight. */
function dotsOf(m) {
  const dots = new THREE.PointsMaterial({ size: DOT, sizeAttenuation: false, vertexColors: m.vertexColors });
  dots.color = m.color; // the same one, so it changes along
  const { map } = m;
  dots.onBeforeCompile = (shader, renderer) => {
    m.onBeforeCompile(shader, renderer);
    shader.uniforms.lit = { value: m.emissive ?? new THREE.Color(0) };
    shader.uniforms.picture = { value: map };
    shader.vertexShader = (map ? 'varying vec2 vAt;\n' : '') + shader.vertexShader.replace('gl_PointSize = size;', `gl_PointSize = size;${map ? ' vAt = uv;' : ''}`);
    shader.fragmentShader = `uniform vec3 lit;\n${map ? 'uniform sampler2D picture; varying vec2 vAt;\n' : ''}${shader.fragmentShader}`.replace('#include <alphatest_fragment>', `
      if (length(gl_PointCoord - 0.5) > 0.5) discard;
      ${map ? 'diffuseColor.rgb *= texture2D(picture, vAt).rgb;' : ''}
      diffuseColor.rgb += lit;
      // A darker edge around it, or a lighter one on dark dots, so they show on any background.
      if (length(gl_PointCoord - 0.5) > 0.3) diffuseColor.rgb = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) > 0.1 ? diffuseColor.rgb * 0.15 : diffuseColor.rgb + 0.2;`);
  };
  dots.customProgramCacheKey = () => `dots ${!!map} ${m.onBeforeCompile}`;
  return dots;
}

function linesOf(m, isHeat) {
  const { r, g, b } = m.color;
  const dark = !isHeat && !m.map && !m.vertexColors && r * 0.2126 + g * 0.7152 + b * 0.0722 < 0.03;
  // LineSegments with the edges of the triangles: three makes those for `wireframe`, also for what isn't a Mesh.
  return Object.assign(new THREE.LineBasicMaterial({ color: dark ? LIGHT : DARK }), { wireframe: true });
}

/** Draw a mesh as display.wire says ('off', 'plain', 'colors', 'surface' or 'points'), apart from its colors. */
export function setWires(mesh, wire, isHeat) {
  const materials = [mesh.material].flat();
  const [lines, dots] = [wire === 'surface', wire === 'points'];
  for (const m of materials) {
    const wireframe = wire === 'plain' || wire === 'colors';
    if (m.wireframe !== wireframe) Object.assign(m, { wireframe, needsUpdate: true });
    // A bit farther away than the lines on them, or they'd flicker.
    Object.assign(m, { polygonOffset: lines, polygonOffsetFactor: 1, polygonOffsetUnits: 1, visible: !dots });
  }
  const old = mesh.userData.over;
  const key = lines || dots ? [wire, ...materials.map((m) => [m.id, m.vertexColors, m.map?.id, lines && m.color?.getHex()])].join() : '';
  if ((old?.userData.key ?? '') === key) return;
  if (old) {
    old.removeFromParent();
    for (const m of [old.material].flat()) m.dispose();
    mesh.userData.over = null;
  }
  if (!key) return;
  const looks = materials.map((m) => (dots ? dotsOf(m) : linesOf(m, isHeat)));
  const over = dots ? new THREE.Points(cornersOf(mesh.geometry)) : new THREE.LineSegments(mesh.geometry);
  over.material = Array.isArray(mesh.material) ? looks : looks[0];
  over.raycast = () => {};
  Object.assign(over.userData, { key, full: mesh.geometry });
  // Fading and section cuts are in the faces' materials.
  over.onBeforeRender = (renderer, scene, camera, geometry, material) => {
    const m = materials[looks.indexOf(material)];
    const { opacity, transparent, depthWrite, clippingPlanes } = m;
    if (material.transparent !== transparent) material.needsUpdate = true;
    Object.assign(material, { opacity, transparent, depthWrite, clippingPlanes });
  };
  mesh.userData.over = over;
  mesh.add(over);
}
