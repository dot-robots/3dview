// <dot-image src="board.yaml"> (or .svg, .webp...) and the words linked to it: [the camera](image:camera).
import { parseImage } from './config.js';
import { LinkedView } from './linked.js';
import { Picture } from './picture.js';

const printing = () => document.documentElement.matches('.reveal-print, .print-pdf');

class DotImage extends LinkedView {
  static prefix = 'image:';

  connectedCallback() {
    if (this.started) return; // reveal.js moves slides around to print them
    this.started = true;
    if (printing()) return void this.load();
    // Pictures can be many megabytes: only read one when its slide is shown.
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      this.load();
    });
    seen.observe(this);
  }

  async load() {
    this.addNotes();
    const src = this.getAttribute('src') || '';
    try {
      const url = new URL(src, document.baseURI);
      let text = `image: ${JSON.stringify(url.href)}`; // a picture on its own needs no YAML
      if (/\.ya?ml$/i.test(url.pathname)) {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
      }
      const config = parseImage(text);
      const picture = new Picture(this, config);
      await picture.load(new URL(config.image, url));
      if (config.background) this.style.background = config.background;
      this.scene = picture;
      this.listen();
      new ResizeObserver(() => picture.place()).observe(this);
      picture.show(config.view, false);
      this.relink();
      if (config.inspect) this.note.textContent = 'inspect: point at the picture, click to mark points';
      dispatchEvent(new Event('resize')); // its height is known now: reveal.js centres the slide again
    } catch (err) {
      this.fail([`${src || 'dot-image needs a src'}: ${err.message}`]);
    }
  }

  saveView() { return this.scene.box; }
  restoreView(box) { this.scene.flyTo(box); }

  listen() {
    const { scene } = this;
    const surface = scene.surface;
    let drag = null;
    let dragged = false;
    const marks = [];
    const fingers = new Map(); // id -> where it is
    const between = () => { // two fingers: the place in the middle, and how far apart they are
      const [a, b] = [...fingers.values()];
      return { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2, apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1 };
    };
    surface.addEventListener('pointermove', (e) => {
      if (fingers.size === 2 && fingers.has(e.pointerId)) {
        const before = between();
        const [x, y] = scene.pointAt(before);
        fingers.set(e.pointerId, e);
        const now = between();
        scene.zoomAt(scene.pointAt(now), before.apart / now.apart);
        const [nowX, nowY] = scene.pointAt(now);
        scene.setBox(scene.inside([scene.box[0] + x - nowX, scene.box[1] + y - nowY, scene.box[2], scene.box[3]])); // what's between the fingers stays there
        return;
      }
      if (drag) {
        const [x, y] = scene.pointAt(e);
        dragged ||= Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) > 4;
        if (dragged) scene.setBox(scene.inside([scene.box[0] + drag.at[0] - x, scene.box[1] + drag.at[1] - y, scene.box[2], scene.box[3]]));
        return;
      }
      this.hover(scene.partAt(e), true);
      if (scene.config.inspect) this.note.textContent = [scene.describe(e), ...marks].join('\n');
    });
    surface.addEventListener('pointerleave', () => { if (!drag) this.hover(null, true); });
    surface.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') fingers.set(e.pointerId, e);
      if (fingers.size > 1) {
        drag = null;
        dragged = true; // not a click
        return;
      }
      dragged = false;
      if (e.button !== 0 || !scene.zoomed) return;
      cancelAnimationFrame(scene.frame);
      drag = { clientX: e.clientX, clientY: e.clientY, at: scene.pointAt(e) };
      surface.setPointerCapture(e.pointerId);
    });
    for (const end of ['pointerup', 'pointercancel']) surface.addEventListener(end, (e) => {
      drag = null;
      fingers.delete(e.pointerId);
    });
    surface.addEventListener('click', (e) => {
      if (dragged) return;
      this.pin(scene.partAt(e));
      if (!scene.config.inspect) return;
      this.points = [...(this.points || []), scene.pointAt(e).map((n) => Number(n.toPrecision(4)))];
      const [xs, ys] = [0, 1].map((i) => this.points.map((p) => p[i]));
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      const size = [Math.max(...xs) - x, Math.max(...ys) - y].map((n) => Number(n.toPrecision(4)));
      marks.splice(0, 2, `outline: ${JSON.stringify(this.points)}`, `box: ${JSON.stringify([x, y, ...size])}`);
      this.note.textContent = [scene.describe(e), ...marks].join('\n');
      console.log(marks.join('\n'));
    });
    surface.addEventListener('dblclick', () => {
      this.points = [];
      marks.length = 0;
      scene.show(scene.config.view);
    });
    surface.addEventListener('wheel', (e) => {
      e.preventDefault();
      scene.zoomAt(scene.pointAt(e), Math.exp(e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    }, { passive: false });
  }
}

customElements.define('dot-image', DotImage);
