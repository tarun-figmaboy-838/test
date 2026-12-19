// A time-based sequence: timed one-shot events plus continuous spans. It only advances when the host loop feeds it
// time (so pause freezes it), and skip() runs every remaining event and span to its end in order, so a skipped
// sequence leaves exactly the same end state as one played to the finish.

export type Ease = (u: number) => number;

export const easeLinear: Ease = (u) => u;
export const easeOut: Ease = (u) => 1 - (1 - u) * (1 - u) * (1 - u);
export const easeIn: Ease = (u) => u * u * u;
export const easeInOut: Ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
export const easeSine: Ease = (u) => 0.5 - 0.5 * Math.cos(Math.PI * u);

interface At { time: number; fn: () => void; fired: boolean; order: number }
interface Span { from: number; to: number; fn: (u: number, dt: number) => void; ease: Ease; done: boolean; order: number }

export class Seq {
  t = 0;
  private ats: At[] = [];
  private spans: Span[] = [];
  private finished = false;
  private cancelled = false;
  private order = 0;
  private endFns: (() => void)[] = [];
  /** Extra time after the last event/span before the sequence counts as finished. */
  tail = 0;

  constructor(readonly name = 'seq') {}

  get duration(): number {
    let d = 0;
    for (const a of this.ats) d = Math.max(d, a.time);
    for (const s of this.spans) d = Math.max(d, s.to);
    return d + this.tail;
  }

  get done(): boolean {
    return this.finished || this.cancelled;
  }

  /** Run fn once when the sequence reaches `time` seconds. */
  at(time: number, fn: () => void): this {
    this.ats.push({ time, fn, fired: false, order: this.order++ });
    return this;
  }

  /** Call fn(u) every frame between from and to, u eased 0..1; always ends with fn(1). */
  span(from: number, to: number, fn: (u: number, dt: number) => void, ease: Ease = easeLinear): this {
    this.spans.push({ from, to: Math.max(to, from + 1e-6), fn, ease, done: false, order: this.order++ });
    return this;
  }

  onEnd(fn: () => void): this {
    this.endFns.push(fn);
    return this;
  }

  update(dt: number): void {
    if (this.done) return;
    const prev = this.t;
    this.t += Math.max(0, dt);
    this.step(prev, this.t, dt);
    if (this.t >= this.duration) this.finish();
  }

  private step(prev: number, now: number, dt: number): void {
    // Interleave spans and events by time so state changes happen in authored order: an event that sets something
    // up runs before a span starting at the same moment (ties go to whichever was authored first), and a span that
    // was already running updates before any event that falls later in this frame.
    type Item = { time: number; order: number; run: () => void };
    const items: Item[] = [];
    for (const s of this.spans) {
      if (s.done || now < s.from) continue;
      items.push({ time: Math.max(s.from, prev), order: s.order, run: () => {
        const u = Math.min(1, (now - s.from) / (s.to - s.from));
        s.fn(s.ease(u), dt);
        if (u >= 1) s.done = true;
      } });
    }
    for (const a of this.ats) {
      if (a.fired || a.time > now) continue;
      items.push({ time: a.time, order: a.order, run: () => { a.fired = true; a.fn(); } });
    }
    items.sort((a, b) => a.time - b.time || a.order - b.order);
    for (const it of items) {
      if (this.cancelled) return;
      it.run();
    }
  }

  /** Jump to the end: all remaining spans settle at 1 and all remaining events fire, in time order. */
  skip(): void {
    if (this.done) return;
    type Item = { time: number; order: number; run: () => void };
    const items: Item[] = [];
    for (const s of this.spans) if (!s.done) items.push({ time: s.to, order: s.order, run: () => { s.fn(1, 0); s.done = true; } });
    for (const a of this.ats) if (!a.fired) items.push({ time: a.time, order: a.order, run: () => { a.fired = true; a.fn(); } });
    items.sort((a, b) => a.time - b.time || a.order - b.order);
    for (const it of items) {
      if (this.cancelled) return;
      it.run();
    }
    this.t = this.duration;
    this.finish();
  }

  /** Stop without running anything further (stale or replaced sequence). */
  cancel(): void {
    this.cancelled = true;
  }

  private finish(): void {
    if (this.finished || this.cancelled) return;
    this.finished = true;
    for (const fn of this.endFns) fn();
  }
}
