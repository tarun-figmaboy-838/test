// The director: renders controller state. It mounts the right screens, runs stage sequences with the transition
// token they were started under, routes input (touch, mouse and keyboard share one action path), and holds the
// clock for anything that blocks input: pause, hidden tabs, resizing, context loss and settling panels.

import { Audio } from './audio/audio';
import type { GameController, GameEvent, GameState, Phase } from './game/controller';
import type { Route } from './game/route';
import type { Seq } from './game/sequence';
import { secondsLeft, urgentFor } from './game/tide';
import { Captions, lineSeconds, type Line } from './ui/captions';
import { failKey } from './game/script';
import { Desk, postLabel, targetLabel } from './ui/desk';
import { h, Scope } from './ui/dom';
import { Hud } from './ui/hud';
import { isReduced, setReducedMotion } from './ui/motion';
import { Dialogs, Practice, Recap, showToast, SkipButton, TitleScreen } from './ui/screens';
import type { Stage, StageEnv, TideView } from './world/stage';

const ACTIVE: Phase[] = ['intro', 'brief', 'practice', 'survey', 'plan', 'target', 'flight', 'slide', 'shotFail', 'tideFail', 'retry', 'success', 'transition', 'finale'];
const SKIPPABLE: Phase[] = ['intro', 'transition', 'finale'];
const SPEED_SCALED: Phase[] = ['flight', 'slide'];

export interface DirectorOptions {
  app: HTMLElement;
  ui: HTMLElement;
  ctrl: GameController;
  /** The 3D stage, or null in map view. */
  world: Stage | null;
  /** The chart stage (map view, and reduced motion during legs). */
  makeMap: (desk: Desk, env: StageEnv) => Stage;
  audio: Audio;
  live: HTMLElement;
  alert: HTMLElement;
}

export class Director {
  readonly ctrl: GameController;
  readonly desk: Desk;
  readonly hud: Hud;
  readonly captions: Captions;
  private title: TitleScreen;
  private skip: SkipButton;
  private dialogs: Dialogs;
  private practice: Practice | null = null;
  private recap: Recap | null = null;
  private world: Stage | null;
  private map: Stage;
  private audio: Audio;
  private scope = new Scope();
  private seq: Seq | null = null;
  private seqPhase: Phase | null = null;
  private seqStage: Stage | null = null;
  private lastFrame = 0;
  private raf = 0;
  private equation = '';
  private lost: string[] = [];
  private resizeTimer = 0;
  private inputBlocked = false;
  private routeIndex = -1;
  private env: StageEnv;
  private running = false;
  private titleNotice: string | null = null;
  private ctxLost = false;
  private muteSay = false;
  private ctxNote: HTMLElement | null = null;
  /** For tests: frames rendered and sequences started. */
  readonly stats = { frames: 0, seqs: 0, toasts: 0 };

  constructor(private o: DirectorOptions) {
    this.ctrl = o.ctrl;
    this.world = o.world;
    this.audio = o.audio;
    const dispatch = (ev: GameEvent) => this.dispatch(ev);
    this.env = {
      say: (line) => this.say(line),
      sfx: (name, opts) => this.audio.play(name, opts),
      loop: (name, on, opts) => this.audio.loop(name, on, opts),
    };
    this.captions = new Captions(o.ui, {
      play: (key) => {
        if (!this.ctrl.state.settings.sound || !I18n.voice(key)) return null;
        const a = I18n.say(key);
        if (a) a.volume = this.audio.speechVolume();
        return a;
      },
      duck: (on) => this.audio.duck(on),
    });
    this.desk = new Desk(o.ui, {
      dispatch,
      pause: () => this.pause(),
      closeInspect: () => this.closeInspect(),
      settled: () => { if (this.ctrl.state.phase === 'plan') this.ctrl.settled(); },
    });
    this.hud = new Hud(o.ui, { dispatch, pause: () => this.pause(), openChart: () => this.openInspect() });
    this.title = new TitleScreen(o.ui, {
      start: () => this.startPressed(),
      continue: () => { this.audio.unlock(); this.dispatch({ type: 'CONTINUE' }); },
      settings: () => this.openSettings(),
    });
    this.skip = new SkipButton(o.ui);
    this.dialogs = new Dialogs(o.ui);
    this.map = o.makeMap(this.desk, this.env);
    this.ctrl.subscribe((s, prev, ev) => this.onState(s, prev, ev));
    this.ctrl.onCue((c) => {
      if (c.type === 'rising') {
        const text = c.urgent.kind === 'base' ? T('risingBase') : T('risingAt', { name: c.urgent.name as string });
        showToast(this.o.ui, text, true, 2.2);
        this.stats.toasts++;
        this.announce(text);
        if (['target', 'flight', 'slide'].includes(this.ctrl.state.phase)) this.say({ speaker: 'spkBase', key: 'voRising' });
      } else if (c.type === 'pulse') this.audio.play('tidePulse');
    });
    this.bindInput();
    this.applySettings(this.ctrl.state.settings);
  }

