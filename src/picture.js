// A picture (SVG, WebP, PNG, JPEG...) with parts: things drawn in an SVG, or shapes laid over any picture.
import { defaultImagePart, matches } from './config.js';

const NS = 'http://www.w3.org/2000/svg';
const RED = '#c73737';
const FADED = 0.12;
const make = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
let masks = 0;

/** Take out whatever could run code: the SVG goes into the page itself, where that would act as whoever is signed in. */
function disarm(svg) {
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (/^(script|iframe|frame|object|embed)$/i.test(el.localName)) {
      el.remove();
      continue;
    }
    for (const { name, value } of [...el.attributes]) {
      const code = /^on/i.test(name) || (name === 'attributeName' && /^on/i.test(value.trim()));
      if (code || /javascript:/i.test(value.replace(/[\0-\x20]/g, ''))) el.removeAttribute(name);
    }
  }
}

export class Picture {
  constructor(host, config) {
    this.host = host;
    this.config = config;
    this.parts = new Map(); // id -> { def, shape or elements, label }
    this.errors = [];
    this.active = [];
  }

  async load(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${this.config.image}: HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    const svg = type.includes('svg') || /\.svg$/i.test(url.pathname);
    if (svg) this.readSVG(await res.text(), url);
    else await this.readImage(await res.blob());

    this.surface = this.host.insertBefore(document.createElement('div'), this.host.firstChild);
    this.surface.className = 'dot-image-surface';
    this.root = this.surface.attachShadow({ mode: 'open' }); // an SVG's own styles and ids stay in here
    this.svg = make('svg', { width: '100%', height: '100%', role: 'img', 'aria-label': this.host.getAttribute('alt') || '' });
    this.svg.style.display = 'block';
    this.shapes = make('g');
    this.svg.append(this.content, this.shapes);
    this.root.append(this.svg);
    this.labels = this.host.insertBefore(document.createElement('div'), this.host.children[1]);
    this.labels.className = 'dot-image-labels';
    this.host.style.setProperty('--ratio', this.full[2] / this.full[3]);
    this.setBox(this.full);
    for (const [id, def] of this.config.parts) this.addPart(id, def);
    for (const { hover, click } of this.config.parts.values()) {
      for (const { view } of new Set([hover, click])) if (view?.fit && !this.parts.has(view.fit)) this.find(view.fit, [view.fit]);
    }
  }

  /** What's drawn under these names. Says so if there's nothing. */
  find(id, match) {
    if (!this.named) {
      this.errors.push(`"${id}" needs a box, circle or outline, as only SVG files have named parts`);
      return [];
    }
    const found = this.named.filter((n) => match.some((p) => n.names.some((name) => matches(p, name)))).map((n) => n.el);
    if (!found.length) {
      // Inkscape gives everything a name like path123: list the ones people chose first.
      const names = [...new Set(this.named.map((n) => n.names.at(-1)))];
      names.sort((a, b) => /\d{2,}$/.test(a) - /\d{2,}$/.test(b));
      this.errors.push(`No part called "${match.join(', ')}". This picture has: ${names.slice(0, 40).join(', ')}${names.length > 40 ? '…' : ''}`);
    }
    return found;
  }

  readSVG(text, url) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svg = doc.documentElement;
    if (svg.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error(`${this.config.image} is not a readable SVG`);
    const box = (svg.getAttribute('viewBox') || `0 0 ${parseFloat(svg.getAttribute('width'))} ${parseFloat(svg.getAttribute('height'))}`).trim().split(/[\s,]+/).map(Number);
    if (box.length !== 4 || !box.every(Number.isFinite) || !(box[2] > 0 && box[3] > 0)) throw new Error(`${this.config.image} needs a viewBox`);
    disarm(svg);
    // Pictures it links to are next to the SVG, not next to the page.
    for (const el of svg.querySelectorAll('image')) {
      const href = el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (href && !href.startsWith('data:')) el.setAttribute('href', new URL(href, url).href);
    }
    this.full = box;
    this.named = [...svg.querySelectorAll('*')]
      .filter((el) => !el.closest('defs, metadata, clipPath, mask, pattern, symbol') && !el.localName.includes(':') && el.namespaceURI === NS)
      .map((el) => ({ el, names: [el.id, el.getAttribute('inkscape:label')].filter(Boolean) }))
      .filter((n) => n.names.length);
    const [x, y, width, height] = box;
    for (const [k, v] of Object.entries({ x, y, width, height, viewBox: box.join(' ') })) svg.setAttribute(k, v);
    this.content = document.adoptNode(svg);
  }

  async readImage(blob) {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    try { await img.decode(); } catch { throw new Error(`${this.config.image} is not a readable picture`); }
    this.full = [0, 0, img.naturalWidth, img.naturalHeight];
    this.content = make('image', { width: img.naturalWidth, height: img.naturalHeight, href: img.src });
  }

  // ---- parts -------------------------------------------------------------------------------------

