// Captions and spoken lines. One line at a time, left-aligned; a line never overlaps the next. A recorded clip (by
// the same key, see js/i18n.js) plays when one exists and sound is on; otherwise the caption alone carries the line.
// The caption's words light up as they are spoken: from the clip's word times (tools/vo/build_vo.mjs), following
// the clip as it plays, or at reading pace when there is no clip.

import { h } from './dom';
import { gsap, isReduced } from './motion';

export interface Line {
  /** Text key of the speaker's role (spkPilot, spkBase …), or null for the narrator. */
  speaker: string | null;
  key: string;
  /** A person's name shown as the speaker instead (names are data, not text keys). */
  who?: string;
}

export interface SpeechHooks {
  /** Play a clip; return its handle or null when there is no recording. */
  play(key: string): HTMLAudioElement | null;
  duck(on: boolean): void;
}

/** How long the caption stays after the words end. Cinematics leave at least LINE_GAP between lines, so a line
 * has always gone before the next one starts. */
export const LINE_HOLD = 0.3;
export const LINE_GAP = 0.35;

/** How long a line is spoken: its recording, or a reading-pace estimate when it has none. */
export function lineSeconds(key: string): number {
  const c = I18n.voiceClip(key);
  return c && c.seconds > 0 ? c.seconds : Captions.seconds(T(key));
}

interface Current {
  node: HTMLElement;
  words: HTMLElement[];
  starts: number[];
  lit: number;
  audio: HTMLAudioElement | null;
  /** seconds since the line started (game time) */
  t: number;
  spoken: number;
  done?: () => void;
}

export class Captions {
  readonly el: HTMLElement;
  private queue: { line: Line; done?: () => void }[] = [];
  private current: Current | null = null;
  private visible = true;

  constructor(parent: HTMLElement, private speech: SpeechHooks) {
    this.el = h('div', { class: 'captions', 'aria-live': 'polite', 'data-testid': 'captions' });
    parent.appendChild(this.el);
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.el.classList.toggle('captions--off', !on);
  }

  /**
   * Queue a line; `done` runs when it has finished (or was cleared). With `interrupt`, whatever is speaking or
   * waiting gives way at once: for lines that answer the player's own action, which must never lag behind it.
   */
  say(line: Line, done?: () => void, interrupt = false): void {
    if (interrupt) { this.dropQueue(); this.finishCurrent(false); }
    // A line that has finished speaking and is only holding on screen gives way to the next at once.
    else if (this.current && this.current.t >= this.current.spoken && (!this.current.audio || this.current.audio.ended)) this.finishCurrent(false);
    this.queue.push({ line, done });
    if (!this.current) this.next();
  }

  get busy(): boolean {
    return !!this.current || this.queue.length > 0;
  }

  /** The key being spoken now, if any. */
  get speaking(): string | null {
    return this.current?.node.dataset.key ?? null;
  }

  /** Reading pace for a line with no recording. */
  static seconds(text: string): number {
    const words = text.trim().split(/\s+/).length;
    return Math.max(1.8, 0.75 + words * 0.36);
  }

  private next(): void {
    const item = this.queue.shift();
    if (!item) { this.current = null; this.speech.duck(false); return; }
    const { line } = item;
    const text = T(line.key);
    const who = line.who ?? (line.speaker ? T(line.speaker) : null);
    const parts = text.trim().split(/\s+/);
    const words = parts.map((w) => h('span', { class: 'caption__w', text: w }));
    const body = h('span', { class: 'caption__text' });
    words.forEach((w, i) => { if (i) body.append(' '); body.append(w); });
    const node = h('p', { class: 'caption', 'data-key': line.key }, who ? h('span', { class: 'caption__who', text: who }) : null, body);
    this.el.appendChild(node);
    if (!isReduced()) gsap.fromTo(node, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power3.out' });
    const audio = this.speech.play(line.key);
    if (audio) this.speech.duck(true);
    const clip = I18n.voiceClip(line.key);
    const spoken = lineSeconds(line.key);
    const starts = clip?.words && clip.words.length === parts.length ? clip.words : paced(parts, spoken);
    this.current = { node, words, starts, lit: 0, audio, t: 0, spoken, done: item.done };
    if (audio) {
      audio.addEventListener('loadedmetadata', () => {
        const c = this.current;
        if (c?.audio === audio && Number.isFinite(audio.duration) && !(clip && clip.seconds > 0)) c.spoken = Math.max(c.spoken, audio.duration);
      }, { once: true });
    }
    this.light();
    void this.visible;
  }

  /** Advance with game-time seconds (frozen while paused). */
  update(dt: number): void {
    const c = this.current;
    if (!c) return;
    c.t += dt;
    this.light();
    const a = c.audio;
    // The voice is the clock while it plays (it can't be skipped mid-word); a clip that never starts, for instance
    // when the browser blocks sound, is given up a second after its time.
    const playing = !!a && !a.ended && !a.paused && !a.error;
    if (c.t >= c.spoken + LINE_HOLD && (!playing || c.t > c.spoken + 1.2)) this.finishCurrent(true);
  }

  /** Light every word whose time has come. */
  private light(): void {
    const c = this.current;
    if (!c) return;
    const a = c.audio;
    const t = a && !a.paused && a.currentTime > 0 ? a.currentTime : c.t;
    while (c.lit < c.words.length && c.starts[c.lit] <= t + 0.04) c.words[c.lit++].classList.add('caption__w--on');
  }

  private finishCurrent(advance: boolean): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    try { c.audio?.pause(); } catch { /* ignore */ }
    const node = c.node;
    if (isReduced() || !advance) node.remove();
    else gsap.to(node, { opacity: 0, duration: 0.15, ease: 'power2.in', onComplete: () => node.remove() });
    c.done?.();
    if (advance) this.next();
  }

  pauseAudio(on: boolean): void {
    const a = this.current?.audio;
    if (!a || a.ended) return;
    try { if (on) a.pause(); else void a.play().catch(() => undefined); } catch { /* ignore */ }
  }

  private dropQueue(): void {
    this.queue = [];
  }

  /** Drop everything (skip, retry, home): pending lines never play later. */
  clear(): void {
    this.dropQueue();
    const c = this.current;
    this.current = null;
    if (c) { try { c.audio?.pause(); } catch { /* ignore */ } c.node.remove(); }
    this.speech.duck(false);
  }
}

/** Word start times at speaking pace, by word length, across `seconds`. */
function paced(words: string[], seconds: number): number[] {
  const w = words.map((x) => 1.5 + x.replace(/[^\p{L}\p{N}]/gu, '').length + (/[,.!?:;]$/.test(x) ? 2 : 0));
  const total = w.reduce((s, v) => s + v, 0);
  const span = Math.max(0.1, seconds - 0.25);
  let at = 0.05;
  return w.map((v) => { const s = at; at += (span * v) / total; return +s.toFixed(2); });
}
