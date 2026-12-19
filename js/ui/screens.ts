// Title (S02), practice (S07), recap (S20), pause and settings (S21), confirmations, toasts and the Skip button.

import type { Route } from '../game/route';
import type { Settings } from '../game/save';
import { totalRescued, totalStars, type BestTable } from '../game/scoring';
import { relationWorking, sumText, type Teaching } from '../game/teaching';
import { Chart } from './chart';
import { starRow } from './desk';
import { clear, h, icon, onAction, s, Scope } from './dom';
import { drawPath, enter, gsap, isReduced, toast as toastAnim } from './motion';

// ------------------------------------------------------------------ title
export interface TitleActions {
  start(): void;
  continue(): void;
  settings(): void;
}

export class TitleScreen {
  readonly el: HTMLElement;
  private scope = new Scope();
  private cont: HTMLButtonElement;
  private notice: HTMLElement;

  constructor(parent: HTMLElement, actions: TitleActions) {
    const start = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'start' }, T('btnStart'), icon('arrow', 'icon arrow'));
    this.cont = h('button', { class: 'btn btn--outline btn--big', type: 'button', 'data-testid': 'continue' }, T('btnContinue'));
    const settings = h('button', { class: 'btn btn--dark title-screen__settings', type: 'button', 'data-testid': 'settings' }, T('btnSettings'));
    onAction(this.scope, start, () => actions.start());
    onAction(this.scope, this.cont, () => actions.continue());
    onAction(this.scope, settings, () => actions.settings());
    this.notice = h('p', { class: 'notice', role: 'status', hidden: true });
    this.el = h('section', { class: 'title-screen', hidden: true, 'aria-labelledby': 'title-h' },
      settings,
      h('h1', { class: 'wordmark', id: 'title-h' }, h('span', { text: T('gameTitleLine1') }), h('span', { text: T('gameTitleLine2') })),
      this.notice,
      h('div', { class: 'title-screen__actions' }, start, this.cont));
    parent.appendChild(this.el);
  }

  show(canContinue: boolean, notice: string | null): void {
    this.el.hidden = false;
    this.cont.hidden = !canContinue;
    this.notice.hidden = !notice;
    this.notice.textContent = notice ?? '';
    enter(this.el.querySelectorAll('.wordmark, .title-screen__actions .btn, .title-screen__settings'));
    requestAnimationFrame(() => (this.el.querySelector('[data-testid="start"]') as HTMLElement | null)?.focus({ preventScroll: true }));
  }

  hide(): void {
    this.el.hidden = true;
  }

  dispose(): void {
    this.scope.dispose();
    this.el.remove();
  }
}

// ------------------------------------------------------------------ dialogs
export class Dialogs {
  readonly el: HTMLElement;
  private scope = new Scope();
  private open: 'pause' | 'settings' | 'confirm' | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor(parent: HTMLElement) {
    this.el = h('div', { class: 'overlay', hidden: true });
    parent.appendChild(this.el);
  }

  get isOpen(): boolean {
    return this.open !== null;
  }

  get kind(): string | null {
    return this.open;
  }

  close(): void {
    this.scope.dispose();
    clear(this.el);
    this.el.hidden = true;
    this.open = null;
    const rf = this.returnFocus;
    this.returnFocus = null;
    if (rf && document.contains(rf)) rf.focus({ preventScroll: true });
  }

  /** Release the previous dialog's listeners. Call before building a new card, never after (its buttons register on the scope). */
  private begin(): void {
    this.scope.dispose();
  }

