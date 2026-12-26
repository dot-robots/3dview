// How quickly the 3D view is drawn. It's only drawn when something changed, so a pause isn't a slow frame.

const PAUSE = 1000; // ms
const KEPT = 120;

export class FrameLog {
  constructor() {
    this.frames = [];
  }

  /** at: when it started. ms: how long the processor was busy with it. */
  add(frame) {
    this.frames.push(frame);
    if (this.frames.length > KEPT) this.frames.shift();
  }

  /** The last second of drawing: { fps, slowest, ms } (null without two frames in a row), last: the last frame, gaps: ms from frame to frame. */
  read(now) {
    const last = this.frames.at(-1) || null;
    const gaps = [];
    for (let i = this.frames.length - 1; i > 0; i--) {
      const gap = this.frames[i].at - this.frames[i - 1].at;
      if (gap >= PAUSE) break;
      gaps.unshift(gap);
    }
    let recent = 0;
    let time = 0;
    while (recent < gaps.length && time < 1000) time += gaps[gaps.length - ++recent];
    const still = !last || now - last.at > PAUSE;
    if (!recent) return { fps: null, slowest: null, ms: last?.ms ?? null, last, gaps, still };
    const busy = this.frames.slice(-recent).map((f) => f.ms);
    return { fps: (recent * 1000) / time, slowest: Math.max(...gaps.slice(-recent)), ms: busy.reduce((a, b) => a + b, 0) / recent, last, gaps, still };
  }
}
