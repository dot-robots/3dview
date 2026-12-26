// The camera's way around what it looks at. z is up.
import * as THREE from 'three';

const TILT = 1e-5; // straight up or down has no "which way is up on the screen", so it's this much off

/** The direction to look from, as a unit vector. From right above or below, x is to the right on the screen. */
export function viewFrom(dir) {
  const d = new THREE.Vector3(...dir).normalize();
  if (Math.hypot(d.x, d.y) < TILT) d.set(0, -TILT, Math.sign(d.z)).normalize();
  return d;
}

/** From one place around the origin to another (k: 0 to 1), the short way around it and not through it. */
export function around(from, to, k) {
  const [a, b] = [from, to].map((p) => ({ r: p.length(), up: Math.atan2(p.z, Math.hypot(p.x, p.y)), turn: Math.atan2(p.y, p.x) }));
  const turn = a.turn + Math.atan2(Math.sin(b.turn - a.turn), Math.cos(b.turn - a.turn)) * k;
  const up = a.up + (b.up - a.up) * k;
  return new THREE.Vector3(Math.cos(up) * Math.cos(turn), Math.cos(up) * Math.sin(turn), Math.sin(up)).multiplyScalar(a.r + (b.r - a.r) * k);
}