  /** A part from the YAML file, or for a link in the text, straight from a name in the SVG. */
  addPart(id, def = null) {
    const part = { id, def: def || defaultImagePart(id) };
    const { box, circle, outline, match } = part.def;
    if (box) part.shape = make('rect', { x: box[0], y: box[1], width: box[2], height: box[3] });
    else if (circle) part.shape = make('circle', { cx: circle[0], cy: circle[1], r: circle[2] });
    else if (outline) part.shape = make('polygon', { points: outline.join(' ') });
    if (part.shape) {
      part.shape.setAttribute('vector-effect', 'non-scaling-stroke');
      part.shape.style.pointerEvents = 'all';
      this.shapes.append(part.shape);
    } else {
      part.elements = this.find(id, match);
      if (!part.elements.length) return null;
      for (const el of part.elements) el.dotStyle ??= el.getAttribute('style') || '';
    }
    part.label = this.labels.appendChild(document.createElement('div'));
    part.label.className = 'label3d label3d--part';
    part.label.appendChild(document.createElement('span'));
    this.parts.set(id, part);
    return part;
  }

  setColor(id, color) {
    const p = this.parts.get(id);
    if (p) p.def = { ...p.def, color };
  }

  /** The part under the pointer: the smallest one, so a chip wins over its board. */
  partAt(e) {
    let best = null;
    for (const hit of this.root.elementsFromPoint(e.clientX, e.clientY)) {
      for (const p of this.parts.values()) {
        if (p.shape !== hit && !p.elements?.some((el) => el.contains(hit))) continue;
        const [, , w, h] = this.bounds(p);
        if (!best || w * h < best.area) best = { id: p.id, area: w * h };
      }
    }
    return best?.id ?? null;
  }