  private mount(kind: 'pause' | 'settings' | 'confirm', card: HTMLElement): void {
    if (!this.open) this.returnFocus = document.activeElement as HTMLElement | null;
    clear(this.el);
    this.open = kind;
    this.el.hidden = false;
    this.el.appendChild(card);
    gsap.fromTo(card, { opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1, duration: isReduced() ? 0 : 0.25, ease: 'power3.out' });
    gsap.fromTo(this.el, { opacity: 0 }, { opacity: 1, duration: isReduced() ? 0 : 0.15 });
    requestAnimationFrame(() => card.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true }));
    // Keep keyboard focus inside the dialog.
    this.scope.on(card, 'keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key !== 'Tab') return;
      const items = [...card.querySelectorAll<HTMLElement>('button, input')].filter((x) => !x.hidden && !(x as HTMLButtonElement).disabled);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (ke.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!ke.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  private button(key: string, cls: string, testid: string, fn: () => void, autofocus = false): HTMLButtonElement {
    const b = h('button', { class: `btn ${cls}`, type: 'button', 'data-testid': testid, 'data-autofocus': autofocus || null }, T(key));
    onAction(this.scope, b, fn);
    return b;
  }

  private settingRows(settings: Settings, change: (patch: Partial<Settings>) => void): HTMLElement[] {
    const sw = (key: keyof Settings, label: string, testid: string, hint?: string) => {
      const id = `set-${String(key)}`;
      const b = h('button', { class: 'switch', type: 'button', role: 'switch', id, 'aria-checked': String(!!settings[key]), 'data-testid': testid, 'aria-label': T(label) });
      onAction(this.scope, b, () => {
        const v = b.getAttribute('aria-checked') !== 'true';
        b.setAttribute('aria-checked', String(v));
        change({ [key]: v } as Partial<Settings>);
      }, 120);
      return h('div', { class: 'setting' }, h('label', { for: id }, T(label), hint ? h('span', { class: 'body', style: 'display:block;font-weight:500;font-size:0.85em', text: T(hint) }) : null), b);
    };
    const vol = (key: 'music' | 'effects' | 'ambience' | 'speech', label: string) => {
      const id = `vol-${key}`;
      const input = h('input', { class: 'slider', type: 'range', min: 0, max: 100, step: 5, id, value: Math.round(settings[key] * 100), 'data-testid': id });
      this.scope.on(input, 'input', () => change({ [key]: Number(input.value) / 100 } as Partial<Settings>));
      return h('div', { class: 'setting' }, h('label', { for: id, text: T(label) }), input);
    };
    return [
      sw('sound', 'setSound', 'set-sound'),
      vol('music', 'setMusic'), vol('effects', 'setEffects'), vol('ambience', 'setAmbience'), vol('speech', 'setSpeech'),
      sw('captions', 'setCaptions', 'set-captions'),
      sw('reducedMotion', 'setReduced', 'set-reduced'),
      sw('relaxedTide', 'setRelaxed', 'set-relaxed', 'setRelaxedHint'),
    ];
  }

  showPause(settings: Settings, a: { resume(): void; restart(): void; home(): void; change(p: Partial<Settings>): void; canRestart: boolean }): void {
    this.begin();
    const card = h('div', { class: 'card dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pause-h', 'data-testid': 'pause' },
      h('h2', { class: 'h1', id: 'pause-h', text: T('pausedTitle') }),
      h('div', { class: 'actions' }, this.button('btnResume', 'btn--primary btn--big', 'resume', a.resume, true)),
      ...this.settingRows(settings, a.change),
      h('div', { class: 'actions' },
        a.canRestart ? this.button('btnRestart', '', 'restart', a.restart) : null,
        this.button('btnHome', 'btn--ghost', 'home', a.home)));
    this.mount('pause', card);
  }

  showSettings(settings: Settings, a: { close(): void; change(p: Partial<Settings>): void }): void {
    this.begin();
    const card = h('div', { class: 'card dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'set-h', 'data-testid': 'settings-dialog' },
      h('h2', { class: 'h1', id: 'set-h', text: T('settingsTitle') }),
      ...this.settingRows(settings, a.change),
      h('div', { class: 'actions' }, this.button('btnClose', 'btn--primary', 'close-settings', a.close, true)));
    this.mount('settings', card);
  }

  confirm(titleKey: string, bodyKey: string, okKey: string, ok: () => void, cancel: () => void): void {
    this.begin();
    const card = h('div', { class: 'card dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'cf-h', 'aria-describedby': 'cf-b', 'data-testid': 'confirm' },
      h('h2', { class: 'h2', id: 'cf-h', text: T(titleKey) }), h('p', { class: 'body', id: 'cf-b', text: T(bodyKey) }),
      h('div', { class: 'actions' }, this.button(okKey, 'btn--primary', 'confirm-ok', ok), this.button('btnCancel', 'btn--ghost', 'confirm-cancel', cancel, true)));
    this.mount('confirm', card);
  }

  dispose(): void {
    this.close();
    this.el.remove();
  }
}

// ------------------------------------------------------------------ toast + skip
export function showToast(parent: HTMLElement, text: string, warn = false, hold = 1.6): void {
  const el = h('div', { class: `toast${warn ? ' toast--warn' : ''}`, role: 'status', 'data-testid': 'toast', text });
  parent.appendChild(el);
  toastAnim(el, hold);
}

export class SkipButton {
  readonly el: HTMLButtonElement;
  private scope = new Scope();
  private handler: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    this.el = h('button', { class: 'btn btn--outline skip', type: 'button', hidden: true, 'data-testid': 'skip' }, T('btnSkip'));
    onAction(this.scope, this.el, () => this.handler?.(), 300);
    parent.appendChild(this.el);
  }

  show(fn: () => void): void {
    this.handler = fn;
    if (this.el.hidden) {
      this.el.hidden = false;
      enter(this.el);
    }
  }

  hide(): void {
    this.handler = null;
    this.el.hidden = true;
  }
}

// ------------------------------------------------------------------ practice (S07)
export class Practice {
  readonly el: HTMLElement;
  private scope = new Scope();
  private svg: SVGSVGElement;
  private side: HTMLElement;
  private entered = '';
  private step: 'tap' | 'load' | 'fire' | 'done' = 'tap';
  private tweens: gsap.core.Animation[] = [];
  private onRider: ((u: number) => void) | null = null;

  constructor(parent: HTMLElement, private finish: () => void, private sfx: (name: string) => void, private say: (key: string, interrupt: boolean) => void = () => undefined) {
    this.svg = s('svg', { viewBox: '-1.2 -1.4 6.4 4.6', 'aria-hidden': 'true' });
    this.side = h('div', { class: 'practice__side' });
    const skip = h('button', { class: 'btn btn--ghost', type: 'button', 'data-testid': 'skip-practice' }, T('btnSkipPractice'));
    onAction(this.scope, skip, () => this.done());
    this.el = h('section', { class: 'practice', 'aria-labelledby': 'pr-h', 'data-testid': 'practice' },
      h('div', { class: 'card practice__card' },
        h('div', { class: 'practice__chart' }, h('p', { class: 'kicker', id: 'pr-h', text: T('practiceTitle') }), this.svg),
        h('div', { class: 'practice__side' }, this.side, h('span', { class: 'side__grow' }), skip)));
    parent.appendChild(this.el);
    this.drawShape();
    this.showTap();
    enter(this.el.querySelector('.card') as HTMLElement);
  }

  // A separate 4 by 2 rectangle, y down in this little SVG; Base at the bottom-left corner.
  private readonly corners: [number, number][] = [[0, 2], [4, 2], [4, 0], [0, 0]];
  private readonly lens = [4, 2, 4, 2];

  private drawShape(): void {
    const c = this.corners;
    const poly = c.map((p) => p.join(',')).join(' ');
    this.svg.appendChild(s('polygon', { points: poly, fill: 'rgba(9,40,58,0.55)', stroke: '#F7FBF7', 'stroke-width': 0.07, 'stroke-linejoin': 'round' }));
    this.svg.appendChild(s('line', { x1: 2, y1: 0, x2: 2, y2: 2, stroke: '#9fb8bf', 'stroke-width': 0.04, 'stroke-dasharray': '0.14 0.12' }));
    this.svg.appendChild(s('g', { transform: 'translate(2 1)' }, s('rect', { x: -0.28, y: -0.22, width: 0.56, height: 0.44, rx: 0.08, fill: 'rgba(80,113,124,0.8)' }),
      s('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', style: 'font-size:0.34px;font-weight:700', fill: '#e6f0f2', text: '2' })));
    const labels: [number, number][] = [[2, 2.45], [4.4, 1], [2, -0.42], [-0.4, 1]];
    labels.forEach(([x, y], i) => this.svg.appendChild(s('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#F7FBF7', style: 'font-size:0.38px;font-weight:700', text: String(this.lens[i]) })));
    this.svg.appendChild(s('g', { transform: 'translate(0 2)' }, s('rect', { x: -0.24, y: -0.24, width: 0.48, height: 0.48, rx: 0.08, fill: '#FFBF47' }), s('path', { d: 'M-0.1 -0.14h0.04v0.28h-0.04z M-0.06 -0.14h0.18l-0.05 0.06 0.05 0.06h-0.18z', fill: '#09283A' })));
    // Tap targets for each outside edge.
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4];
      const hit = s('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: 'transparent', 'stroke-width': 0.5, style: 'cursor:pointer', tabindex: 0, role: 'button', 'aria-label': T('edgeName', { n: i + 1 }), 'data-edge': i, 'data-testid': `practice-edge-${i}` });
      this.svg.appendChild(hit);
      const go = () => { if (this.step === 'tap') this.traceFrom(i); };
      this.scope.on(hit, 'click', go);
      this.scope.on(hit, 'keydown', (e) => { const k = (e as KeyboardEvent).key; if ((k === 'Enter' || k === ' ') && !(e as KeyboardEvent).repeat) { e.preventDefault(); go(); } });
    }
    this.svg.setAttribute('aria-hidden', 'false');
  }

  private showTap(): void {
    clear(this.side);
    this.side.append(h('p', { class: 'h2', text: T('practiceTap') }), h('p', { class: 'body', text: T('practiceGuide') }));
    this.say('practiceTap', true);
    this.say('practiceGuide', false);
  }

  private traceFrom(start: number): void {
    this.step = 'load';
    this.sfx('key');
    const order = [0, 1, 2, 3].map((k) => (start + k) % 4);
    const eq = h('p', { class: 'eq num', 'data-testid': 'practice-sum' });
    clear(this.side);
    this.side.append(eq);
    const tl = gsap.timeline();
    const parts: number[] = [];
    order.forEach((i, k) => {
      const a = this.corners[i], b = this.corners[(i + 1) % 4];
      const line = s('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: '#FFBF47', 'stroke-width': 0.12, 'stroke-linecap': 'round', opacity: 0 });
      this.svg.insertBefore(line, this.svg.querySelector('[data-edge]'));
      tl.add(() => {
        line.setAttribute('opacity', '1');
        drawPath(line, { duration: isReduced() ? 0 : 0.35 });
        parts.push(this.lens[i]);
        eq.textContent = parts.join(' + ') + (k === 3 ? ` = 12 ${T('units')}` : '');
      }, isReduced() ? 0 : k * 0.45);
    });
    tl.add(() => this.showLoad(), isReduced() ? 0 : '+=0.4');
    this.tweens.push(tl);
  }

  private showLoad(): void {
    const sumText = (this.side.querySelector('[data-testid="practice-sum"]') as HTMLElement | null)?.textContent ?? '';
    clear(this.side);
    const entry = h('div', { class: 'entry num', 'data-testid': 'practice-entry', role: 'status', 'aria-live': 'polite' });
    const note = h('p', { class: 'body', role: 'status' });
    const render = () => { entry.textContent = this.entered; };
    const keys = h('div', { class: 'keys' });
    for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
      const b = h('button', { class: 'key num', type: 'button', 'data-key': String(d) }, String(d));
      onAction(this.scope, b, () => { if (this.step !== 'load') return; this.sfx('key'); this.entered = (this.entered + d).replace(/^0+/, '').slice(0, 3); render(); }, 0);
      keys.appendChild(b);
    }
    const load = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'practice-load' }, T('btnLoad'));
    onAction(this.scope, load, () => {
      if (this.step !== 'load') return;
      if (this.entered !== '12') { note.textContent = T('practiceNeed'); this.say('practiceNeed', true); this.entered = ''; render(); return; }
      this.showFire();
    });
    this.side.append(h('p', { class: 'eq eq--small num', text: sumText }), h('p', { class: 'h2', text: T('practiceLoad') }), entry, keys, load, note);
    this.say('practiceLoad', true);
    render();
  }

  private showFire(): void {
    this.step = 'fire';
    this.sfx('pinLock');
    clear(this.side);
    const fire = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'practice-fire', 'data-autofocus': true }, T('btnFire'));
    onAction(this.scope, fire, () => { if (this.step === 'fire') this.slide(); });
    this.side.append(h('p', { class: 'h2', text: T('practiceFire') }), fire);
    this.say('practiceFire', true);
    requestAnimationFrame(() => fire.focus({ preventScroll: true }));
  }

  private slide(): void {
    this.step = 'done';
    this.sfx('latchClick');
    clear(this.side);
    const eq = h('p', { class: 'eq num', 'data-testid': 'practice-eq' });
    this.side.append(h('p', { class: 'h2', text: T('practiceSpan') }), eq);
    this.say('practiceSpan', true);
    // One rider slides the first span (4 units, from Base along the bottom edge).
    const rider = s('g', {}, s('line', { x1: 0, y1: 0, x2: 0, y2: 0.22, stroke: '#09283A', 'stroke-width': 0.04 }), s('circle', { r: 0.08, fill: '#FFBF47', stroke: '#09283A', 'stroke-width': 0.025 }),
      s('rect', { x: -0.1, y: 0.22, width: 0.2, height: 0.26, rx: 0.08, fill: '#FFBF47', stroke: '#09283A', 'stroke-width': 0.025 }), s('circle', { cy: 0.15, r: 0.09, fill: '#ff8a3d', stroke: '#09283A', 'stroke-width': 0.025 }));
    rider.setAttribute('transform', 'translate(0 2)');
    this.svg.appendChild(rider);
    const line = s('line', { x1: 0, y1: 2, x2: 4, y2: 2, stroke: '#72E1CF', 'stroke-width': 0.12, 'stroke-linecap': 'round' });
    this.svg.insertBefore(line, rider);
    const st = { u: 0 };
    const tl = gsap.timeline();
    tl.add(drawPath(line, { duration: isReduced() ? 0 : 0.5 }));
    tl.to(st, { u: 1, duration: isReduced() ? 0 : 1.8, ease: 'power1.inOut', onUpdate: () => { rider.setAttribute('transform', `translate(${(st.u * 4).toFixed(3)} 2)`); this.onRider?.(st.u); } });
    tl.add(() => {
      eq.textContent = `12 − 4 = 8 ${T('units')}`;
      const got = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'got-it' }, T('btnGotIt'));
      onAction(this.scope, got, () => this.done());
      this.side.append(h('p', { class: 'body', text: T('practiceLeft') }), got);
      this.say('practiceLeft', false);
      requestAnimationFrame(() => got.focus({ preventScroll: true }));
    });
    this.tweens.push(tl);
  }

  /** Keyboard digits for the practice keypad. */
  key(d: number): void {
    (this.side.querySelector(`[data-key="${d}"]`) as HTMLButtonElement | null)?.click();
  }

  private done(): void {
    this.dispose();
    this.finish();
  }

  /** Destroy practice state completely. */
  dispose(): void {
    for (const t of this.tweens) t.kill();
    this.tweens = [];
    this.scope.dispose();
    this.el.remove();
  }
}

