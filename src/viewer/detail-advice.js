// How much detail to draw while something moves, from how long frames take then.

export const DETAILS = [75, 150, 300, 600, 1200, 2400, Infinity];
const SLOW = 40; // ms from frame to frame, 3 times in a row: too slow
const QUICK = 30; // ms: most of them under this is quick enough
const ENOUGH = 12; // frames to call it quick
// shortcut: until a simpler one was measured, a mesh is taken to have this many triangles for each detail across, squared.
const PER_DETAIL = 2;

export class DetailAdvice {
  constructor(onChange) {
    this.onChange = onChange;
    this.detail = Infinity; // the advice
    this.full = 0; // triangles
    this.forget();
  }

  forget() {
    this.tooMuch = Infinity; // the least detail that was too slow
    this.known = false; // whether tooMuch was measured
    this.trust = ENOUGH * 10; // quick frames it takes to believe that something too slow isn't any more; more each time, so it doesn't go back and forth
    this.start(null);
  }

  start(drawn) {
    Object.assign(this, { drawn, gaps: [], slow: 0, skip: 2 }); // the first ones may still be waiting for the graphics card to finish what was before
  }

  /** gap: ms from the start of a moving frame to that of the next one. detail: what it was drawn with (Infinity: all), triangles: how many that were. */
  add(gap, detail, triangles) {
    if (!triangles) return;
    if (detail === Infinity && Math.abs(triangles - this.full) > this.full * 0.25) {
      this.full = triangles; // something else is shown now
      this.forget();
    }
    if (detail !== this.drawn) this.start(detail);
    if (this.skip > 0 && gap <= SLOW * 3) {
      this.skip--;
      return;
    }
    this.gaps.push(gap);
    this.slow = gap > SLOW ? this.slow + 1 : 0;
    if (this.slow >= 3) this.tooSlow(detail, triangles);
    else if (this.gaps.length >= (this.known && detail >= this.tooMuch ? this.trust : ENOUGH)) {
      const middle = this.gaps.toSorted((a, b) => a - b)[this.gaps.length >> 1];
      if (middle <= QUICK) this.quick(detail);
      this.gaps = [];
    }
  }

  tooSlow(detail, triangles) {
    const gap = Math.min(...this.gaps.slice(-3));
    this.gaps = [];
    this.slow = 0;
    if (this.known && detail > this.tooMuch) return; // no news
    this.known = true;
    this.tooMuch = Math.min(this.tooMuch, detail);
    // The time goes with the triangles, and those with the detail squared.
    const fewer = Math.sqrt(QUICK / gap);
    const wanted = detail === Infinity ? Math.sqrt(triangles / PER_DETAIL) * fewer : detail * fewer;
    const best = DETAILS.findLast((d) => d <= wanted && d < detail) ?? DETAILS[0];
    if (best < this.detail) this.advise(best);
  }

  quick(detail) {
    if (this.known && detail >= this.tooMuch) {
      this.tooMuch = DETAILS.find((d) => d > detail) ?? Infinity;
      this.known = detail < Infinity && this.tooMuch < Infinity;
      this.trust *= 2;
    }
    const next = detail === Infinity ? Infinity : DETAILS.find((d) => d > detail);
    const best = this.known && next >= this.tooMuch ? DETAILS.findLast((d) => d <= detail) ?? DETAILS[0] : next;
    if (best > this.detail) this.advise(best);
  }

  advise(detail) {
    this.detail = detail;
    this.onChange(detail);
  }
}
