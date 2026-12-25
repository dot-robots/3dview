// The YAML file: read, checked, and turned into one shape. No DOM or 3D here, so it can be tested in Node.
import { load } from 'js-yaml';
import { NAVIGATION } from './viewer/navigation.js';

/** Colour names that mean the theme's colour. Any other CSS colour works too. */
const PALETTE = {
  red: '#c73737', green: '#2f9a4c', blue: '#2f6fd0', orange: '#d9730d', amber: '#c98a00',
  purple: '#8a4fbf', teal: '#1f8f8f', gray: '#8c8c8c', grey: '#8c8c8c',
};
export const VIEWS = {
  iso: [1.15, 0.85, 0.75], front: [1, 0, 0], back: [-1, 0, 0], left: [0, 1, 0], right: [0, -1, 0],
  top: [-0.001, 0, 1], bottom: [-0.001, 0, -1], // not quite vertical, or the camera can't tell which way is up
};
const SHOW = ['joints', 'limits', 'frames', 'names', 'collision', 'connections'];

const TOP = ['model', 'models', 'grid', 'axes', 'viewAxes', 'background', 'fadeEdges', 'view', 'perspective', 'mouse', 'show', 'drag', 'joints', 'parts', 'objects', 'inspect'];
const MODEL = ['src', 'position', 'rotation', 'scale', 'up'];
const LOOK = ['color', 'opacity', 'visible', 'label'];
const ACTION = [...LOOK, 'highlight', 'fade', 'view', 'joints'];
const COMMON = [...LOOK, 'labelAt', 'hover', 'click'];
const TYPES = {
  point: ['at', 'size'],
  line: ['from', 'to', 'points', 'width', 'arrow', 'dashed'],
  plane: ['at', 'normal', 'size'],
};

function keys(obj, allowed, where) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${where} must be a set of "key: value" lines`);
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new Error(`${where}: unknown setting "${k}" (use ${allowed.join(', ')})`);
  return obj;
}

function numbers(v, n, where) {
  if (!Array.isArray(v) || v.length !== n || !v.every(Number.isFinite)) throw new Error(`${where} must be ${n} numbers, like [${Array(n).fill(0).join(', ')}]`);
  return v;
}

function number(v, where) {
  if (!Number.isFinite(v)) throw new Error(`${where} must be a number`);
  return v;
}

/** `off`, `no` and "false" are text in YAML, which would count as true. */
function switches(obj, names, where = '') {
  for (const k of names) if (obj[k] !== undefined && typeof obj[k] !== 'boolean') throw new Error(`${where}${k} must be true or false`);
  return obj;
}

function jointValues(v, where) {
  for (const [k, value] of Object.entries(keys(v, Object.keys(v || {}), where))) number(value, `${where}.${k}`);
  return v;
}

function view(v, where) {
  const out = typeof v === 'string' ? { from: v } : { from: 'iso', ...keys(v, ['from', 'to', 'fit', 'zoom'], where) };
  if (Array.isArray(out.from)) numbers(out.from, 3, `${where}.from`);
  else if (!VIEWS[out.from]) throw new Error(`${where}: unknown view "${out.from}" (use ${Object.keys(VIEWS).join(', ')} or [x, y, z])`);
  if (out.to) numbers(out.to, 3, `${where}.to`);
  if (out.zoom !== undefined && !(out.zoom > 0)) throw new Error(`${where}.zoom must be more than 0`);
  return out;
}

function look(v, where) {
  const out = { ...switches(v, ['visible', 'highlight', 'fade'], `${where}.`) };
  if (out.color !== undefined) out.color = PALETTE[out.color] || String(out.color);
  if (out.opacity !== undefined) number(out.opacity, `${where}.opacity`);
  if (out.label !== undefined && out.label !== null) out.label = String(out.label);
  if (out.view !== undefined) out.view = view(out.view, `${where}.view`);
  if (out.joints !== undefined) out.joints = jointValues(out.joints, `${where}.joints`);
  return out;
}

function common(v, where, { size = 3, actions = ACTION, read = look } = {}) {
  const out = read(v, where);
  if (out.labelAt) numbers(out.labelAt, size, `${where}.labelAt`);
  out.hover = { highlight: true, ...read(keys(out.hover ?? {}, actions, `${where}.hover`), `${where}.hover`) };
  out.click = out.click === undefined ? out.hover : { highlight: true, ...read(keys(out.click ?? {}, actions, `${where}.click`), `${where}.click`) };
  return out;
}

export const defaultPart = (id) => common({ match: [id] }, id);

function object(v, where) {
  const type = v?.type;
  if (!TYPES[type]) throw new Error(`${where}: type must be ${Object.keys(TYPES).join(', ')}`);
  const out = common(keys(v, ['type', 'on', 'onTop', ...TYPES[type], ...COMMON], where), where);
  switches(out, ['onTop', 'arrow', 'dashed'], `${where}.`);
  out.color ??= PALETTE.red;
  if (type === 'line') {
    out.points ??= [out.from, out.to];
    if (!Array.isArray(out.points) || out.points.length < 2) throw new Error(`${where}: a line needs from and to, or two or more points`);
    out.points.forEach((p, i) => numbers(p, 3, `${where} point ${i + 1}`));
    if (out.width !== undefined) number(out.width, `${where}.width`);
  } else {
    out.at = numbers(out.at ?? [0, 0, 0], 3, `${where}.at`);
  }
  if (type === 'point' && out.size !== undefined) number(out.size, `${where}.size`);
  if (type === 'plane') {
    out.normal = numbers(out.normal ?? [0, 0, 1], 3, `${where}.normal`);
    if (!out.normal.some(Boolean)) throw new Error(`${where}.normal can't be [0, 0, 0]`);
    if (out.size !== undefined) out.size = numbers([out.size].flat().length === 1 ? [out.size, out.size].flat() : out.size, 2, `${where}.size`);
    out.opacity ??= 0.25;
  }
  return out;
}

