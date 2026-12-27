// URDF text -> plain JS model + editor diagnostics.
//
// The parser is deliberately forgiving: only malformed XML is fatal. Semantic
// problems (missing links, bad numbers, missing limits, ...) become warnings
// and the robot is still built as well as possible, so the model doesn't
// vanish every time you are halfway through typing a new joint.

export const MOVABLE_TYPES = new Set(['revolute', 'continuous', 'prismatic']);
const JOINT_TYPES = new Set(['revolute', 'continuous', 'prismatic', 'fixed', 'floating', 'planar']);

/**
 * @param {string} text URDF source
 * @returns {{ ok: boolean, model: object|null, diagnostics: Array<{from:number,to:number,severity:string,message:string}> }}
 */
export function parseURDF(text) {
  const diagnostics = [];

  if (!text.trim()) {
    diagnostics.push({ from: 0, to: 0, severity: 'error', message: 'The document is empty.' });
    return { ok: false, model: null, diagnostics };
  }

  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) {
    diagnostics.push(xmlErrorDiagnostic(parseError.textContent || '', text));
    return { ok: false, model: null, diagnostics };
  }

  const positions = elementPositions(doc, text);
  const posOf = (el) => positions.get(el) || { from: 0, to: 0 };
  const warn = (el, message, severity = 'warning') => {
    const { from, to } = posOf(el);
    diagnostics.push({ from, to, severity, message });
  };

  const robotEl = doc.documentElement;
  if (robotEl.tagName !== 'robot') {
    warn(robotEl, `The root element must be <robot>, found <${robotEl.tagName}>.`, 'error');
    return { ok: false, model: null, diagnostics };
  }

  // ---- small attribute helpers --------------------------------------------
  const num = (el, attr, def) => {
    const raw = el.getAttribute(attr);
    if (raw === null || raw.trim() === '') return def;
    const v = Number(raw.trim());
    if (!Number.isFinite(v)) {
      warn(el, `${attr}="${raw}" is not a number; using ${def}.`);
      return def;
    }
    return v;
  };
  const vec = (el, attr, n, def) => {
    const raw = el?.getAttribute(attr);
    if (raw === null || raw === undefined || raw.trim() === '') return def.slice();
    const parts = raw.trim().split(/\s+/).map(Number);
    if (parts.length !== n || parts.some((v) => !Number.isFinite(v))) {
      warn(el, `${attr}="${raw}" should be ${n} numbers; using "${def.join(' ')}".`);
      return def.slice();
    }
    return parts;
  };
  const kids = (el, tag) => Array.from(el.children).filter((c) => c.tagName === tag);
  const kid = (el, tag) => Array.from(el.children).find((c) => c.tagName === tag) || null;

  const parseOrigin = (parent) => {
    const o = kid(parent, 'origin');
    return {
      xyz: vec(o, 'xyz', 3, [0, 0, 0]),
      rpy: vec(o, 'rpy', 3, [0, 0, 0]),
    };
  };

  const parseColor = (el) => {
    if (!el) return null;
    const rgba = el.getAttribute('rgba');
    if (rgba === null) {
      warn(el, '<color> needs an rgba="r g b a" attribute.');
      return null;
    }
    const parts = rgba.trim().split(/\s+/).map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) parts.push(1);
    if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) {
      warn(el, `rgba="${rgba}" should be 4 numbers between 0 and 1.`);
      return null;
    }
    if (parts.some((v) => v < 0 || v > 1)) {
      warn(el, 'rgba values are expected to be between 0 and 1 (not 0-255).');
    }
    return parts.map((v) => Math.min(1, Math.max(0, v)));
  };

  const parseMaterial = (el) => {
    if (!el) return null;
    return {
      name: el.getAttribute('name') || '',
      color: parseColor(kid(el, 'color')),
      texture: kid(el, 'texture')?.getAttribute('filename') || null,
      pos: posOf(el),
    };
  };

  const parseGeometry = (parent) => {
    const g = kid(parent, 'geometry');
    if (!g) {
      warn(parent, `<${parent.tagName}> is missing a <geometry> element.`);
      return null;
    }
    const shape = g.children[0];
    if (!shape) {
      warn(g, '<geometry> is empty: add a <box>, <cylinder>, <sphere> or <mesh>.');
      return null;
    }
    switch (shape.tagName) {
      case 'box':
        return { type: 'box', size: vec(shape, 'size', 3, [0.1, 0.1, 0.1]) };
      case 'cylinder':
        return { type: 'cylinder', radius: num(shape, 'radius', 0.05), length: num(shape, 'length', 0.1) };
      case 'capsule':
        return { type: 'capsule', radius: num(shape, 'radius', 0.05), length: num(shape, 'length', 0.1) };
      case 'sphere':
        return { type: 'sphere', radius: num(shape, 'radius', 0.05) };
      case 'mesh': {
        const filename = shape.getAttribute('filename');
        if (!filename) {
          warn(shape, '<mesh> needs a filename attribute.');
          return null;
        }
        // URDF spec says 3 values, but a single uniform value is common in the wild.
        let scale = [1, 1, 1];
        const raw = shape.getAttribute('scale');
        if (raw && raw.trim()) {
          const p = raw.trim().split(/\s+/).map(Number);
          if (p.length === 1 && Number.isFinite(p[0])) scale = [p[0], p[0], p[0]];
          else if (p.length === 3 && p.every(Number.isFinite)) scale = p;
          else warn(shape, `scale="${raw}" should be 3 numbers.`);
        }
        return { type: 'mesh', filename, scale };
      }
      default:
        warn(shape, `Unknown geometry <${shape.tagName}>.`);
        return null;
    }
  };

  const parseGeomElement = (el) => ({
    name: el.getAttribute('name') || '',
    origin: parseOrigin(el),
    geometry: parseGeometry(el),
    material: el.tagName === 'visual' ? parseMaterial(kid(el, 'material')) : null,
    pos: posOf(el),
  });

  // ---- materials -----------------------------------------------------------
  const materials = new Map();
  for (const el of kids(robotEl, 'material')) {
    const m = parseMaterial(el);
    if (!m.name) warn(el, 'Top-level <material> needs a name.');
    else if (materials.has(m.name)) warn(el, `Material "${m.name}" is defined twice.`);
    else materials.set(m.name, m);
  }

  // ---- links ---------------------------------------------------------------
  const links = new Map();
  for (const el of kids(robotEl, 'link')) {
    const name = el.getAttribute('name');
    if (!name) {
      warn(el, '<link> is missing a name.', 'error');
      continue;
    }
    if (links.has(name)) {
      warn(el, `Duplicate link name "${name}".`, 'error');
      continue;
    }
    const inertialEl = kid(el, 'inertial');
    let inertial = null;
    if (inertialEl) {
      const massEl = kid(inertialEl, 'mass');
      const inEl = kid(inertialEl, 'inertia');
      inertial = {
        origin: parseOrigin(inertialEl),
        mass: massEl ? num(massEl, 'value', 0) : 0,
        inertia: inEl
          ? Object.fromEntries(['ixx', 'ixy', 'ixz', 'iyy', 'iyz', 'izz'].map((k) => [k, num(inEl, k, 0)]))
          : null,
      };
    }
    links.set(name, {
      name,
      pos: posOf(el),
      visuals: kids(el, 'visual').map(parseGeomElement),
      collisions: kids(el, 'collision').map(parseGeomElement),
      inertial,
    });
  }

  // Materials may also be defined inline in a visual and referenced by name elsewhere.
  for (const link of links.values()) {
    for (const v of link.visuals) {
      const m = v.material;
      if (m && m.name && (m.color || m.texture) && !materials.has(m.name)) materials.set(m.name, m);
    }
  }
  for (const link of links.values()) {
    for (const v of link.visuals) {
      const m = v.material;
      if (!m || m.color || m.texture) continue;
      if (m.name && materials.has(m.name)) {
        const def = materials.get(m.name);
        v.material = { ...m, color: def.color, texture: def.texture };
      } else if (m.name) {
        diagnostics.push({ ...m.pos, severity: 'warning', message: `Material "${m.name}" is not defined.` });
      }
    }
  }

  // ---- joints --------------------------------------------------------------
  const joints = new Map();
  const parentJoint = new Map(); // child link -> joint name
  const childJoints = new Map(); // parent link -> [joint names]
  for (const el of kids(robotEl, 'joint')) {
    const name = el.getAttribute('name');
    if (!name) {
      warn(el, '<joint> is missing a name.', 'error');
      continue;
    }
    if (joints.has(name)) {
      warn(el, `Duplicate joint name "${name}".`, 'error');
      continue;
    }
    let type = el.getAttribute('type') || '';
    if (!JOINT_TYPES.has(type)) {
      warn(el, `Joint type "${type}" is not valid (revolute, continuous, prismatic, fixed, floating, planar). Treating it as fixed.`);
      type = 'fixed';
    }
    const parent = kid(el, 'parent')?.getAttribute('link') || null;
    const child = kid(el, 'child')?.getAttribute('link') || null;
    if (!parent || !child) {
      warn(el, `Joint "${name}" needs <parent link="..."/> and <child link="..."/>.`, 'error');
      continue;
    }
    if (!links.has(parent)) {
      warn(kid(el, 'parent'), `Parent link "${parent}" does not exist.`, 'error');
      continue;
    }
    if (!links.has(child)) {
      warn(kid(el, 'child'), `Child link "${child}" does not exist.`, 'error');
      continue;
    }
    if (parent === child) {
      warn(el, `Joint "${name}" connects link "${parent}" to itself.`, 'error');
      continue;
    }
    if (parentJoint.has(child)) {
      warn(el, `Link "${child}" already has a parent joint ("${parentJoint.get(child)}"). A link can only have one parent.`, 'error');
      continue;
    }

    const axisEl = kid(el, 'axis');
    let axis = vec(axisEl, 'xyz', 3, [1, 0, 0]);
    const len = Math.hypot(...axis);
    if (len < 1e-9) {
      // Fixed and floating joints don't use it, and SolidWorks writes a zero one for every fixed joint.
      if (type !== 'fixed' && type !== 'floating') warn(axisEl, 'Joint axis must not be zero; using "1 0 0".');
      axis = [1, 0, 0];
    } else {
      axis = axis.map((v) => v / len);
    }

    const limitEl = kid(el, 'limit');
    let limit = null;
    if (limitEl) {
      limit = {
        lower: num(limitEl, 'lower', 0),
        upper: num(limitEl, 'upper', 0),
        effort: limitEl.hasAttribute('effort') ? num(limitEl, 'effort', 0) : null,
        velocity: limitEl.hasAttribute('velocity') ? num(limitEl, 'velocity', 0) : null,
      };
      if (limit.lower > limit.upper) warn(limitEl, `lower (${limit.lower}) is greater than upper (${limit.upper}).`);
      if (type === 'revolute' || type === 'prismatic') {
        if (limit.lower === 0 && limit.upper === 0) {
          warn(limitEl, 'lower and upper are both 0, so this joint cannot move while joint limits are respected.', 'info');
        }
        if (!limitEl.hasAttribute('effort') || !limitEl.hasAttribute('velocity')) {
          warn(limitEl, '<limit> should specify effort and velocity.', 'info');
        }
      }
    } else if (type === 'revolute' || type === 'prismatic') {
      warn(el, `A ${type} joint requires a <limit lower=".." upper=".." effort=".." velocity=".."/> element.`);
    }

    const safetyEl = kid(el, 'safety_controller');
    let safety = null;
    if (safetyEl) {
      const has = safetyEl.hasAttribute('soft_lower_limit') || safetyEl.hasAttribute('soft_upper_limit');
      safety = {
        // The URDF spec's defaults: 0 for all of them.
        soft: has ? { lower: num(safetyEl, 'soft_lower_limit', 0), upper: num(safetyEl, 'soft_upper_limit', 0) } : null,
        kPosition: num(safetyEl, 'k_position', 0),
        kVelocity: safetyEl.hasAttribute('k_velocity') ? num(safetyEl, 'k_velocity', 0) : null,
      };
      if (safety.kVelocity === null) warn(safetyEl, '<safety_controller> needs a k_velocity.');
      const { soft } = safety;
      if (soft && soft.lower > soft.upper) warn(safetyEl, `soft_lower_limit (${soft.lower}) is greater than soft_upper_limit (${soft.upper}).`);
      else if (soft && limit && (type === 'revolute' || type === 'prismatic') && (soft.lower < limit.lower || soft.upper > limit.upper)) {
        warn(safetyEl, `The soft limits (${soft.lower} to ${soft.upper}) should be within the joint's limits (${limit.lower} to ${limit.upper}).`);
      }
    }

    const mimicEl = kid(el, 'mimic');
    const mimic = mimicEl
      ? {
          joint: mimicEl.getAttribute('joint') || '',
          multiplier: num(mimicEl, 'multiplier', 1),
          offset: num(mimicEl, 'offset', 0),
          pos: posOf(mimicEl),
        }
      : null;

    const dynEl = kid(el, 'dynamics');
    const joint = {
      name,
      type,
      parent,
      child,
      origin: parseOrigin(el),
      axis,
      limit,
      safety,
      mimic,
      dynamics: dynEl ? { damping: num(dynEl, 'damping', 0), friction: num(dynEl, 'friction', 0) } : null,
      pos: posOf(el),
    };
    joints.set(name, joint);
    parentJoint.set(child, name);
    if (!childJoints.has(parent)) childJoints.set(parent, []);
    childJoints.get(parent).push(name);
  }

  // Mimic targets must exist and be movable.
  for (const j of joints.values()) {
    if (!j.mimic) continue;
    const target = joints.get(j.mimic.joint);
    if (!target) {
      diagnostics.push({ ...j.mimic.pos, severity: 'warning', message: `Mimicked joint "${j.mimic.joint}" does not exist.` });
      j.mimic = null;
    } else if (!MOVABLE_TYPES.has(target.type)) {
      diagnostics.push({ ...j.mimic.pos, severity: 'warning', message: `Mimicked joint "${j.mimic.joint}" is ${target.type} and cannot move.` });
      j.mimic = null;
    }
  }
  // Break mimic cycles.
  for (const j of joints.values()) {
    const seen = new Set([j.name]);
    let cur = j;
    while (cur.mimic) {
      if (seen.has(cur.mimic.joint)) {
        diagnostics.push({ ...cur.mimic.pos, severity: 'warning', message: 'Mimic joints form a loop; ignoring this <mimic>.' });
        cur.mimic = null;
        break;
      }
      seen.add(cur.mimic.joint);
      cur = joints.get(cur.mimic.joint);
    }
  }

  // ---- tree structure --------------------------------------------------------
  const roots = [...links.keys()].filter((l) => !parentJoint.has(l));
  if (links.size === 0) {
    warn(robotEl, 'This robot has no links yet. Add a <link name="…"/> (any name) to start.', 'info');
  } else if (roots.length === 0) {
    warn(robotEl, 'No root link found: the joints form a loop.', 'error');
  } else if (roots.length > 1) {
    warn(robotEl, `Found ${roots.length} root links (${roots.join(', ')}). A URDF should form a single tree; disconnected links are drawn at the origin.`);
  }
  // Links inside a cycle are unreachable from any root.
  const reachable = new Set();
  const stack = [...roots];
  while (stack.length) {
    const l = stack.pop();
    if (reachable.has(l)) continue;
    reachable.add(l);
    for (const jn of childJoints.get(l) || []) stack.push(joints.get(jn).child);
  }
  for (const l of links.keys()) {
    if (!reachable.has(l)) {
      diagnostics.push({ ...links.get(l).pos, severity: 'error', message: `Link "${l}" is part of a kinematic loop and can't be placed.` });
    }
  }
  // Without its joints, the rest can still be built.
  for (const [name, j] of joints) {
    if (reachable.has(j.child)) continue;
    joints.delete(name);
    parentJoint.delete(j.child);
    childJoints.delete(j.parent);
  }
  for (const j of joints.values()) if (j.mimic && !joints.has(j.mimic.joint)) j.mimic = null;

  const model = {
    name: robotEl.getAttribute('name') || 'robot',
    links,
    joints,
    materials,
    roots,
    parentJoint,
    childJoints,
  };
  return { ok: true, model, diagnostics };
}

