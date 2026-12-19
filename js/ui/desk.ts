// The desk: top bar + chart + side panel, shared by S06 (brief), S08 survey, S09 planning, S14 failure, S15 retry,
// S16 success, chart inspection during S10, and every leg in map view. The chart stays put while the panel changes.

import type { Failure, GameEvent, GameState } from '../game/controller';
import type { Route } from '../game/route';
import { relationText, relationWorking, sumText, type Teaching } from '../game/teaching';
import { formatClock } from '../game/tide';
import { Chart } from './chart';
import { clear, h, icon, onAction, s, Scope, setText } from './dom';
import { enter, gsap, isReduced, slideIn } from './motion';

export type DeskMode = 'survey' | 'plan' | 'fail' | 'retry' | 'success' | 'inspect' | 'map' | 'brief';

export interface DeskActions {
  dispatch(ev: GameEvent): void;
  pause(): void;
  closeInspect(): void;
  /** Called once a timed panel has finished settling (keypad usable). */
  settled(): void;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** "Edge 3", for relations that name an edge instead of its length. */
const edgeName = (n: number): string => T('edgeName', { n });

export function postLabel(route: Route, vertex: number): string {
  const p = route.posts[vertex];
  if (p.kind === 'base') return T('postBase');
  if (p.kind === 'relay') return T('postRelay');
  return p.name as string;
}

export function targetLabel(route: Route, edgeIndex: number): string {
  const p = route.posts[route.edges[edgeIndex].to];
  if (p.kind === 'base') return T('returnBase');
  if (p.kind === 'relay') return T('reachRelay');
  return T('reachName', { name: p.name as string });
}

export function starRow(n: number, of = 3): HTMLElement {
  const row = h('span', { class: 'stars', role: 'img', 'aria-label': T('a11yStars', { n }) });
  for (let i = 0; i < of; i++) {
    const st = icon('star');
    if (i >= n) st.classList.add('off');
    row.appendChild(st);
  }
  return row;
}

export class Desk {
  readonly el: HTMLElement;
  readonly chart: Chart;
  mode: DeskMode | null = null;
  private scope = new Scope();
  private panelScope = new Scope();
  private side: HTMLElement;
  private headQ: HTMLElement;
  private headSub: HTMLElement;
  private badge: HTMLElement;
  private name: HTMLElement;
  private timer: HTMLElement;
  private timerName: HTMLElement;
  private timerTime: HTMLElement;
  private timerNote: HTMLElement;
  private srRoute: HTMLElement;
  private entryEl: HTMLElement | null = null;
  private loadBtn: HTMLButtonElement | null = null;
  private fireBtn: HTMLButtonElement | null = null;
  private mapRope: HTMLElement | null = null;
  private mapTarget: HTMLElement | null = null;
  private mapEq: HTMLElement | null = null;
  private mapSafe: HTMLElement | null = null;
  private speedBtn: HTMLButtonElement | null = null;
  private route: Route | null = null;
  private teaching: Teaching | null = null;
  private index = 0;

  constructor(parent: HTMLElement, private actions: DeskActions) {
    this.badge = h('span', { class: 'badge num' });
    this.name = h('h2', { class: 'topbar__name' });
    this.timerName = h('span');
    this.timerTime = h('span', { class: 'timer__time num' });
    this.timerNote = h('span', { class: 'timer__paused' });
    this.timer = h('div', { class: 'timer', role: 'timer' }, icon('clock'), this.timerName, this.timerTime, this.timerNote);
    const pauseBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': T('btnPause'), 'data-testid': 'desk-pause' }, icon('pause'));
    onAction(this.scope, pauseBtn, () => this.actions.pause());
    const top = h('header', { class: 'topbar' }, this.badge, this.name, h('span', { class: 'topbar__spacer' }), this.timer, pauseBtn);

    this.headQ = h('h1', { class: 'chart-slot__q', id: 'chart-q' });
    this.headSub = h('p', { class: 'chart-slot__sub' });
    const host = h('div', { class: 'chart-host', 'data-testid': 'chart' });
    this.srRoute = h('ol', { class: 'sr-only', id: 'route-desc' });
    const legend = this.legend();
    const slot = h('section', { class: 'chart-slot', 'aria-labelledby': 'chart-q' }, h('div', { class: 'chart-slot__head' }, this.headQ, this.headSub), host, this.srRoute, legend);
    this.side = h('aside', { class: 'side' });
    this.el = h('div', { class: 'desk', hidden: true }, top, h('div', { class: 'desk__body' }, slot, this.side));
    parent.appendChild(this.el);
    this.chart = new Chart(host);
  }