  get stage(): Stage {
    // Map view, or reduced motion during the legs: the chart carries the action over a still overhead world.
    if (!this.world) return this.map;
    const leg = ['target', 'flight', 'slide', 'shotFail'].includes(this.ctrl.state.phase);
    return leg && isReduced() ? this.map : this.world;
  }

  private get mapMode(): boolean {
    return this.stage === this.map;
  }

  get route(): Route {
    return this.ctrl.route;
  }

  dispatch(ev: GameEvent): boolean {
    if (this.inputBlocked && ['KEY', 'ERASE', 'CLEAR', 'LOAD', 'FIRE', 'READY', 'ACK', 'RETRY', 'RETRY_UNTIMED', 'NEXT', 'FINISH'].includes(ev.type)) return false;
    return this.ctrl.dispatch(ev);
  }

  start(): void {
    this.running = true;
    this.lastFrame = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
    if (this.ctrl.state.saveCorrupt) this.titleNotice = T('saveCorrupt');
    this.ctrl.dispatch({ type: 'BOOTED' });
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  // ------------------------------------------------------------------ frame
  private frame(now: number): void {
    const real = Math.min(0.1, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    const s = this.ctrl.state;
    const dt = s.paused || this.ctxLost ? 0 : real;
    this.stats.frames++;
    this.ctrl.tick();
    this.captions.update(dt);
    if (this.seq && !this.seq.done) {
      const k = this.seqPhase && SPEED_SCALED.includes(this.seqPhase) ? s.speed : 1;
      this.seq.update(dt * k);
    }
    const tide = this.tideView();
    this.world?.update(dt, s, tide);
    if (this.map !== this.world) this.map.update(dt, s, tide);
    this.audio.tick();
    this.refreshTimers(tide);
  }

  private tideView(): TideView {
    const s = this.ctrl.state, r = this.route;
    const timed = this.ctrl.timed;
    const elapsed = this.ctrl.clock.elapsed();
    const manual = Math.min(1, s.edgeIndex / r.edges.length);
    const flood = r.pickups.map((p) => (timed ? Math.min(1, elapsed / (p.deadline as number)) : manual * 0.9));
    for (const name of this.lost) { const p = r.pickups.find((x) => x.name === name); if (p) flood[p.pickup as number] = 1; }
    const day = timed ? Math.min(1, elapsed / r.baseCutoff) : manual * 0.9;
    return { elapsed, flood, day, collected: s.collectedIds, lost: this.lost };
  }

  private refreshTimers(tide: TideView): void {
    const s = this.ctrl.state, r = this.route;
    if (!this.desk.visible && !this.hud.visible) return;
    const timed = this.ctrl.timed;
    let name: string | null = null, seconds: number | null = null, note: string | null = null, urgent = false;
    const u = urgentFor(r, s.collectedIds);
    if (['plan', 'target', 'flight', 'slide', 'survey', 'brief'].includes(s.phase)) {
      name = u.kind === 'base' ? T('hudBase') : (u.name as string);
      if (timed) {
        seconds = secondsLeft(u.deadline, tide.elapsed);
        urgent = seconds <= 20 && s.phase !== 'survey';
      } else note = T('tideUntimed');
    } else note = ['retry', 'shotFail', 'tideFail'].includes(s.phase) ? T('tidePaused') : null;
    if (this.desk.visible) this.desk.setTimer(name, seconds, note, urgent);
    if (this.hud.visible) {
      const busy = s.phase !== 'target' || this.ctrl.clock.isHeld('settle');
      const flood = timed && u.kind === 'pickup' ? tide.flood[u.index] : tide.day;
      this.hud.update(r, s, { name: name ?? '', seconds, note, urgent, flood }, busy);
    }
    if (this.desk.mode === 'map') this.desk.updateMap(r, s, null, s.phase !== 'target' || this.ctrl.clock.isHeld('settle'));
    const marks = (this.mapMode ? this.map : this.world ?? this.map) as Stage & { riders?: () => import('./ui/chart').RiderMark[] };
    if (marks.riders) {
      const list = marks.riders();
      this.hud.mini.setRiders(list);
      if (this.desk.visible && (this.desk.mode === 'inspect' || this.desk.mode === 'map')) this.desk.chart.setRiders(list);
    }
  }

  // ------------------------------------------------------------------ sequences
  private run(seq: Seq, phase: Phase, onEnd: (token: number) => void, stage: Stage = this.stage): void {
    this.seq?.cancel();
    const token = this.ctrl.state.token;
    this.seq = seq;
    this.seqPhase = phase;
    this.seqStage = stage;
    this.stats.seqs++;
    seq.onEnd(() => {
      // Lines from the skipped part are dropped; lines from whatever comes next play normally.
      this.muteSay = false;
      if (this.seq === seq) { this.seq = null; this.seqPhase = null; }
      if (this.ctrl.state.token === token) onEnd(token);
    });
    if (SKIPPABLE.includes(phase)) this.skip.show(() => this.skipNow());
    else this.skip.hide();
  }

  private skipNow(): void {
    const seq = this.seq;
    if (!seq || !this.seqPhase || !SKIPPABLE.includes(this.seqPhase)) return;
    this.captions.clear();
    this.audio.loop('engine', false);
    this.audio.loop('wind', false);
    this.muteSay = true;
    seq.skip();
    this.muteSay = false;
  }

  private cancelSeq(): void {
    this.seq?.cancel();
    this.seq = null;
    this.seqPhase = null;
    this.skip.hide();
  }

  // ------------------------------------------------------------------ state changes
  private onState(s: Readonly<GameState>, prev: Readonly<GameState>, ev: GameEvent | { type: 'TICK' }): void {
    if (s.settings !== prev.settings) this.applySettings(s.settings, prev.settings);
    if (s.paused !== prev.paused) this.onPause(s.paused);
    if (s.missionIndex !== this.routeIndex && s.phase !== 'boot' && s.phase !== 'title') this.setMission(s.missionIndex);
    if (s.phase !== prev.phase || s.token !== prev.token && ev.type !== 'TICK' && phaseChanged(ev)) this.enter(s, prev, ev);
    else this.refresh(s, prev, ev);
  }

  private setMission(i: number): void {
    this.routeIndex = i;
    const r = this.ctrl.routes[i], t = this.ctrl.teaching[i];
    this.desk.setMission(r, t, i);
    this.hud.setMission(r);
    this.world?.setMission(r, t, i);
    if (this.map !== this.world) this.map.setMission(r, t, i);
  }

  private refresh(s: Readonly<GameState>, prev: Readonly<GameState>, ev: GameEvent | { type: 'TICK' }): void {
    if (ev.type === 'KEY' || ev.type === 'ERASE' || ev.type === 'CLEAR') {
      this.desk.updateEntry(s.entered);
      this.audio.play(ev.type === 'KEY' ? 'key' : 'keyErase');
      if (ev.type === 'KEY') this.desk.pressKey(String(ev.digit));
    }
    if (s.speed !== prev.speed) this.audio.play('uiTap');
  }

  private enter(s: Readonly<GameState>, prev: Readonly<GameState>, ev: GameEvent | { type: 'TICK' }): void {
    const phase = s.phase;
    const keepSeq = (prev.phase === 'flight' && phase === 'slide');
    if (!keepSeq) this.cancelSeq();
    // A new screen stops the last one's lines (cinematic and gameplay lines carry on through the shot and slide).
    if (['title', 'retry', 'recap', 'transition', 'intro', 'brief', 'practice', 'finale'].includes(phase)) this.captions.clear();
    if (phase !== 'practice') { this.practice?.dispose(); this.practice = null; }
    if (phase !== 'recap') { this.recap?.dispose(); this.recap = null; }
    if (phase !== 'title') this.title.hide();
    const r = this.route;
    const tok = s.token;
    const disp = (e: GameEvent) => this.ctrl.dispatch(e);
    this.o.app.dataset.phase = phase;
    const inMission = !['boot', 'title', 'recap', 'finale', 'intro', 'practice'].includes(phase);
    if (!inMission) this.hud.hide();

    switch (phase) {
      case 'title': {
        this.desk.hide();
        this.audio.stopAll();
        this.world?.titleView();
        this.map.titleView();
        this.lost = [];
        this.title.show(s.canContinue, this.titleNotice);
        this.titleNotice = null;
        break;
      }
      case 'intro': {
        this.desk.hide();
        this.lost = [];
        this.stage.resetAttempt(s);
        this.audio.setMusic('off');
        this.run(this.stage.introSeq(), 'intro', (t) => disp({ type: 'INTRO_DONE', token: t }));
        break;
      }
      case 'brief': {
        this.desk.hide();
        this.audio.setMusic('play');
        const seq = this.stage.briefSeq();
        this.run(seq, 'brief', (t) => {
          this.desk.show();
          this.desk.chart.clearMarks();
          this.desk.chart.setProgress({ revealed: [], done: 0, safe: [], flooded: [], next: null });
          this.desk.setMode('brief', this.ctrl.state);
          this.frameChart(true);
          // The brief card's line is spoken; hold it until it has been said (and long enough to read).
          this.say({ speaker: 'spkBase', key: 'briefRelay' });
          const hold = Math.max(isReduced() ? 0.9 : 2.2, lineSeconds('briefRelay') + 0.6) * 1000;
          // Count only unpaused time: an event sent while paused would be dropped and leave the brief stuck.
          let waited = 0;
          let last = performance.now();
          const tick = () => {
            if (this.ctrl.state.token !== t) return;
            const now = performance.now();
            if (!this.ctrl.state.paused && document.visibilityState === 'visible') waited += now - last;
            last = now;
            if (waited >= hold) disp({ type: 'BRIEF_DONE', token: t });
            else setTimeout(tick, 100);
          };
          setTimeout(tick, 100);
        });
        break;
      }
      case 'practice': {
        this.desk.hide();
        this.practice = new Practice(this.o.ui, () => disp({ type: 'PRACTICE_DONE' }), (n) => this.audio.play(n),
          (key, now) => this.say({ speaker: 'spkBase', key }, now));
        break;
      }
      case 'survey': {
        this.hud.hide();
        if (prev.phase !== 'brief' || prev.attemptId !== s.attemptId) this.stage.resetAttempt(s);
        this.lost = [];
        this.audio.setMusic('calc');
        this.showDesk('survey', s);
        this.desk.chart.focusPost(r.pickups[0].index);
        // the island times, this mission's inside line, then what to do
        this.say({ speaker: 'spkBase', key: 'voSurvey' }, true);
        if (this.ctrl.teach.surveyKey) this.say({ speaker: 'spkBase', key: this.ctrl.teach.surveyKey });
        this.say({ speaker: 'spkBase', key: 'voSurveyReady' });
        setTimeout(() => { if (this.ctrl.state.token === tok) this.desk.chart.focusPost(null); }, 3200);
        break;
      }
      case 'plan': {
        this.hud.hide();
        if (prev.phase === 'retry' || prev.phase === 'title') { this.lost = []; this.stage.resetAttempt(s); this.map.resetAttempt(s); }
        this.audio.setMusic('calc');
        this.equation = '';
        this.hud.setEquation('');
        this.showDesk('plan', s);
        // the question; on a mission's first plan also its goal, and the first time ever how to enter it
        this.say({ speaker: 'spkBase', key: 'planQuestion' }, true);
        if (prev.phase === 'survey') {
          if (this.ctrl.teach.goalKey) this.say({ speaker: 'spkBase', key: this.ctrl.teach.goalKey });
          if (s.missionIndex === 0) this.say({ speaker: 'spkBase', key: 'voPlanHow' });
        }
        break;
      }
      case 'target': {
        if (prev.phase === 'plan') {
          // the plan's lines give way to the shot
          if (s.edgeIndex === 0 && s.missionIndex === 0 && !this.firedOnce) this.say({ speaker: 'spkBase', key: 'voFireFirst' }, true);
          else this.captions.clear();
          this.audio.play('spoolWind');
          this.audio.play('pinLock');
          this.announce(T('a11yLoaded', { n: s.loaded, target: targetLabel(r, s.edgeIndex) }));
        }
        if (prev.phase === 'slide') this.afterLeg(s, prev);
        if (prev.phase === 'slide' && r.edges[s.edgeIndex].to === 0) this.say({ speaker: 'spkBase', key: 'voLastLeg' });
        if (prev.phase === 'title') { this.stage.restoreProgress(s); this.map.restoreProgress(s); }
        this.audio.setMusic('play');
        const stage = this.stage;
        if (this.mapMode) {
          this.showDesk('map', s);
          this.desk.updateMap(r, s, this.equation || null, true);
        } else {
          this.desk.hide();
          this.hud.show();
        }
        this.run(stage.aimSeq(s), 'target', () => {
          this.ctrl.settled();
          this.announce(T('a11yFireReady', { target: targetLabel(r, s.edgeIndex) }));
          if (this.mapMode) this.desk.focusPrimary(); else this.hud.fire.focus({ preventScroll: true });
        }, stage);
        break;
      }
      case 'flight': {
        this.firedOnce = true;
        const shot = s.shot!;
        const stage = this.stage;
        this.run(stage.flightSeq(s, shot,
          () => disp({ type: 'LATCH', token: tok }),
          () => disp({ type: 'FLIGHT_FAILED', token: tok })), 'flight', () => undefined, stage);
        break;
      }
      case 'slide': {
        const shot = prev.shot ?? s.shot;
        if (!shot) break;
        const before = shot.before, after = s.remaining;
        this.equation = `${before} − ${shot.required} = ${after} ${T('units')}`;
        this.hud.setEquation(this.equation);
        if (this.desk.mode === 'map') this.desk.updateMap(r, s, this.equation, true);
        this.announce(T('a11yLatched', { a: before, b: shot.required, c: after }));
        if (s.revealedEdges.length !== prev.revealedEdges.length) { this.desk.describe(s.revealedEdges); this.audio.play('reveal'); }
        const to = r.posts[r.edges[shot.edgeIndex].to];
        const joiner = to.kind === 'diver' && to.name && !s.collectedIds.includes(to.name) ? to.name : null;
        const riders = ['op', ...s.collectedIds];
        const stage = this.seqStage && this.seqPhase === null ? this.seqStage : this.stage;
        this.run(stage.slideSeq(s, shot, riders, joiner), 'slide', (t) => disp({ type: 'SLIDE_DONE', token: t }), stage);
        break;
      }
      case 'shotFail': {
        const shot = s.shot!;
        this.hud.hide();
        const stage = this.stage;
        this.audio.play('failMech');
        this.say({ speaker: 'spkBase', key: failKey(shot.outcome) }, true);
        this.run(stage.shotFailSeq(s, shot), 'shotFail', () => {
          this.showDesk('fail', this.ctrl.state);
          this.desk.chart.showFail(shot);
          // the check-style hint shown on the card
          const d = this.ctrl.state.failure?.diagnosis;
          if (d) this.say({ speaker: 'spkBase', key: d.hintKey });
        }, stage);
        break;
      }
      case 'tideFail': {
        this.hud.hide();
        this.desk.hide();
        const f = s.failure!;
        if (f.kind === 'tideIsland' && f.name) this.lost = [...this.lost, f.name];
        this.audio.play(f.kind === 'tideBase' ? 'gateShut' : 'tideRush');
        this.announce(f.kind === 'tideBase' ? T('gateClosed') : T('tideReached', { name: f.name ?? '' }));
        this.say({ speaker: 'spkBase', key: f.kind === 'tideBase' ? 'voGateLost' : 'voTideLost' }, true);
        this.run(this.world ? this.world.tideFailSeq(s, f) : this.map.tideFailSeq(s, f), 'tideFail', (t) => disp({ type: 'TIDE_DONE', token: t }), this.world ?? this.map);
        break;
      }
      case 'retry': {
        this.hud.hide();
        this.audio.setMusic('calc');
        this.showDesk('retry', s);
        const f = s.failure;
        const chart = this.desk.chart;
        chart.clearMarks();
        if (f?.shot) chart.showFail(f.shot);
        if (f?.diagnosis) {
          if (f.diagnosis.highlightEdges.length) chart.highlight(f.diagnosis.highlightEdges);
          if (f.level === 2 || f.diagnosis.showLoop) chart.trace();
          if (f.level === 2) this.say({ speaker: 'spkBase', key: 'traceNote' }, true);
        }
        if (f && (f.kind === 'tideIsland' || f.kind === 'tideBase')) {
          chart.setProgress({ revealed: [], done: 0, safe: [], flooded: f.name ? [f.name] : [], next: null });
        }
        break;
      }
      case 'success': {
        this.hud.hide();
        this.audio.play('returnCadence');
        this.announce(T('a11yHome'));
        this.say({ speaker: 'spkBase', key: 'voHome' }, true);
        this.audio.setMusic('play');
        const stage = this.world ?? this.map;
        this.run(stage.successSeq(s), 'success', () => {
          this.showDesk('success', this.ctrl.state);
          this.desk.chart.setGold(true);
        }, stage);
        break;
      }
      case 'transition': {
        this.desk.hide();
        this.lost = [];
        this.stage.resetAttempt(s);
        this.run(this.stage.transitionSeq(s.missionIndex, this.ctrl.teach.transitionKey ?? null, s.mode === 'replay'), 'transition', (t) => disp({ type: 'TRANSITION_DONE', token: t }));
        break;
      }
      case 'finale': {
        this.desk.hide();
        this.audio.setMusic('finale');
        this.run(this.stage.finaleSeq(), 'finale', (t) => disp({ type: 'FINALE_DONE', token: t }));
        break;
      }
      case 'recap': {
        this.desk.hide();
        this.audio.setMusic('title');
        this.say({ speaker: 'spkBase', key: 'voRecap' }, true);
        this.recap = new Recap(this.o.ui, this.ctrl.routes, this.ctrl.teaching, s.progress.best, {
          replay: (i) => disp({ type: 'REPLAY', missionIndex: i }),
          playAgain: () => this.confirmNewRun(() => disp({ type: 'PLAY_AGAIN' })),
          home: () => disp({ type: 'HOME' }),
        });
        break;
      }
      default:
        break;
    }
    void ev;
  }

  /** After a leg lands: one rescue, once, and the "[Name] joined!" note. */
  private afterLeg(s: Readonly<GameState>, prev: Readonly<GameState>): void {
    const r = this.route;
    if (s.joined) {
      showToast(this.o.ui, T('joined', { name: s.joined }));
      this.stats.toasts++;
      this.audio.play('joinNote');
      this.announce(T('a11yJoined', { name: s.joined, n: s.collectedIds.length }));
    } else {
      const reached = r.posts[r.edges[prev.edgeIndex].to];
      // the spoken caption says it; no second copy in a toast
      if (reached.kind === 'relay') { this.announce(T('a11yRelay')); this.say({ speaker: 'spkBase', key: 'relayTurn' }); }
    }
    this.syncChartProgress(s);
  }

  private syncChartProgress(s: Readonly<GameState>): void {
    const r = this.route;
    const p = {
      revealed: s.revealedEdges, done: s.phase === 'success' ? r.edges.length : s.edgeIndex, safe: s.collectedIds,
      flooded: this.lost, next: s.phase === 'target' ? r.edges[s.edgeIndex].to : null,
    };
    this.desk.chart.setProgress(p);
    this.hud.mini.setProgress(p);
  }

  private showDesk(mode: Parameters<Desk['setMode']>[0], s: Readonly<GameState>): void {
    const wasHidden = !this.desk.visible;
    this.desk.show();
    if (mode === 'plan' || mode === 'survey' || (mode === 'retry' && s.failure?.kind !== 'tideIsland')) this.desk.chart.clearMarks();
    this.syncChartProgress(s);
    this.desk.describe(s.revealedEdges);
    this.desk.setMode(mode, s);
    this.frameChart(!wasHidden || isReduced());
  }

  /** Point the 3D camera so the islands sit exactly under the chart (orthographic, north up). */
  private frameChart(instant: boolean): void {
    if (!this.world) return;
    const host = this.desk.chart.svg.parentElement as HTMLElement;
    const rect = host.getBoundingClientRect();
    const seq = this.world.surveyView(rect, instant);
    if (!this.seq) { this.seq = seq; this.seqPhase = null; }
  }

  private openInspect(): void {
    const s = this.ctrl.state;
    if (!['target', 'flight', 'slide'].includes(s.phase) || this.mapMode) return;
    this.hud.hide();
    this.desk.show();
    this.syncChartProgress(s);
    this.desk.setMode('inspect', s);
  }

  private closeInspect(): void {
    if (this.desk.mode !== 'inspect') return;
    this.desk.hide();
    if (['target', 'flight', 'slide'].includes(this.ctrl.state.phase)) this.hud.show();
  }

  // ------------------------------------------------------------------ captions, a11y
  /** Speak a line (caption, and the clip when one exists). Silent while a skipped sequence fast-forwards. */
  say(line: Line, interrupt = false): void {
    if (this.muteSay) return;
    this.captions.say(line, undefined, interrupt);
  }

  /** Whether the player has fired a rope yet this run (the first shot is coached). */
  private firedOnce = false;

  announce(text: string): void {
    const el = this.o.live;
    el.textContent = '';
    requestAnimationFrame(() => { el.textContent = text; });
  }

  // ------------------------------------------------------------------ title, pause, settings
  private startPressed(): void {
    this.audio.unlock();
    this.confirmNewRun(() => this.dispatch({ type: 'START' }));
  }

  private confirmNewRun(go: () => void): void {
    if (!this.ctrl.state.canContinue && this.ctrl.state.phase !== 'recap') { go(); return; }
    if (this.ctrl.state.phase === 'recap') { go(); return; }
    this.dialogs.confirm('confirmNewTitle', 'confirmNewBody', 'btnStartOver', () => { this.dialogs.close(); go(); }, () => this.dialogs.close());
  }

  private openSettings(): void {
    this.dialogs.showSettings(this.ctrl.state.settings, {
      close: () => this.dialogs.close(),
      change: (patch) => this.dispatch({ type: 'SETTINGS', patch }),
    });
  }

  pause(): void {
    const s = this.ctrl.state;
    if (!ACTIVE.includes(s.phase) || s.paused) return;
    this.ctrl.dispatch({ type: 'PAUSE' });
  }

  private onPause(paused: boolean): void {
    this.audio.pause(paused);
    this.captions.pauseAudio(paused);
    if (paused) {
      const s = this.ctrl.state;
      this.dialogs.showPause(s.settings, {
        canRestart: !['intro', 'brief', 'practice', 'finale', 'recap'].includes(s.phase),
        resume: () => this.resume(),
        restart: () => this.dialogs.confirm('confirmRestartTitle', 'confirmRestartBody', 'btnRestartConfirm', () => {
          this.dialogs.close();
          this.lost = [];
          this.dispatch({ type: 'RESTART_MISSION' });
          this.ctrl.dispatch({ type: 'RESUME' });
        }, () => this.onPause(true)),
        home: () => {
          const active = ['plan', 'target', 'flight', 'slide'].includes(this.ctrl.state.phase);
          const go = () => { this.dialogs.close(); this.ctrl.dispatch({ type: 'HOME' }); };
          if (active) this.dialogs.confirm('confirmHomeTitle', 'confirmHomeBody', 'btnLeave', go, () => this.onPause(true));
          else go();
        },
        change: (patch) => this.dispatch({ type: 'SETTINGS', patch }),
      });
    } else if (this.dialogs.isOpen) {
      this.dialogs.close();
    }
  }

  private resume(): void {
    // Input comes back only once focus has returned to the page.
    this.ctrl.hold('resume', true);
    this.dialogs.close();
    this.ctrl.dispatch({ type: 'RESUME' });
    const release = () => {
      if (document.hasFocus() || document.visibilityState === 'visible') this.ctrl.hold('resume', false);
      else window.addEventListener('focus', () => this.ctrl.hold('resume', false), { once: true });
    };
    requestAnimationFrame(() => requestAnimationFrame(release));
  }

  private applySettings(st: GameState['settings'], prev?: GameState['settings']): void {
    this.audio.apply(st);
    this.captions.setVisible(st.captions);
    setReducedMotion(st.reducedMotion);
    this.o.app.classList.toggle('reduce-motion', st.reducedMotion);
    if (prev && prev.reducedMotion !== st.reducedMotion && this.ctrl.state.phase === 'target') {
      // The leg view changes between the 3D follow and the chart; re-enter the aim cleanly.
      const s = this.ctrl.state;
      if (this.mapMode) { this.hud.hide(); this.showDesk('map', s); } else { this.desk.hide(); this.hud.show(); }
    }
  }

  // ------------------------------------------------------------------ input
  private bindInput(): void {
    // Held keys never repeat an action.
    this.scope.on(window, 'keydown', (e) => {
      const k = e as KeyboardEvent;
      if (k.repeat && (k.key === 'Enter' || k.key === ' ')) { k.preventDefault(); k.stopPropagation(); }
    }, { capture: true });
    this.scope.on(window, 'keydown', (e) => this.onKey(e as KeyboardEvent));
    this.scope.on(document, 'visibilitychange', () => {
      const hidden = document.visibilityState === 'hidden';
      this.ctrl.hold('hidden', hidden);
      if (hidden) {
        this.ctrl.saveClock();
        if (['plan', 'target', 'flight', 'slide', 'intro', 'transition', 'finale', 'survey'].includes(this.ctrl.state.phase)) this.pause();
      }
    });
    const onResize = () => {
      this.ctrl.hold('resize', true);
      this.inputBlocked = true;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        this.world?.resize();
        this.desk.chart.layout();
        this.hud.mini.layout();
        if (this.desk.visible) this.frameChart(true);
        this.inputBlocked = false;
        this.ctrl.hold('resize', false);
      }, 320);
    };
    // Closing or reloading the page keeps the tide where it was.
    this.scope.on(window, 'pagehide', () => this.ctrl.saveClock());
    this.scope.on(window, 'resize', onResize);
    this.scope.on(window, 'orientationchange', onResize);
    // Background canvas clicks do nothing (no tap-through into the world).
    this.scope.on(this.o.app.querySelector('#world') as HTMLElement, 'pointerdown', (e) => e.preventDefault());
  }

