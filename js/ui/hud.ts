// In-world HUD for S10-S12: one minimal timer, crew count, rope balance, route inset, equation, speed and Fire.
// Fire stays visibly disabled for the whole fire -> hook -> clip -> slide -> land -> join sequence.

import type { GameEvent, GameState } from '../game/controller';
import type { Route } from '../game/route';
import { Chart } from './chart';
import { targetLabel } from './desk';
import { h, icon, onAction, Scope, setText } from './dom';
import { enter } from './motion';
import { formatClock } from '../game/tide';

export interface HudActions {
  dispatch(ev: GameEvent): void;
  pause(): void;
  openChart(): void;
}

export class Hud {
  readonly el: HTMLElement;
  readonly mini: Chart;
  private scope = new Scope();
  private name = h('span', { class: 'hud__name' });
  private safe = h('span', { class: 'pill__muted num' });
  private timerName = h('span');
  private timerTime = h('span', { class: 'timer__time num' });
  private timerPill: HTMLElement;
  private rope = h('b', { class: 'num', 'data-testid': 'rope-left' });
  private target = h('p', { class: 'hud__target pill', 'data-testid': 'target' });
  private eq = h('p', { class: 'hud__eq pill num', 'data-testid': 'equation' });
  private speed: HTMLButtonElement;
  readonly fire: HTMLButtonElement;
  private gauge = h('i');
  private shownEq = '';

  constructor(parent: HTMLElement, private actions: HudActions) {
    this.timerPill = h('div', { class: 'hud__center pill timer', role: 'timer', 'data-testid': 'hud-timer' }, h('span', { class: 'timer' }, icon('clock'), this.timerName), this.timerTime);
    const pauseBtn = h('button', { class: 'btn btn--round', type: 'button', 'aria-label': T('btnPause'), 'data-testid': 'hud-pause' }, icon('pause'));
    onAction(this.scope, pauseBtn, () => this.actions.pause());
    const miniBtn = h('button', { class: 'minimap', type: 'button', 'aria-label': T('hudOpenChart'), 'data-testid': 'minimap' });
    onAction(this.scope, miniBtn, () => this.actions.openChart());
    this.speed = h('button', { class: 'btn speed', type: 'button', 'data-testid': 'speed' });
    onAction(this.scope, this.speed, () => this.actions.dispatch({ type: 'SPEED' }));
    this.fire = h('button', { class: 'btn btn--primary fire', type: 'button', 'data-testid': 'fire' }, T('btnFire'));
    onAction(this.scope, this.fire, () => this.actions.dispatch({ type: 'FIRE' }), 400);
    this.el = h('div', { class: 'hud', hidden: true },
      h('div', { class: 'hud__left pill', 'data-testid': 'hud-crew' }, this.name, h('i', { class: 'pill__sep' }), this.safe),
      this.timerPill,
      h('div', { class: 'hud__right' }, h('div', { class: 'pill hud__rope' }, h('span', { class: 'pill__muted', text: T('hudRopeLeft') }), this.rope), pauseBtn),
      this.target,
      h('div', { class: 'tide-gauge', 'aria-hidden': 'true' }, this.gauge),
      miniBtn, this.eq,
      h('div', { class: 'hud__actions' }, this.speed, this.fire));
    parent.appendChild(this.el);
    this.mini = new Chart(miniBtn, { compact: true });
  }

  setMission(route: Route): void {
    setText(this.name, route.name);
    this.mini.setRoute(route);
    this.shownEq = '';
    setText(this.eq, '');
    this.eq.style.visibility = 'hidden';
  }

  show(): void {
    if (!this.el.hidden) return;
    this.el.hidden = false;
    this.el.parentElement?.classList.add('has-hud');
    this.mini.layout();
    enter(this.el.querySelectorAll('.pill, .minimap, .hud__actions'));
  }

  hide(): void {
    this.el.hidden = true;
    this.el.parentElement?.classList.remove('has-hud');
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  setEquation(text: string): void {
    if (text === this.shownEq) return;
    this.shownEq = text;
    setText(this.eq, text);
    this.eq.style.visibility = text ? 'visible' : 'hidden';
    if (text) enter(this.eq, { y: 6 });
  }

  update(route: Route, st: Readonly<GameState>, timer: { name: string; seconds: number | null; note: string | null; urgent: boolean; flood: number }, busy: boolean): void {
    setText(this.safe, T('hudSafe', { n: st.collectedIds.length }));
    setText(this.rope, String(st.remaining));
    setText(this.timerName, timer.name);
    setText(this.timerTime, timer.seconds === null ? (timer.note ?? '') : formatClock(timer.seconds));
    this.timerPill.classList.toggle('timer--urgent', timer.urgent);
    const edge = Math.min(st.edgeIndex, route.edges.length - 1);
    setText(this.target, st.phase === 'success' ? T('returnBase') : targetLabel(route, edge));
    this.gauge.style.transform = `scaleY(${Math.min(1, Math.max(0, timer.flood)).toFixed(3)})`;
    setText(this.speed, `${st.speed}×`);
    this.speed.setAttribute('aria-label', T('hudSpeed', { n: st.speed }));
    const fireReady = st.phase === 'target' && !busy;
    this.fire.disabled = !fireReady;
    this.fire.classList.toggle('is-busy', !fireReady);
    setText(this.fire, st.phase === 'flight' ? T('hudLineOut') : st.phase === 'slide' ? T('hudSliding') : T('btnFire'));
  }

  dispose(): void {
    this.scope.dispose();
    this.mini.destroy();
    this.el.remove();
  }
}
