// The world's axes as the camera sees them, in a corner of the view like in CAD programs.
import * as THREE from 'three';

const SIZE = 88; // px
const REACH = 30;
const MARGIN = 12;
const AXES = [['X', '#d63333', [1, 0, 0]], ['Y', '#238a40', [0, 1, 0]], ['Z', '#2f6fd0', [0, 0, 1]]].map(([name, color, to]) => ({ name, color, to: new THREE.Vector3(...to) }));
const clamp = (v) => Math.min(1, Math.max(0, v));

export class ViewAxes {
  constructor(container, { at, onMove = () => {} }) {
    const el = document.createElement('div');
    this.el = el;
    el.className = 'view-axes';
    el.tabIndex = 0;
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', 'The directions of the world’s x, y and z axes. Move this with the arrow keys.');
    el.title = 'The world’s axes. Drag to move, double-click to put back.';
    el.style.cssText = `position:absolute; z-index:4; width:${SIZE}px; height:${SIZE}px; border-radius:50%; cursor:grab; touch-action:none; user-select:none;`;
    el.innerHTML = `<svg viewBox="${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}" width="100%" height="100%">${AXES.map(({ name, color }) => `
      <g><line stroke="${color}" stroke-width="3" stroke-linecap="round"/><circle r="8.5" fill="${color}"/><text text-anchor="middle" dy="3.8" fill="#fff" style="font:700 11px sans-serif">${name}</text></g>`).join('')}</svg>`;
    this.svg = el.firstChild;
    this.axes = [...this.svg.children].map((g, i) => ({ g, to: AXES[i].to }));
    container.appendChild(el);

    // Kept as a part of the room there is, so it stays in its corner when the view's size changes.
    const place = (next) => {
      at = next.map(clamp);
      el.style.left = `calc(${MARGIN}px + (100% - ${SIZE + MARGIN * 2}px) * ${at[0]})`;
      el.style.top = `calc(${MARGIN}px + (100% - ${SIZE + MARGIN}px - var(--view-axes-bottom, ${MARGIN}px)) * ${at[1]})`;
    };
    place(at);
    const moveBy = (dx, dy, from = at) => {
      const bottom = parseFloat(getComputedStyle(el).getPropertyValue('--view-axes-bottom')) || MARGIN;
      place([from[0] + dx / Math.max(1, container.clientWidth - SIZE - MARGIN * 2), from[1] + dy / Math.max(1, container.clientHeight - SIZE - MARGIN - bottom)]);
    };
    let grab = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      el.style.cursor = 'grabbing';
      grab = { x: e.clientX, y: e.clientY, at };
    });
    el.addEventListener('pointermove', (e) => grab && moveBy(e.clientX - grab.x, e.clientY - grab.y, grab.at));
    const drop = () => {
      if (!grab) return;
      const moved = grab.at !== at;
      grab = null;
      el.style.cursor = 'grab';
      if (moved) onMove(at);
    };
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    el.addEventListener('dblclick', () => {
      place([1, 1]);
      onMove(at);
    });
    el.addEventListener('keydown', (e) => {
      const by = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key];
      if (!by) return;
      e.preventDefault();
      moveBy(...by);
      onMove(at);
    });
  }

  /** Every frame. */
  update(camera) {
    if (this.turn?.equals(camera.quaternion)) return;
    this.turn = camera.quaternion.clone();
    const toView = this.turn.clone().invert();
    const seen = this.axes.map(({ g, to }) => ({ g, p: to.clone().applyQuaternion(toView) }));
    seen.sort((a, b) => a.p.z - b.p.z); // the nearest on top
    for (const { g, p } of seen) {
      const [x, y] = [p.x * REACH, -p.y * REACH];
      const [line, dot, text] = g.children;
      line.setAttribute('x2', x);
      line.setAttribute('y2', y);
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', y);
      text.setAttribute('x', x);
      text.setAttribute('y', y);
      g.style.opacity = p.z < -0.3 ? 0.6 : 1; // pointing away
      this.svg.appendChild(g);
    }
  }

  dispose() {
    this.el.remove();
  }
}
