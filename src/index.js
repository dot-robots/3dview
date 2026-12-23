// <dot-3dview src="arm.yaml"> and the words linked to it: [the gripper](3d:gripper).
import { Viewer } from './viewer/viewer.js';
import { Scene } from './scene.js';
import { parseConfig } from './config.js';
import css from './style.css?inline';

const LINK = 'a[href^="3d:"]';
const partId = (link) => {
  const id = link.getAttribute('href').slice(3);
  try { return decodeURIComponent(id); } catch { return id; }
};
/** Words and views work together when they're on the same slide (or page, outside slides). */
const scopeOf = (el) => el.closest('section:not(:has(> section))') || document;
const round = (v) => `[${v.toArray().map((n) => Number(n.toPrecision(4))).join(', ')}]`;
const printing = () => document.documentElement.matches('.reveal-print, .print-pdf');

class Dot3DView extends HTMLElement {
  connectedCallback() {
    this.setAttribute('data-prevent-swipe', ''); // turning the model mustn't turn the slide
    elements.add(this);
  }

  disconnectedCallback() {
    elements.delete(this);
    this.unmount();
  }

  get links() {
    return [...scopeOf(this).querySelectorAll(LINK)];
  }

  isShown() {
    const r = this.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
      && this.checkVisibility({ visibilityProperty: true });
  }

  /** Runs a few times a second: only views on screen hold a WebGL context. */
  tick() {
    const shown = this.isShown();
    if (shown && !this.viewer) this.mount();
    else if (!shown && this.viewer) this.unmount();
    if (this.viewer) this.fitPage();
  }

