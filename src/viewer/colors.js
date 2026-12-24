import * as THREE from 'three';

/** A colour (#rrggbb) for each name, with neighbours in the list far apart: hues a golden angle apart, in 3 lightnesses. */
export function distinctColors(names) {
  return new Map([...names].map((name, i) => {
    const hue = (i * 137.508 + 200) % 360;
    return [name, `#${new THREE.Color(`hsl(${hue.toFixed(1)}, 75%, ${[50, 36, 64][i % 3]}%)`).getHexString()}`];
  }));
}