  private legend(): HTMLElement {
    const item = (glyph: SVGElement, key: string) => h('span', { class: 'legend__item' }, glyph, h('span', { 'data-i18n': key, text: T(key) }));
    const svg = (...kids: SVGElement[]) => s('svg', { viewBox: '-14 -14 28 28', 'aria-hidden': 'true' }, ...kids);
    return h('div', { class: 'legend', 'aria-hidden': 'true' },
      item(svg(s('rect', { x: -12, y: -12, width: 24, height: 24, rx: 6, fill: '#FFBF47' }), s('path', { d: 'M-5 -8h2v16h-2z M-3 -8h9l-3 4 3 4h-9z', fill: '#09283A' })), 'legendBase'),
      item(svg(s('circle', { r: 11, fill: '#F7FBF7', stroke: '#09283A', 'stroke-width': 2 }), s('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#09283A', style: 'font-size:12px;font-weight:700', text: '1' })), 'legendDiver'),
      item(svg(s('rect', { x: -7, y: -7, width: 14, height: 14, fill: '#09283A', stroke: '#72E1CF', 'stroke-width': 2.5, transform: 'rotate(45)' }), s('circle', { r: 2, fill: '#72E1CF' })), 'legendRelay'),
      item(svg(s('line', { x1: -13, y1: 0, x2: 13, y2: 0, stroke: '#F7FBF7', 'stroke-width': 4, 'stroke-linecap': 'round' })), 'legendRoute'),
      item(svg(s('line', { x1: -13, y1: 0, x2: 13, y2: 0, stroke: '#9fb8bf', 'stroke-width': 2, 'stroke-dasharray': '4 3' })), 'legendGuide'),
    );
  }

  setMission(route: Route, teaching: Teaching, index: number): void {
    this.route = route;
    this.teaching = teaching;
    this.index = index;
    setText(this.badge, pad2(index + 1));
    setText(this.name, route.name);
    this.chart.setRoute(route);
    this.chart.svg.setAttribute('aria-labelledby', 'route-desc');
    this.describe([]);
  }

  /** Ordered route description for screen readers. Hidden lengths stay hidden until revealed. */
  describe(revealed: readonly number[]): void {
    const r = this.route;
    if (!r) return;
    clear(this.srRoute);
    this.srRoute.appendChild(h('li', { text: T('a11yRoute', { mission: r.name }) }));
    for (const e of r.edges) {
      const to = postLabel(r, e.to);
      const known = !e.hidden || revealed.includes(e.number);
      this.srRoute.appendChild(h('li', { text: known ? T('a11yEdge', { n: e.number, len: e.length, to }) : T('a11yEdgeUnknown', { n: e.number, to }) }));
    }
    for (const g of r.guides) this.srRoute.appendChild(h('li', { text: T('a11yGuide', { len: g.length }) }));
  }

  show(): void {
    if (!this.el.hidden) return;
    this.el.hidden = false;
    this.el.parentElement?.classList.add('has-desk');
    this.chart.layout();
  }