  /** Follow the page's light or dark theme and its scale. */
  fitPage() {
    if (!this.viewer.renderer) return;
    // Light text means a dark page, whatever the theme is called.
    const [r, g, b] = (getComputedStyle(this).color.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
    const dark = r * 0.3 + g * 0.6 + b * 0.1 > 140;
    if (dark !== this.viewer.dark) {
      this.toggleAttribute('data-dark', dark);
      this.viewer.setTheme(dark);
    }
    // Slides are scaled with CSS, so draw at the size they really are.
    const ratio = Math.min((devicePixelRatio * this.getBoundingClientRect().width) / this.clientWidth, 3);
    if (Math.abs(ratio - this.viewer.renderer.getPixelRatio()) > 0.01) this.viewer.renderer.setPixelRatio(ratio);
  }

  mount() {
    this.hovered = this.pinned = this.back = null;
    this.note = this.appendChild(Object.assign(document.createElement('div'), { className: 'dot3d-note' }));
    this.problems = this.appendChild(Object.assign(document.createElement('div'), { className: 'dot3d-note dot3d-note--error' }));
    this.problems.setAttribute('role', 'alert');
    try {
      this.viewer = new Viewer(this, {
        onHover: (pick) => this.hoverModel(pick),
        onClick: (pick) => this.clickModel(pick),
        onDragJoint: (robot, name, value) => {
          this.scene.jointTargets.delete(name);
          robot.setValue(name, value);
        },
        onFrame: () => this.scene?.stepJoints(0.15),
      });
    } catch (err) {
      this.viewer = { disposed: true, dispose() {} }; // no WebGL: say so once
      this.fail([err.message]);
      this.ready = Promise.resolve();
      return;
    }
    this.viewer.renderer.domElement.addEventListener('dblclick', () => this.scene?.show(this.scene.config.view));
    this.ready = this.load(this.viewer);
  }

  async load(viewer) {
    const src = this.getAttribute('src') || '';
    try {
      const url = new URL(src, document.baseURI);
      let text = `model: ${JSON.stringify(url.href)}`; // a 3D file on its own needs no YAML
      if (/\.ya?ml$/i.test(url.pathname)) {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
      }
      const scene = new Scene(viewer, parseConfig(text), url);
      if (viewer.disposed) return;
      if (scene.config.background) this.style.background = scene.config.background;
      await scene.load();
      if (viewer.disposed) return;
      this.scene = scene;
      this.linkWords();
      this.apply();
      if (scene.errors.length) this.fail(scene.errors.map((e) => `${src}: ${e}`));
    } catch (err) {
      if (!viewer.disposed) this.fail([`${src || 'dot-3dview needs a src'}: ${err.message}`]);
    }
  }

  unmount() {
    if (!this.viewer) return;
    this.viewer.disposed = true;
    this.viewer.dispose();
    this.viewer = this.scene = null;
    this.replaceChildren();
    for (const a of this.links) a.classList.remove('is-active');
  }

  fail(messages) {
    this.problems.textContent = messages.join('\n');
    for (const m of messages) console.error(m);
  }

  /** Words take their part's colour; a word with a colour of its own gives it to the part. */
  linkWords() {
    const alone = scopeOf(this).querySelectorAll('dot-3dview').length === 1;
    for (const a of this.links) {
      const id = partId(a);
      const errors = this.scene.errors.length;
      if (!this.scene.parts.has(id) && !this.scene.addPart(id)) {
        if (!alone) this.scene.errors.length = errors; // it may be in the other view
        continue;
      }
      a.setAttribute('role', 'button');
      if (a.style.color) this.scene.setColor(id, getComputedStyle(a).color);
      const { color } = this.scene.parts.get(id).def;
      if (color) a.style.setProperty('--part-color', color);
    }
  }

  // ---- hover and click, from the words or the model ------------------------------------------------

  /** Show a part's hover action, from deck.js for example; null ends it. */
  hover(id, fromModel = false) {
    if (id === (this.hovered?.id ?? null)) return;
    this.hovered = id === null ? null : { id, fromModel };
    this.apply();
  }

  /** Keep a part's click action on until the next click; null ends it. */
  pin(id) {
    this.pinned = id === null || this.pinned === id ? null : id;
    this.apply();
  }

  apply() {
    if (!this.scene) return;
    const { parts, config } = this.scene;
    const active = [];
    if (parts.has(this.pinned)) active.push({ id: this.pinned, action: parts.get(this.pinned).def.click });
    if (this.hovered && this.hovered.id !== this.pinned && parts.has(this.hovered.id)) {
      const { view, joints, ...rest } = parts.get(this.hovered.id).def.hover;
      // Moving things under the pointer would end the hover that moved them.
      active.push({ id: this.hovered.id, action: this.hovered.fromModel ? rest : { view, joints, ...rest } });
    }
    this.scene.setActive(active);

    const view = active.findLast((a) => a.action.view)?.action.view ?? null;
    if (view !== (this.view ?? null)) {
      if (view && !this.view) this.back = this.viewer.cameraView;
      if (view) this.scene.show(view);
      else if (this.back) this.viewer.flyTo(this.back.position, this.back.target, true);
      this.view = view;
    }
    for (const a of this.links) {
      const id = partId(a);
      if (!parts.has(id)) continue;
      a.classList.toggle('is-active', active.some((x) => x.id === id));
      a.setAttribute('aria-pressed', String(this.pinned === id));
    }
    if (config.inspect && !this.note.textContent) this.note.textContent = 'inspect: point at the model, click to keep the values';
  }

  hoverModel(pick) {
    if (!this.scene || pick?.dragging) return;
    this.hover(pick ? this.scene.partOf(pick.object) : null, true);
    if (this.scene.config.inspect && pick) this.note.textContent = `${this.describe(pick)}${this.kept ? `\n\nclicked:\n${this.kept}` : ''}`;
  }

  clickModel(pick) {
    if (!this.scene) return;
    const id = pick ? this.scene.partOf(pick.object) : null;
    if (id === null) this.pin(null);
    else this.pin(id);
    if (this.scene.config.inspect && pick) {
      this.kept = this.describe(pick);
      console.log(this.kept);
      this.hoverModel(pick);
    }
  }

  /** What to write in the YAML file for the place under the pointer and the camera as it is. */
  describe(pick) {
    const names = [];
    for (let o = pick.object; o && o !== this.viewer.world; o = o.parent) {
      if (o.name && !names.includes(o.name)) names.push(o.name);
      if (pick.robot.links && o.userData.pick) { // a robot: the link is what matters
        names.push(pick.name);
        break;
      }
    }
    const { position, target } = this.viewer.cameraView;
    return `match: ${names.join('  <  ')}\nat: ${round(pick.point)}\nview: {from: ${round(position)}, to: ${round(target)}}`;
  }

  /** For printing: a picture in place of the live view, as a page of slides can need more contexts than there are. */
  async snapshot() {
    this.mount();
    await this.ready;
    if (!this.scene) return;
    this.fitPage();
    this.viewer.render();
    const img = Object.assign(new Image(), { src: this.viewer.renderer.domElement.toDataURL() });
    img.style.cssText = 'width:100%;height:100%';
    const labels = this.viewer.labels.domElement.cloneNode(true);
    this.unmount();
    this.append(img, labels);
  }
}

// ---- the page ----------------------------------------------------------------------------------------

const elements = new Set();
const printed = new WeakSet();
let busy = false;

async function tick() {
  if (busy || document.querySelector('.reveal.overview')) return; // the overview shows every slide at once
  if (!printing()) return elements.forEach((el) => el.tick());
  busy = true;
  for (const el of elements) {
    if (printed.has(el) || !el.closest('.pdf-page')) continue; // reveal.js moves slides into pages first
    printed.add(el);
    el.unmount();
    await el.snapshot();
  }
  busy = false;
}

const viewsFor = (link) => scopeOf(link).querySelectorAll('dot-3dview');
const linkAt = (e) => (e.target instanceof Element ? e.target.closest(LINK) : null);
for (const [on, off] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
  document.addEventListener(on, (e) => {
    const link = linkAt(e);
    if (link) for (const v of viewsFor(link)) v.hover(partId(link));
  });
  document.addEventListener(off, (e) => {
    const link = linkAt(e);
    if (link && !link.contains(e.relatedTarget)) for (const v of viewsFor(link)) v.hover(null);
  });
}
document.addEventListener('click', (e) => {
  const link = linkAt(e);
  if (!link) return;
  e.preventDefault();
  for (const v of viewsFor(link)) v.pin(partId(link));
});

document.head.appendChild(Object.assign(document.createElement('style'), { textContent: css }));
customElements.define('dot-3dview', Dot3DView);
// shortcut: checks 4 times a second what is on screen, as no event covers every way reveal.js hides a slide.
setInterval(tick, 250);