  /** [x, y, width, height] of a part, in the picture's units. */
  bounds(part) {
    const { shape, elements } = part;
    const points = [];
    const toPicture = this.shapes.getScreenCTM()?.inverse();
    for (const el of shape ? [shape] : elements) {
      const matrix = el.getScreenCTM();
      if (!matrix || !toPicture) continue;
      const b = el.getBBox();
      if (!b.width && !b.height) continue;
      const m = toPicture.multiply(matrix);
      for (const [x, y] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]) points.push(new DOMPoint(x, y).matrixTransform(m));
    }
    if (!points.length) return this.full;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
  }

  // ---- looks -------------------------------------------------------------------------------------

  /** @param {Array<{id, action}>} active parts with a hover or click action on, the last one winning */
  setActive(active) {
    this.active = active;
    // Everything goes back to how the file has it, then the YAML's looks and the active actions go on top.
    for (const { el } of this.named || []) if (el.dotStyle !== undefined) el.setAttribute('style', el.dotStyle);
    for (const [el, opacity] of this.faded || []) el.style.opacity = opacity;
    this.faded = new Map();
    this.content.removeAttribute('mask');
    this.mask?.remove();

    for (const p of this.parts.values()) {
      const look = { ...p.def };
      const on = active.filter((a) => a.id === p.id);
      for (const { action } of on) for (const [k, v] of Object.entries(action)) if (v !== undefined) look[k] = v;
      const highlight = on.some((a) => a.action.highlight);
      const color = look.color || RED;
      if (p.shape) {
        p.shape.style.fill = highlight ? color : 'transparent';
        p.shape.style.fillOpacity = 0.25;
        p.shape.style.stroke = highlight ? color : 'none';
        p.shape.style.strokeWidth = 3;
      } else {
        for (const el of p.elements) {
          if (look.visible !== undefined) el.style.display = look.visible ? 'inline' : 'none';
          if (look.opacity !== undefined) el.style.opacity = look.opacity;
          if (highlight) this.glow(el, color);
        }
      }
      p.label.hidden = !look.label || look.visible === false;
      p.label.firstChild.textContent = look.label ?? '';
      p.label.style.setProperty('--part-color', look.color || '');
      p.label.classList.toggle('is-active', on.length > 0);
    }
    if (active.some((a) => a.action.fade)) this.fade(active.map((a) => this.parts.get(a.id)));
    this.place();
  }

  /** Light around something in the SVG, the same width whatever its own scale is. */
  glow(el, color) {
    const m = el.getScreenCTM();
    const all = this.shapes.getScreenCTM();
    if (!m || !all) return;
    const scale = Math.sqrt(Math.abs((m.a * m.d - m.b * m.c) / (all.a * all.d - all.b * all.c))) || 1;
    const size = (Math.max(this.box[2], this.box[3]) * 0.004) / scale;
    const own = getComputedStyle(el).filter;
    el.style.filter = `${own === 'none' ? '' : own} drop-shadow(0 0 ${size}px ${color}) drop-shadow(0 0 ${size}px ${color}) drop-shadow(0 0 ${size * 2}px ${color})`;
  }

  /** Everything but these parts goes see-through. */
  fade(parts) {
    const keep = parts.flatMap((p) => p.elements || []);
    if (parts.some((p) => p.shape)) {
      const [x, y, width, height] = this.full;
      const id = `dot-image-mask-${++masks}`;
      this.mask = make('mask', { id, maskUnits: 'userSpaceOnUse', x, y, width, height });
      this.mask.append(make('rect', { x, y, width, height, fill: '#fff', 'fill-opacity': FADED }));
      for (const p of parts) {
        const [bx, by, bw, bh] = this.bounds(p);
        const hole = p.shape ? p.shape.cloneNode() : make('rect', { x: bx, y: by, width: bw, height: bh });
        hole.setAttribute('style', 'fill: #fff');
        this.mask.append(hole);
      }
      this.svg.append(this.mask);
      this.content.setAttribute('mask', `url(#${id})`);
      return;
    }
    const walk = (parent) => {
      for (const el of parent.children) {
        if (!el.style || el.localName === 'defs' || el.localName === 'style' || keep.includes(el)) continue;
        if (keep.some((k) => el.contains(k))) walk(el);
        else {
          this.faded.set(el, el.style.opacity);
          el.style.opacity = FADED;
        }
      }
    };
    walk(this.content);
  }

  // ---- views -------------------------------------------------------------------------------------

  get zoomed() {
    return this.box[2] < this.full[2] * 0.999;
  }

  setBox(box) {
    this.box = box;
    this.svg.setAttribute('viewBox', box.join(' '));
    // Zoomed in, a finger moves the picture; otherwise it swipes to the next slide.
    this.host.toggleAttribute('data-prevent-swipe', this.zoomed);
    this.place();
  }

  /** How the picture sits in the element: its scale and offset, in CSS pixels. */
  fitting() {
    const { clientWidth: w, clientHeight: h } = this.surface;
    const [x, y, bw, bh] = this.box;
    const scale = Math.min(w / bw, h / bh) || 1;
    return { scale, left: (w - bw * scale) / 2 - x * scale, top: (h - bh * scale) / 2 - y * scale };
  }

  /** The place under the pointer, in the picture's units. */
  pointAt(e) {
    const r = this.surface.getBoundingClientRect(); // slides are scaled with CSS
    const { scale, left, top } = this.fitting();
    return [
      (((e.clientX - r.left) / r.width) * this.surface.clientWidth - left) / scale,
      (((e.clientY - r.top) / r.height) * this.surface.clientHeight - top) / scale,
    ];
  }

  /** Put the labels where their parts are. */
  place() {
    if (!this.surface.clientWidth) return;
    const { scale, left, top } = this.fitting();
    for (const p of this.parts.values()) {
      if (p.label.hidden) continue;
      const [x, y, w, h] = this.bounds(p);
      const at = p.def.labelAt || [x + w / 2, y + h / 2];
      p.label.style.left = `${at[0] * scale + left}px`;
      p.label.style.top = `${at[1] * scale + top}px`;
    }
  }

  show(view, animate = true) {
    let box = this.full;
    if (view?.box) box = view.box;
    else if (view?.fit) {
      const part = this.parts.get(view.fit) || this.addPart(view.fit);
      if (part) {
        const [x, y, w, h] = this.bounds(part);
        box = [x - w * 0.15, y - h * 0.15, w * 1.3, h * 1.3];
      }
    }
    // Same shape as the whole picture, so nothing beside it shows; and never further out than all of it.
    const k = Math.min(Math.max(box[2] / this.full[2], box[3] / this.full[3]) / (view?.zoom ?? 1), 1);
    this.flyTo(this.inside([box[0] + box[2] / 2 - (this.full[2] * k) / 2, box[1] + box[3] / 2 - (this.full[3] * k) / 2, this.full[2] * k, this.full[3] * k]), animate);
  }

  /** Slide a view back over the picture. */
  inside([x, y, w, h]) {
    const [fx, fy, fw, fh] = this.full;
    return [Math.min(Math.max(x, fx), fx + fw - w), Math.min(Math.max(y, fy), fy + fh - h), w, h];
  }

  zoomAt([x, y], factor) {
    cancelAnimationFrame(this.frame);
    const [bx, by, w] = this.box;
    const next = Math.min(Math.max(w * factor, this.full[2] / 40), this.full[2]);
    const k = next / w;
    this.setBox(this.inside([x - (x - bx) * k, y - (y - by) * k, next, this.box[3] * k]));
  }

  flyTo(box, animate = true) {
    cancelAnimationFrame(this.frame);
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return this.setBox(box);
    const from = this.box;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(Math.max((now - start) / 400, 0), 1);
      const k = 1 - (1 - t) ** 3;
      this.setBox(from.map((v, i) => v + (box[i] - v) * k));
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  /** What to write in the YAML file for the place under the pointer. */
  describe(e) {
    const names = [];
    const hit = this.root.elementsFromPoint(e.clientX, e.clientY).find((el) => this.content.contains(el));
    for (const n of this.named || []) if (hit && n.el.contains(hit)) names.unshift(n.names.at(-1));
    const at = this.pointAt(e).map((n) => Number(n.toPrecision(4)));
    return `${names.length ? `match: ${names.join('  <  ')}\n` : ''}at: ${JSON.stringify(at)}`;
  }
}