// ------------------------------------------------------------------ recap (S20)
export interface RecapActions {
  replay(i: number): void;
  playAgain(): void;
  home(): void;
}

export class Recap {
  readonly el: HTMLElement;
  private scope = new Scope();
  private charts: Chart[] = [];

  constructor(parent: HTMLElement, routes: Route[], teaching: Teaching[], best: BestTable, a: RecapActions) {
    const ids = routes.map((r) => r.id);
    const cards = h('div', { class: 'recap__cards' });
    routes.forEach((r, i) => {
      const b = best[r.id];
      const host = h('div', { style: 'position:relative;width:100%;height:clamp(110px,20vmin,190px)' });
      const missingBox = h('div', { hidden: true, 'data-testid': `missing-${r.id}` });
      for (const e of r.edges.filter((x) => x.hidden)) {
        const rel = teaching[i].relations.find((x) => x.edge === e.number);
        missingBox.appendChild(h('p', { class: 'recap-card__eq num' }, h('span', { text: `${T('edgeName', { n: e.number })}: ` }), h('span', { text: rel ? relationWorking(r, rel, e.length, (n) => T('edgeName', { n })) : String(e.length) })));
      }
      const replay = h('button', { class: 'btn', type: 'button', 'data-testid': `replay-${r.id}` }, T('btnReplay'));
      onAction(this.scope, replay, () => a.replay(i));
      let chart: Chart | null = null;
      const show = h('button', { class: 'btn btn--ghost', type: 'button', 'aria-expanded': 'false', 'data-testid': `show-missing-${r.id}` }, T('btnShowMissing'));
      onAction(this.scope, show, () => {
        const on = missingBox.hidden;
        missingBox.hidden = !on;
        show.setAttribute('aria-expanded', String(on));
        chart?.highlight(on ? r.edges.filter((x) => x.hidden).map((x) => x.number) : []);
      });
      const card = h('article', { class: 'recap-card', 'data-testid': `recap-${r.id}` },
        h('div', { class: 'recap-card__top' }, h('span', { class: 'recap-card__name', text: r.name }), starRow(b?.stars ?? 0)),
        host,
        b ? h('p', { class: 'recap-card__eq num', text: sumText(r, [], false) }) : h('p', { class: 'recap-card__eq', text: T('recapNotYet') }),
        b ? h('p', { class: 'recap-card__total num', text: T('recapUnits', { n: r.perimeter }) }) : null,
        b ? missingBox : null,
        h('div', { class: 'recap-card__actions' }, b ? show : null, replay));
      cards.appendChild(card);
      chart = new Chart(host, { compact: true });
      chart.setRoute(r);
      if (b) chart.setGold(true);
      this.charts.push(chart);
    });
    const home = h('button', { class: 'btn btn--ghost', type: 'button', 'data-testid': 'recap-home' }, T('btnHome'));
    const again = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'play-again', 'data-autofocus': true }, T('btnPlayAgain'));
    onAction(this.scope, home, () => a.home());
    onAction(this.scope, again, () => a.playAgain());
    const stars = totalStars(best, ids);
    this.el = h('section', { class: 'recap', 'aria-labelledby': 'recap-h', 'data-testid': 'recap' },
      h('p', { class: 'kicker', text: T('recapKicker') }),
      h('div', { class: 'recap__head' }, h('h1', { class: 'recap__title', id: 'recap-h', text: T('recapTitle', { n: totalRescued(best, ids) }) }),
        h('div', { class: 'recap__score' }, starRow(Math.round(stars / 3)), h('span', { class: 'num', 'data-testid': 'total-stars', text: T('recapStars', { n: stars }) }))),
      cards,
      h('div', { class: 'recap__foot' },
        h('div', {}, h('p', { class: 'h2', text: T('voRecap') }), h('p', { class: 'body', text: T('recapLeaveOut') })),
        h('div', { class: 'actions' }, home, again)));
    parent.appendChild(this.el);
    enter(this.el.querySelectorAll('.recap-card'), { stagger: 0.08 });
    requestAnimationFrame(() => again.focus({ preventScroll: true }));
  }

  dispose(): void {
    this.scope.dispose();
    for (const c of this.charts) c.destroy();
    this.el.remove();
  }
}