  hide(): void {
    this.el.hidden = true;
    this.el.parentElement?.classList.remove('has-desk');
    this.mode = null;
    this.panelScope.dispose();
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  /** Top-bar timer: a name and m:ss, or a note such as "Tide paused". */
  setTimer(name: string | null, seconds: number | null, note: string | null, urgent = false): void {
    setText(this.timerName, name ?? '');
    setText(this.timerTime, seconds === null ? '' : formatClock(seconds));
    setText(this.timerNote, note ?? '');
    this.timer.classList.toggle('timer--urgent', urgent);
    (this.timer.querySelector('.icon') as SVGElement).style.display = seconds === null ? 'none' : '';
  }

  private head(qKey: string, subKey: string | null): void {
    setText(this.headQ, T(qKey));
    setText(this.headSub, subKey ? T(subKey) : '');
  }

  /** Rebuild the side panel for a mode. */
  setMode(mode: DeskMode, st: Readonly<GameState>): void {
    const r = this.route as Route, t = this.teaching as Teaching;
    this.panelScope.dispose();
    this.mode = mode;
    clear(this.side);
    this.entryEl = this.loadBtn = this.fireBtn = this.mapRope = this.mapTarget = this.mapEq = this.mapSafe = this.speedBtn = null;
    let card: HTMLElement;
    switch (mode) {
      case 'brief':
        this.head('legendRoute', null);
        card = h('div', { class: 'card' }, h('p', { class: 'kicker', text: T('missionNo', { n: this.index + 1 }) }), h('p', { class: 'h2', text: r.name }), h('p', { class: 'body', text: T('briefRelay') }));
        break;
      case 'survey':
        this.head('surveyTitle', t.surveyKey);
        card = this.surveyCard(r);
        break;
      case 'plan':
        this.head('planQuestion', t.goalKey);
        card = this.planCard(st);
        break;
      case 'fail':
        this.head('planQuestion', null);
        card = this.failCard(r, st.failure as Failure);
        break;
      case 'retry':
        this.head('planQuestion', null);
        card = this.retryCard(r, t, st);
        break;
      case 'success':
        this.head('successKicker', null);
        card = this.successCard(r, t, st);
        break;
      case 'inspect':
        this.head('planQuestion', t.goalKey);
        card = this.inspectCard(r, st);
        break;
      case 'map':
        this.head('planQuestion', t.goalKey);
        card = this.mapCard(r, st);
        break;
    }
    this.side.appendChild(card);
    const tw = slideIn(card, { onComplete: () => { if (mode === 'plan') this.actions.settled(); } });
    this.panelScope.add(() => tw.kill());
    // a miss lands with a comic shake of the card (transform only)
    if (mode === 'fail' && !isReduced()) {
      const shake = gsap.to(card, { keyframes: { x: [0, -12, 10, -7, 5, -2, 0] }, duration: 0.5, ease: 'power2.out', delay: 0.15 });
      this.panelScope.add(() => shake.kill());
    }
    const first = card.querySelector<HTMLElement>('[data-autofocus]');
    if (first) requestAnimationFrame(() => { if (this.mode === mode) first.focus({ preventScroll: true }); });
  }

  // ------------------------------------------------------------------ cards
  private btn(key: string, cls: string, testid: string, fn: () => void, autofocus = false): HTMLButtonElement {
    const b = h('button', { class: `btn ${cls}`, type: 'button', 'data-testid': testid, 'data-autofocus': autofocus || null }, T(key));
    onAction(this.panelScope, b, fn);
    return b;
  }

  private surveyCard(r: Route): HTMLElement {
    const list = h('ul', { class: 'windows' });
    for (const p of r.pickups) {
      list.appendChild(h('li', { class: p.pickup === 0 ? 'is-first' : '' },
        h('span', { class: 'dot num', text: String((p.pickup as number) + 1) }), h('span', { text: p.name as string }), h('b', { class: 'num', text: formatClock(p.deadline as number) })));
    }
    list.appendChild(h('li', {}, h('span', { class: 'flag' }, icon('flag')), h('span', { text: T('surveyBaseRow') }), h('b', { class: 'num', text: formatClock(r.baseCutoff) })));
    return h('div', { class: 'card' },
      h('p', { class: 'kicker', text: T('surveyWindows') }), list, h('span', { class: 'side__grow' }),
      this.btn('btnReady', 'btn--primary btn--big', 'ready', () => this.actions.dispatch({ type: 'READY' }), true));
  }

  private planCard(st: Readonly<GameState>): HTMLElement {
    this.entryEl = h('div', { class: 'entry num', role: 'status', 'aria-live': 'polite', 'data-testid': 'entry' });
    const keys = h('div', { class: 'keys', role: 'group', 'aria-label': T('ropeUnits') });
    const key = (label: string, ev: GameEvent, cls = '', aria?: string) => {
      const b = h('button', { class: `key ${cls}`, type: 'button', 'data-key': label, 'aria-label': aria ?? null }, label);
      onAction(this.panelScope, b, () => this.actions.dispatch(ev), 0);
      keys.appendChild(b);
    };
    for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9]) key(String(d), { type: 'KEY', digit: d }, 'num');
    key(T('btnClear'), { type: 'CLEAR' }, 'key--word');
    key('0', { type: 'KEY', digit: 0 }, 'num');
    key(T('btnErase'), { type: 'ERASE' }, 'key--word');
    this.loadBtn = this.btn('btnLoad', 'btn--primary btn--big', 'load', () => this.actions.dispatch({ type: 'LOAD' }));
    const card = h('div', { class: 'card' },
      h('p', { class: 'sr-only', id: 'units-label', text: T('ropeUnits') }), this.entryEl, keys, h('span', { class: 'side__grow' }), this.loadBtn,
      st.lastEntry ? h('p', { class: 'last-try num', text: T('lastRope', { n: st.lastEntry }) }) : null);
    this.updateEntry(st.entered);
    return card;
  }

  updateEntry(entered: string): void {
    if (!this.entryEl) return;
    clear(this.entryEl);
    this.entryEl.append(h('span', { text: entered }), h('i', { class: 'entry__caret', 'aria-hidden': 'true' }), h('span', { class: 'entry__unit', text: T('units') }));
    this.entryEl.setAttribute('aria-label', entered ? T('entryAria', { n: entered }) : T('entryEmpty'));
    const ok = /^\d{1,3}$/.test(entered) && Number(entered) >= 1;
    this.loadBtn?.setAttribute('aria-disabled', ok ? 'false' : 'true');
  }

  /** Flash a keypad key (keyboard entry mirrors the on-screen key). */
  pressKey(label: string): void {
    const b = this.side.querySelector<HTMLElement>(`[data-key="${label}"]`);
    if (!b) return;
    b.classList.add('is-pressed');
    setTimeout(() => b.classList.remove('is-pressed'), 110);
  }

  private failCard(r: Route, f: Failure): HTMLElement {
    const shot = f.shot;
    let headline = T('emptyReel'), body = '';
    const target = shot ? postLabel(r, r.edges[shot.edgeIndex].to) : '';
    if (f.kind === 'short' && shot) { headline = shot.gap === 1 ? T('shortOne') : T('shortMany', { n: shot.gap }); body = T('shortBody', { post: target }); }
    else if (f.kind === 'slack' && shot) { headline = shot.excess === 1 ? T('extraOne') : T('extraMany', { n: shot.excess }); body = T('slackBody'); }
    else if (f.kind === 'empty' && shot) { body = T('emptyBody', { post: target }); }
    return h('div', { class: 'card', 'data-testid': 'fail-card', role: 'alert' },
      h('p', { class: 'h1', text: headline }),
      f.kind === 'empty' ? h('p', { class: 'body', text: body }) : null, h('hr', { class: 'rule' }),
      f.diagnosis ? h('p', { class: 'hint-title', 'data-testid': 'hint', text: T(f.diagnosis.hintKey) }) : null,
      h('span', { class: 'side__grow' }),
      this.btn('btnNextStep', 'btn--primary btn--big', 'ack', () => this.actions.dispatch({ type: 'ACK' }), true));
  }

  private retryCard(r: Route, t: Teaching, st: Readonly<GameState>): HTMLElement {
    const f = st.failure;
    const kids: (HTMLElement | null)[] = [];
    if (!f || f.kind === 'tideIsland' || f.kind === 'tideBase') {
      kids.push(h('p', { class: 'h1', 'data-testid': 'tide-title', text: f?.kind === 'tideBase' ? T('gateClosed') : T('tideReached', { name: f?.name ?? '' }) }));
      kids.push(h('p', { class: 'body', text: T('tideBody') }));
    } else {
      kids.push(h('p', { class: 'kicker', text: `${T('hintKicker')} / ${r.name}` }));
      if (f.level >= 3) {
        kids.push(h('p', { class: 'h2', text: T(t.ladderTitleKey) }));
        for (const rel of t.relations) {
          kids.push(h('p', { class: 'ladder-label', text: T(rel.labelKey) }));
          kids.push(h('p', { class: 'eq num', 'data-testid': 'relation', text: relationText(r, rel, edgeName) }));
        }
        kids.push(h('hr', { class: 'rule' }));
        kids.push(h('p', { class: 'ladder-label', text: T('ladderSum', { n: r.edges.length }) }));
        kids.push(h('p', { class: 'eq eq--small num', 'data-testid': 'sum-blanks', text: `${sumText(r)} = ?` }));
      } else {
        if (f.diagnosis) kids.push(h('p', { class: 'hint-title', 'data-testid': 'hint', text: T(f.diagnosis.hintKey) }));
        if (f.level === 2) kids.push(h('p', { class: 'body', text: T('traceNote') }));
      }
    }
    kids.push(h('span', { class: 'side__grow' }));
    kids.push(h('div', { class: 'actions' },
      this.btn('btnTryAgain', 'btn--primary btn--big', 'try-again', () => this.actions.dispatch({ type: 'RETRY' }), true),
      st.settings.relaxedTide ? null : this.btn('btnUntimed', 'btn--ghost', 'untimed', () => this.actions.dispatch({ type: 'RETRY_UNTIMED' }))));
    return h('div', { class: 'card', 'data-testid': 'retry-card' }, ...kids);
  }

  private successCard(r: Route, t: Teaching, st: Readonly<GameState>): HTMLElement {
    const missing = r.edges.filter((e) => e.hidden);
    const rel = (n: number) => t.relations.find((x) => x.edge === n);
    const last = st.mode === 'campaign' && st.missionIndex < 2;
    return h('div', { class: 'card', 'data-testid': 'success-card' },
      h('p', { class: 'kicker', text: T('successKicker') }), h('p', { class: 'h1', text: T('successTitle', { name: r.name }) }),
      starRow(st.earned),
      h('p', { class: 'ladder-label', text: T('successSum') }),
      h('p', { class: 'eq eq--small num', text: `${sumText(r, [], false)} = ${r.perimeter}` }),
      h('p', { class: 'ladder-label', text: T('successMissing') }),
      ...missing.map((e) => {
        const rr = rel(e.number);
        const working = rr ? relationWorking(r, rr, e.length, edgeName) : String(e.length);
        return h('p', { class: 'eq eq--small num' }, h('span', { text: `${T('edgeName', { n: e.number })}: ` }), h('span', { text: working }));
      }),
      h('span', { class: 'side__grow' }),
      last ? this.btn('btnNextMission', 'btn--primary btn--big', 'next-mission', () => this.actions.dispatch({ type: 'NEXT' }), true)
        : this.btn('btnFinish', 'btn--primary btn--big', 'finish', () => this.actions.dispatch({ type: 'FINISH' }), true));
  }

  private inspectCard(r: Route, st: Readonly<GameState>): HTMLElement {
    return h('div', { class: 'card' },
      h('p', { class: 'kicker', text: targetLabel(r, st.edgeIndex) }),
      h('p', { class: 'h2' }, h('span', { text: `${T('hudRopeLeft')} ` }), h('b', { class: 'num', text: String(st.remaining) })),
      h('span', { class: 'side__grow' }),
      this.btn('btnBack', 'btn--primary btn--big', 'close-chart', () => this.actions.closeInspect(), true));
  }

  private mapCard(r: Route, st: Readonly<GameState>): HTMLElement {
    this.mapTarget = h('p', { class: 'kicker', 'data-testid': 'target' });
    this.mapRope = h('b', { class: 'num', 'data-testid': 'rope-left' });
    this.mapEq = h('p', { class: 'eq num', 'data-testid': 'equation' });
    this.mapSafe = h('p', { class: 'body' });
    this.fireBtn = h('button', { class: 'btn btn--primary btn--big fire', type: 'button', 'data-testid': 'fire', 'data-autofocus': true }, T('btnFire'));
    onAction(this.panelScope, this.fireBtn, () => this.actions.dispatch({ type: 'FIRE' }), 400);
    this.speedBtn = h('button', { class: 'btn speed', type: 'button', 'data-testid': 'speed' });
    onAction(this.panelScope, this.speedBtn, () => this.actions.dispatch({ type: 'SPEED' }));
    const card = h('div', { class: 'card' }, this.mapTarget,
      h('p', { class: 'h2' }, h('span', { text: `${T('hudRopeLeft')} ` }), this.mapRope), this.mapSafe, this.mapEq,
      h('span', { class: 'side__grow' }), h('div', { class: 'actions' }, this.fireBtn, this.speedBtn));
    this.updateMap(r, st, null, false);
    return card;
  }

  /** Map view: refresh target, balance, equation and the Fire state without rebuilding the panel. */
  updateMap(r: Route, st: Readonly<GameState>, equation: string | null, busy: boolean): void {
    if (!this.mapRope) return;
    setText(this.mapTarget, st.phase === 'success' ? T('returnBase') : targetLabel(r, Math.min(st.edgeIndex, r.edges.length - 1)));
    setText(this.mapRope, String(st.remaining));
    setText(this.mapSafe, T('hudSafe', { n: st.collectedIds.length }));
    if (equation !== null) setText(this.mapEq, equation);
    if (this.fireBtn) {
      this.fireBtn.disabled = busy;
      this.fireBtn.classList.toggle('is-busy', busy);
      setText(this.fireBtn, busy ? T('hudSliding') : T('btnFire'));
    }
    if (this.speedBtn) {
      setText(this.speedBtn, `${st.speed}×`);
      this.speedBtn.setAttribute('aria-label', T('hudSpeed', { n: st.speed }));
    }
  }

  focusPrimary(): void {
    this.side.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
  }

  enterAnim(): void {
    enter(this.el.querySelector('.chart-slot') as HTMLElement);
  }

  dispose(): void {
    this.panelScope.dispose();
    this.scope.dispose();
    this.chart.destroy();
    this.el.remove();
  }
}