// Map each DOM element to the [from, to) range of its tag name in the source,
// so diagnostics and "jump to definition" can point at the right spot.
function elementPositions(doc, text) {
  const map = new Map();
  const masked = text.replace(
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/gi,
    (m) => ' '.repeat(m.length),
  );
  const tags = [];
  const re = /<([A-Za-z_][\w.\-:]*)/g;
  let m;
  while ((m = re.exec(masked))) tags.push({ from: m.index, to: m.index + m[0].length, name: m[1] });
  const els = doc.getElementsByTagName('*');
  if (els.length !== tags.length) return map;
  for (let i = 0; i < els.length; i++) {
    if (els[i].tagName !== tags[i].name) return map;
    map.set(els[i], { from: tags[i].from, to: tags[i].to });
  }
  return map;
}

function xmlErrorDiagnostic(raw, text) {
  // Chrome:  "...error on line 4 at column 8: Opening and ending tag mismatch..."
  // Firefox: "XML Parsing Error: mismatched tag...\nLocation: ...\nLine Number 4, Column 8:"
  let line = 1;
  let col = 1;
  let message = raw;
  let m = raw.match(/line (\d+) at column (\d+):\s*([^\n]*)/i);
  if (m) {
    line = +m[1];
    col = +m[2];
    message = m[3];
  } else {
    m = raw.match(/Line Number (\d+), Column (\d+)/i);
    if (m) {
      line = +m[1];
      col = +m[2];
    }
    message = raw.split('\n')[0].replace(/^XML Parsing Error:\s*/i, '');
  }
  message = message.replace(/Below is a rendering.*$/s, '').trim() || 'Malformed XML.';

  const lines = text.split('\n');
  line = Math.min(Math.max(1, line), lines.length);
  let offset = 0;
  for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1;
  const lineLen = lines[line - 1].length;
  const from = offset + Math.min(Math.max(0, col - 1), lineLen);
  // Highlight the whole offending line; a zero-width range is hard to see.
  return { from: offset, to: offset + lineLen, severity: 'error', message: `XML: ${message}`, line, col, at: from };
}
