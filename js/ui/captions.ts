// Captions and spoken lines. One line at a time, left-aligned; a line never overlaps the next. A recorded clip (by
// the same key, see js/i18n.js) plays when one exists and sound is on; otherwise the caption alone carries the line.

import { h } from './dom';
import { gsap, isReduced } from './motion';

export interface Line {
  speaker: string | null;
  key: string;
}

export interface SpeechHooks {
  /** Play a clip; return its handle or null when there is no recording. */
  play(key: string): HTMLAudioElement | null;
  duck(on: boolean): void;
}

export class Captions {
  readonly el: HTMLElement;
  private queue: { line: Line; done?: () => void }[] = [];
  private current: { node: HTMLElement; audio: HTMLAudioElement | null; left: number; done?: () => void } | null = null;
  private visible = true;

  constructor(parent: HTMLElement, private speech: SpeechHooks) {
    this.el = h('div', { class: 'captions', 'aria-live': 'polite', 'data-testid': 'captions' });
    parent.appendChild(this.el);
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.el.classList.toggle('captions--off', !on);
  }

  /** Queue a line; `done` runs when it has finished (or was cleared). */
  say(line: Line, done?: () => void): void {
    this.queue.push({ line, done });
    if (!this.current) this.next();
  }

  get busy(): boolean {
    return !!this.current || this.queue.length > 0;
  }

  static seconds(text: string): number {
    const words = text.trim().split(/\s+/).length;
    return Math.max(1.8, 0.75 + words * 0.36);
  }

  private next(): void {
    const item = this.queue.shift();
    if (!item) { this.current = null; this.speech.duck(false); return; }
    const text = T(item.line.key);
    const node = h('p', { class: 'caption' }, item.line.speaker ? h('span', { class: 'caption__who', text: T(item.line.speaker) }) : null, h('span', { text }));
    this.el.appendChild(node);
    if (!isReduced()) gsap.fromTo(node, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power3.out' });
    const audio = this.speech.play(item.line.key);
    if (audio) this.speech.duck(true);
    let left = Captions.seconds(text);
    if (audio) {
      audio.addEventListener('loadedmetadata', () => { if (Number.isFinite(audio.duration) && this.current?.audio === audio) this.current.left = Math.max(left, audio.duration + 0.25); }, { once: true });
    }
    this.current = { node, audio, left, done: item.done };
    void this.visible;
  }

  /** Advance with game-time seconds (frozen while paused). */
  update(dt: number): void {
    const c = this.current;
    if (!c) return;
    c.left -= dt;
    if (c.left <= 0) this.finishCurrent();
  }

  private finishCurrent(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    try { c.audio?.pause(); } catch { /* ignore */ }
    const node = c.node;
    if (isReduced()) node.remove();
    else gsap.to(node, { opacity: 0, duration: 0.15, ease: 'power2.in', onComplete: () => node.remove() });
    c.done?.();
    this.next();
  }

  pauseAudio(on: boolean): void {
    const a = this.current?.audio;
    if (!a) return;
    try { if (on) a.pause(); else void a.play().catch(() => undefined); } catch { /* ignore */ }
  }

  /** Drop everything (skip, retry, home): pending lines never play later. */
  clear(): void {
    const pending = this.queue;
    this.queue = [];
    const c = this.current;
    this.current = null;
    if (c) { try { c.audio?.pause(); } catch { /* ignore */ } c.node.remove(); }
    this.speech.duck(false);
    void pending;
  }
}
