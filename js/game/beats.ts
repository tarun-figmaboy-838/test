// A cinematic written on a "story" clock (its motion is a pure function of story time) and played on a slower
// screen clock cut into shots. Each shot lasts at least its minimum and long enough for the lines spoken in it, so
// the voice, the caption and the picture stay together and a line never runs over the next one.
//
//   const tl = new Timeline([{ to: 3.2, min: 8 }, { to: 4.9, min: 6 }], cues, lineSeconds);
//   tl.at(q, 3.35, openDoor);               // an event at story time 3.35
//   tl.span(q, 3.2, 4.9, (u) => …);          // a move across the shot, u in story time
//   tl.speak(q, say);                        // every cue, at its screen time
//
// Story time is warped piecewise-linearly: inside a shot everything runs at the same (slower) rate.

import { Seq, type Ease, easeLinear } from './sequence';
import { LINE_GAP } from '../ui/captions';

export interface Shot {
  /** story time at which this shot ends (shots follow one another from story time 0) */
  to: number;
  /** shortest screen time this shot may take, s */
  min: number;
}

export interface Cue {
  /** story time the line belongs to (it starts there, or right after the line before it) */
  at: number;
  key: string;
  speaker: string | null;
  who?: string;
}

export class Timeline {
  /** knots: story time -> screen time */
  private s: number[] = [0];
  private r: number[] = [0];
  readonly lines: { t: number; cue: Cue }[] = [];

  constructor(shots: Shot[], cues: Cue[], seconds: (key: string) => number, readonly tail = 0) {
    const sorted = cues.slice().sort((a, b) => a.at - b.at);
    let from = 0, R = 0, free = 0; // free: screen time when the next line may start
    for (const shot of shots) {
      const inShot = sorted.filter((c) => c.at >= from && c.at < shot.to);
      const len = Math.max(1e-3, shot.to - from);
      let L = shot.min;
      let placed: { t: number; cue: Cue }[] = [];
      for (let iter = 0; iter < 8; iter++) {
        placed = [];
        let f = free, end = R;
        for (const cue of inShot) {
          const t = Math.max(R + ((cue.at - from) / len) * L, f);
          placed.push({ t, cue });
          f = t + seconds(cue.key) + LINE_GAP;
          end = f;
        }
        // every line in this shot ends inside it
        const need = end - R;
        if (need <= L + 1e-3) break;
        L = need;
      }
      this.lines.push(...placed);
      if (placed.length) free = placed[placed.length - 1].t + seconds(placed[placed.length - 1].cue.key) + LINE_GAP;
      R += L;
      from = shot.to;
      this.s.push(from);
      this.r.push(R);
    }
    // cues after the last shot follow on
    for (const cue of sorted.filter((c) => c.at >= from)) {
      const t = Math.max(R, free);
      this.lines.push({ t, cue });
      free = t + seconds(cue.key) + LINE_GAP;
    }
  }

  /** Screen time of the end of the last shot (plus any trailing lines). */
  get duration(): number {
    const last = this.lines.length ? this.lines[this.lines.length - 1].t : 0;
    return Math.max(this.r[this.r.length - 1], last) + this.tail;
  }

  /** Story -> screen. */
  real(t: number): number {
    const { s, r } = this;
    if (t <= 0) return 0;
    for (let i = 1; i < s.length; i++) if (t <= s[i]) return r[i - 1] + ((t - s[i - 1]) / (s[i] - s[i - 1])) * (r[i] - r[i - 1]);
    return r[r.length - 1] + (t - s[s.length - 1]);
  }

  /** Screen -> story. */
  story(t: number): number {
    const { s, r } = this;
    if (t <= 0) return 0;
    for (let i = 1; i < r.length; i++) if (t <= r[i]) return s[i - 1] + ((t - r[i - 1]) / Math.max(1e-6, r[i] - r[i - 1])) * (s[i] - s[i - 1]);
    return s[s.length - 1] + (t - r[r.length - 1]);
  }

  at(q: Seq, t: number, fn: () => void): void {
    q.at(this.real(t), fn);
  }

  /** fn(u) with u measured in story time, so a move keeps its authored shape at the slower pace. */
  span(q: Seq, a: number, b: number, fn: (u: number, dt: number) => void, ease: Ease = easeLinear): void {
    const ra = this.real(a), rb = this.real(b);
    q.span(ra, rb, (u, dt) => {
      const st = this.story(ra + u * (rb - ra));
      fn(ease(Math.min(1, Math.max(0, (st - a) / Math.max(1e-6, b - a)))), dt);
    });
  }

  /** Schedule every line at its screen time; `before` runs at the same moment (a gesture, a radio chirp). */
  speak(q: Seq, say: (cue: Cue) => void, before?: (cue: Cue) => void): void {
    for (const { t, cue } of this.lines) q.at(t, () => { before?.(cue); say(cue); });
    q.at(this.duration, () => undefined);
  }
}