  private onKey(e: KeyboardEvent): void {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    const s = this.ctrl.state;
    if (this.dialogs.isOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (this.dialogs.kind === 'pause') this.resume();
        else if (this.dialogs.kind === 'confirm' && s.paused) this.onPause(true);
        else this.dialogs.close();
      }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); this.pause(); return; }
    if (this.inputBlocked || s.paused) return;
    const active = document.activeElement as HTMLElement | null;
    const onButton = !!active && (active.tagName === 'BUTTON' || active.getAttribute('role') === 'button' || active.tagName === 'INPUT');
    const digit = /^[0-9]$/.test(e.key) ? Number(e.key) : null;
    if (s.phase === 'practice' && digit !== null) { this.practice?.key(digit); return; }
    if (s.phase === 'plan') {
      if (digit !== null) { e.preventDefault(); this.dispatch({ type: 'KEY', digit }); return; }
      if (e.key === 'Backspace') { e.preventDefault(); this.dispatch({ type: 'ERASE' }); return; }
      if (e.key === 'Delete') { e.preventDefault(); this.dispatch({ type: 'CLEAR' }); return; }
      if (e.key === 'Enter' && (!onButton || active?.classList.contains('key'))) { e.preventDefault(); this.dispatch({ type: 'LOAD' }); return; }
    }
    if (s.phase === 'target' && e.key === ' ') {
      const fireFocused = active?.getAttribute('data-testid') === 'fire';
      if (!onButton || fireFocused) { e.preventDefault(); this.dispatch({ type: 'FIRE' }); }
    }
  }

  /** The 3D context was lost or restored: freeze time and input until it is back (the clock holds 'context'). */
  contextLost(lost: boolean): void {
    if (lost === this.ctxLost) return;
    this.ctxLost = lost;
    this.ctrl.hold('context', lost);
    this.inputBlocked = lost;
    if (lost) {
      this.ctxNote = h('div', { class: 'ctx-lost', role: 'status', 'data-testid': 'ctx-lost' }, T('ctxLost'));
      this.o.ui.appendChild(this.ctxNote);
      this.announce(T('ctxLost'));
    } else {
      this.ctxNote?.remove();
      this.ctxNote = null;
      if (this.desk.visible) this.frameChart(true);
    }
  }

  /** Test hook: number of listeners held by long-lived scopes (to catch duplicates across restarts). */
  listenerCount(): number {
    return this.scope.size;
  }

  dispose(): void {
    this.stop();
    this.scope.dispose();
    this.desk.dispose();
    this.hud.dispose();
    this.dialogs.dispose();
    this.practice?.dispose();
    this.recap?.dispose();
  }

  /** The tiny DOM element used for world-anchored labels. */
  static floatLayer(parent: HTMLElement): HTMLElement {
    const el = h('div', { class: 'layer', 'aria-hidden': 'true' });
    parent.appendChild(el);
    return el;
  }
}

function phaseChanged(ev: GameEvent | { type: 'TICK' }): boolean {
  return ['RETRY', 'RETRY_UNTIMED', 'RESTART_MISSION', 'CONTINUE', 'START', 'PLAY_AGAIN', 'REPLAY'].includes(ev.type);
}

export { postLabel };