const mapValues = (obj, fn) => new Map(Object.entries(obj ?? {}).map(([k, v]) => [k, fn(v, k)]));

/** @param {string} text the YAML file. Throws an Error that says what to fix. */
export function parseConfig(text) {
  const c = keys(load(text) ?? {}, TOP, 'the file');
  switches(c, ['grid', 'axes', 'viewAxes', 'fadeEdges', 'perspective', 'drag', 'inspect']);
  const models = mapValues(c.models ?? (c.model ? { model: c.model } : {}), (v, id) => {
    const where = `models.${id}`;
    const m = typeof v === 'string' ? { src: v } : { ...keys(v, MODEL, where) };
    if (typeof m.src !== 'string') throw new Error(`${where} needs a file: src: robot.urdf`);
    if (m.up !== undefined && m.up !== 'y' && m.up !== 'z') throw new Error(`${where}.up must be y or z`);
    m.position = numbers(m.position ?? [0, 0, 0], 3, `${where}.position`);
    m.rotation = numbers(m.rotation ?? [0, 0, 0], 3, `${where}.rotation`);
    m.scale = number(m.scale ?? 1, `${where}.scale`);
    return m;
  });
  const parts = mapValues(c.parts, (v, id) => {
    const p = common(keys(v ?? {}, ['match', ...COMMON], `parts.${id}`), `parts.${id}`);
    p.match = [p.match ?? id].flat().map(String);
    return p;
  });
  const objects = mapValues(c.objects, (v, id) => object(v, `objects.${id}`));
  for (const id of objects.keys()) if (parts.has(id)) throw new Error(`"${id}" is in both parts and objects: give one another name`);
  const show = [c.show ?? []].flat();
  for (const s of show) if (!SHOW.includes(s)) throw new Error(`show: unknown "${s}" (use ${SHOW.join(', ')})`);
  if (c.mouse !== undefined && !Object.hasOwn(NAVIGATION, c.mouse)) throw new Error(`mouse: unknown "${c.mouse}" (use ${Object.keys(NAVIGATION).join(', ')})`);
  return {
    models, parts, objects, show,
    grid: c.grid ?? true,
    axes: c.axes ?? false,
    viewAxes: c.viewAxes ?? false,
    mouse: c.mouse ?? 'default',
    drag: c.drag ?? true,
    inspect: c.inspect ?? false,
    background: c.background,
    fadeEdges: c.fadeEdges ?? false,
    perspective: c.perspective ?? true,
    view: view(c.view ?? 'iso', 'view'),
    joints: jointValues(c.joints ?? {}, 'joints'),
  };
}

// ---- pictures: <dot-image> -----------------------------------------------------------------------------

function imageBox(v, where) {
  if (!(numbers(v, 4, where)[2] > 0 && v[3] > 0)) throw new Error(`${where} is [x, y, width, height]: the width and height must be more than 0`);
  return v;
}

function imageView(v, where) {
  const out = { ...keys(v, ['fit', 'box', 'zoom'], where) };
  if (out.box) imageBox(out.box, `${where}.box`);
  if (out.zoom !== undefined && !(out.zoom > 0)) throw new Error(`${where}.zoom must be more than 0`);
  return out;
}

const PICTURE = {
  size: 2,
  actions: ACTION.filter((k) => k !== 'joints'),
  read({ view: to, ...rest }, where) {
    const out = look(rest, where);
    if (to !== undefined) out.view = imageView(to, `${where}.view`);
    return out;
  },
};

export const defaultImagePart = (id) => common({ match: [id] }, id, PICTURE);

/** @param {string} text the YAML file for a picture. Throws an Error that says what to fix. */
export function parseImage(text) {
  const c = keys(load(text) ?? {}, ['image', 'background', 'view', 'parts', 'inspect'], 'the file');
  switches(c, ['inspect']);
  if (typeof c.image !== 'string') throw new Error('the file needs a picture: image: board.svg');
  const parts = mapValues(c.parts, (v, id) => {
    const where = `parts.${id}`;
    const p = common(keys(v ?? {}, ['match', 'box', 'circle', 'outline', ...COMMON], where), where, PICTURE);
    if (['match', 'box', 'circle', 'outline'].filter((k) => p[k] !== undefined).length > 1) throw new Error(`${where}: use one of match, box, circle and outline`);
    if (p.box) imageBox(p.box, `${where}.box`);
    if (p.circle && !(numbers(p.circle, 3, `${where}.circle`)[2] > 0)) throw new Error(`${where}.circle is [x, y, radius]: the radius must be more than 0`);
    if (p.outline) {
      if (!Array.isArray(p.outline) || p.outline.length < 3) throw new Error(`${where}.outline needs three or more points, like [[0, 0], [10, 0], [10, 10]]`);
      p.outline.forEach((point, i) => numbers(point, 2, `${where}.outline point ${i + 1}`));
    }
    p.match = [p.match ?? id].flat().map(String);
    return p;
  });
  return { image: c.image, background: c.background, view: imageView(c.view ?? {}, 'view'), inspect: c.inspect ?? false, parts };
}

// glTF names lose spaces and punctuation when loaded, so compare without them.
const plain = (s) => String(s).toLowerCase().replace(/[\s_.:/[\]]+/g, '_');

/** Does a name in the model match a `match:` pattern? `*` stands for anything. */
export function matches(pattern, name) {
  const re = plain(pattern).split('*').map((s) => s.replace(/[\\^$+?.()|{}-]/g, '\\$&')).join('.*');
  return new RegExp(`^${re}$`).test(plain(name));
}
