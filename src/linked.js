// What <dot-3dview> and <dot-image> share: parts linked to words, lit up by pointing at either and kept on by a click.
import css from './style.css?inline';

const LINK = 'a[href^="3d:"], a[href^="image:"]';
const partId = (link) => {
  const id = link.getAttribute('href').replace(/^\w+:/, '');
  try { return decodeURIComponent(id); } catch { return id; }
};
/** Words and views work together when they're on the same slide (or page, outside slides). */
const scopeOf = (el) => el.closest('section:not(:has(> section))') || document;

/**
 * Subclasses set `scene` once loaded, with: parts (id -> {def}), errors, addPart(id), setColor(id, color),
 * setActive(active) and show(view); and have `static prefix`, saveView() and restoreView(view).
 */
export class LinkedView extends HTMLElement {
  get links() {
    return [...scopeOf(this).querySelectorAll(`a[href^="${this.constructor.prefix}"]`)];
  }

  /** Moved to another place in the page with moveBefore(): carry on as it was. */
  connectedMoveCallback() {}

  /** Match the words with the parts again, as when the text around it changed. */
  relink() {
    if (!this.scene) return;
    this.linkWords();
    this.apply();
    this.fail(this.scene.errors.map((e) => `${this.getAttribute('src')}: ${e}`));
  }

  /** The boxes for notes and mistakes. */
  addNotes() {
    this.hovered = this.pinned = this.back = this.view = this.ownErrors = null;
    this.note = this.appendChild(Object.assign(document.createElement('div'), { className: 'dot3d-note' }));
    this.problems = this.appendChild(Object.assign(document.createElement('div'), { className: 'dot3d-note dot3d-note--error' }));
    this.problems.setAttribute('role', 'alert');
  }

  fail(messages) {
    this.problems.textContent = messages.join('\n');
    for (const m of messages) console.error(m);
  }

  /** Words take their part's colour; a word with a colour of its own gives it to the part. */
  linkWords() {
    this.ownErrors ??= this.scene.errors.length; // the rest are about words
    this.scene.errors.length = this.ownErrors;
    const alone = scopeOf(this).querySelectorAll(this.localName).length === 1;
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
    const { parts } = this.scene;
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
      if (view && !this.view) this.back = this.saveView();
      if (view) this.scene.show(view);
      else if (this.back) this.restoreView(this.back);
      this.view = view;
    }
    for (const a of this.links) {
      const id = partId(a);
      if (!parts.has(id)) continue;
      a.classList.toggle('is-active', active.some((x) => x.id === id));
      a.setAttribute('aria-pressed', String(this.pinned === id));
    }
  }
}

const viewsFor = (link) => [...scopeOf(link).querySelectorAll('dot-3dview, dot-image')]
  .filter((v) => v instanceof LinkedView && link.getAttribute('href').startsWith(v.constructor.prefix));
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
