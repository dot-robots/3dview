// Where a plane goes through a mesh: the outline of the cut face, as pieces that go around it.

/**
 * plane: in the mesh's own space. solid: also when the mesh isn't closed, with what's missing of the outline bridged by straight lines.
 * @returns {number[][]} the outline as [x, y, z, x, y, z] pieces. A point is on the cut face if they go around it, so the way they go matters.
 */
export function contourOf(geometry, plane, solid) {
  const { index, attributes: { position } } = geometry;
  const { normal: n, constant } = plane;
  const { x, y, z } = n;
  const plain = position.array instanceof Float32Array && !position.isInterleavedBufferAttribute ? position.array : null; // quicker, and that matters with a million
  const heightOf = plain
    ? (i) => plain[i * 3] * x + plain[i * 3 + 1] * y + plain[i * 3 + 2] * z + constant
    : (i) => position.getX(i) * x + position.getY(i) * y + position.getZ(i) * z + constant;
  const below = new Uint8Array(position.count);
  let some = 0;
  for (let i = 0; i < below.length; i++) some += below[i] = heightOf(i) < 0 ? 1 : 0;
  if (!some || some === below.length) return [];
  const corners = index?.array;
  const count = corners?.length ?? position.count;
  const pieces = [];
  // Always from below to above, so triangles that share an edge get the very same point.
  const cross = (i, j) => {
    const [p, q] = below[i] ? [i, j] : [j, i];
    const t = heightOf(p) / (heightOf(p) - heightOf(q));
    return [position.getX(p) + (position.getX(q) - position.getX(p)) * t, position.getY(p) + (position.getY(q) - position.getY(p)) * t, position.getZ(p) + (position.getZ(q) - position.getZ(p)) * t];
  };
  for (let i = 0; i + 2 < count; i += 3) {
    const a = corners ? corners[i] : i;
    const b = corners ? corners[i + 1] : i + 1;
    const c = corners ? corners[i + 2] : i + 2;
    const [A, B, C] = [below[a], below[b], below[c]];
    if (A === B && B === C) continue;
    // The corner that's alone on its side, and the way around from it
    const [p, q, r] = B === C ? [a, b, c] : A === C ? [b, c, a] : [c, a, b];
    const [from, to] = [cross(p, q), cross(p, r)];
    pieces.push(below[p] ? [...to, ...from] : [...from, ...to]);
  }
  return solid ? close(pieces) : pieces;
}

/** The two axes to look along a direction without it getting too narrow. */
const flat = ({ x, y, z }) => (Math.abs(x) >= Math.abs(y) && Math.abs(x) >= Math.abs(z) ? [1, 2] : Math.abs(y) >= Math.abs(z) ? [2, 0] : [0, 1]);

/** The same outline, or if it has gaps, one without. */
function close(pieces) {
  let far = 0;
  for (const p of pieces) for (const v of p) far = Math.max(far, Math.abs(v));
  const cell = far * 1e-5 || 1;
  const ids = new Map();
  const points = [];
  const idOf = (x, y, z) => {
    const key = `${Math.round(x / cell)},${Math.round(y / cell)},${Math.round(z / cell)}`;
    if (!ids.has(key)) ids.set(key, points.push([x, y, z]) - 1);
    return ids.get(key);
  };
  const ends = pieces.map((p) => [idOf(p[0], p[1], p[2]), idOf(p[3], p[4], p[5])]);
  const balance = new Int32Array(points.length);
  const at = points.map(() => []); // point -> pieces
  ends.forEach(([a, b], i) => {
    if (a === b) return;
    balance[a]++;
    balance[b]--;
    at[a].push(i);
    at[b].push(i);
  });
  if (balance.every((n) => !n)) return pieces;

  // Follow it from piece to piece, whichever way those go: first from the ends, then what's left goes around by itself.
  const used = new Uint8Array(pieces.length);
  const chains = []; // { points, way: how much of it goes this way, less what goes the other way }
  const follow = (start) => {
    const chain = { points: [start], way: 0 };
    for (let here = start; ;) {
      while (at[here].length && used[at[here].at(-1)]) at[here].pop();
      const i = at[here].pop();
      if (i === undefined) break;
      used[i] = 1;
      const [a, b] = ends[i];
      const next = a === here ? b : a;
      const long = Math.hypot(...points[a].map((v, k) => v - points[b][k]));
      chain.way += a === here ? long : -long;
      chain.points.push((here = next));
    }
    if (chain.points.length > 1) chains.push(chain);
  };
  at.map((list) => list.length % 2).forEach((odd, p) => odd && follow(p));
  const open = chains.filter(({ points: p }) => p[0] !== p.at(-1));
  const loops = chains.filter((c) => !open.includes(c));
  chains.length = 0;
  at.forEach((_, p) => follow(p));
  loops.push(...chains);

  // Then bridge the nearest ends until there are none.
  const gaps = [];
  // shortcut: with over 1000 loose chains each is closed by itself; a grid of the ends would do for more.
  const few = open.length <= 1000;
  open.forEach((a, i) => (few ? open.slice(i) : [a]).forEach((b) => {
    for (const p of a === b ? [0] : [0, 1]) for (const q of a === b ? [1] : [0, 1]) {
      const [x, y] = [points[a.points.at(-p)], points[b.points.at(-q)]];
      gaps.push([Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]), a, p, b, q]);
    }
  }));
  gaps.sort((x, y) => x[0] - y[0]);
  const joined = new Map(open.map((c) => [c, [null, null]])); // chain -> what each of its ends goes on to
  for (const [, a, p, b, q] of gaps) {
    if (joined.get(a)[p] || joined.get(b)[q]) continue;
    joined.get(a)[p] = [b, q];
    joined.get(b)[q] = [a, p];
  }
  const done = new Set();
  for (const first of open) {
    if (done.has(first)) continue;
    const loop = { points: [], way: 0 };
    for (let [c, from] = [first, 0]; !done.has(c);) {
      done.add(c);
      loop.points.push(...(from ? c.points.toReversed() : c.points));
      loop.way += from ? -c.way : c.way;
      [c, from] = joined.get(c)[1 - from];
    }
    loops.push(loop);
  }
  return loops.flatMap(({ points: loop, way }) => {
    const around = way < 0 ? loop.toReversed() : loop;
    return around.flatMap((p, i) => {
      const next = around[(i + 1) % around.length];
      return p === next ? [] : [[...points[p], ...points[next]]];
    });
  });
}

/** Do the pieces go around this point? */
export function isInside(pieces, normal, point) {
  const [u, v] = flat(normal);
  const at = point.toArray();
  let around = 0;
  for (const p of pieces) {
    const [ax, ay, bx, by] = [p[u] - at[u], p[v] - at[v], p[u + 3] - at[u], p[v + 3] - at[v]];
    if (ay <= 0 === by <= 0) continue;
    if ((ax * by - bx * ay) * (by - ay) > 0) around += by > ay ? 1 : -1;
  }
  return around !== 0;
}
