// The one finite-state controller. Inputs dispatch events; views render state. Every asynchronous completion carries
// the transition token it was started with, and a stale token is ignored. Nothing here reads animation frames or text.

import { GameClock, type Now } from './clock';
import { planShot, type ShotPlan } from './rope';
import type { Route } from './route';
import { recordBest, starsFor } from './scoring';
import {
  type Checkpoint, type CheckpointPhase, type Progress, type SaveFile, type Settings, type Store,
  DEFAULT_SETTINGS, SAVE_VERSION, emptyProgress, parseSave,
} from './save';
import { type Diagnosis, type Teaching, diagnose, ladderLevel } from './teaching';
import { isExpired, secondsLeft, urgentFor, type Urgent } from './tide';

export type Phase =
  | 'boot' | 'title' | 'intro' | 'brief' | 'practice' | 'survey' | 'plan' | 'target' | 'flight' | 'slide'
  | 'shotFail' | 'tideFail' | 'retry' | 'success' | 'transition' | 'finale' | 'recap';

export type FailKind = 'short' | 'empty' | 'slack' | 'tideIsland' | 'tideBase';

export interface Failure {
  kind: FailKind;
  /** The shot that failed (maths misses only). */
  shot: ShotPlan | null;
  /** Targeted check for the entry (maths misses only). */
  diagnosis: Diagnosis | null;
  /** Hint ladder level after this miss (0 for timeouts). */
  level: 0 | 1 | 2 | 3;
  /** Diver whose island flooded (tideIsland). */
  name: string | null;
  entry: number | null;
}

export interface GameState {
  missionIndex: number;
  missionId: string;
  attemptId: number;
  phase: Phase;
  edgeIndex: number;
  entered: string;
  loaded: number;
  remaining: number;
  collectedIds: string[];
  elapsedActive: number;
  misses: number;
  revealedEdges: number[];
  speed: 1 | 2;
  settings: Settings;
  // ---- supporting fields
  token: number;
  shot: ShotPlan | null;
  failure: Failure | null;
  lastEntry: number | null;
  untimed: boolean;
  paused: boolean;
  mode: 'campaign' | 'replay';
  progress: Progress;
  /** Diver who joined on the latest completed leg (for "[Name] joined!"). */
  joined: string | null;
  /** Stars earned on the latest success. */
  earned: number;
  /** A saved run exists that Continue can restore. */
  canContinue: boolean;
  /** The save could not be read and was reset. */
  saveCorrupt: boolean;
}

export type GameEvent =
  | { type: 'BOOTED' }
  | { type: 'START' }
  | { type: 'CONTINUE' }
  | { type: 'INTRO_DONE'; token: number }
  | { type: 'BRIEF_DONE'; token: number }
  | { type: 'PRACTICE_DONE' }
  | { type: 'READY' }
  | { type: 'KEY'; digit: number }
  | { type: 'ERASE' }
  | { type: 'CLEAR' }
  | { type: 'LOAD' }
  | { type: 'FIRE' }
  | { type: 'LATCH'; token: number }
  | { type: 'FLIGHT_FAILED'; token: number }
  | { type: 'SLIDE_DONE'; token: number }
  | { type: 'TIDE_DONE'; token: number }
  | { type: 'ACK' }
  | { type: 'RETRY' }
  | { type: 'RETRY_UNTIMED' }
  | { type: 'NEXT' }
  | { type: 'TRANSITION_DONE'; token: number }
  | { type: 'FINISH' }
  | { type: 'FINALE_DONE'; token: number }
  | { type: 'REPLAY'; missionIndex: number }
  | { type: 'PLAY_AGAIN' }
  | { type: 'HOME' }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'RESTART_MISSION' }
  | { type: 'SPEED' }
  | { type: 'SETTINGS'; patch: Partial<Settings> };

export type Cue =
  | { type: 'rising'; urgent: Urgent }
  | { type: 'pulse'; urgent: Urgent }
  | { type: 'timeout'; failure: Failure }
  | { type: 'saved' };

type Listener = (s: Readonly<GameState>, prev: Readonly<GameState>, ev: GameEvent | { type: 'TICK' }) => void;
type CueListener = (c: Cue) => void;

const TIMED_PHASES: Phase[] = ['plan', 'target'];
const INPUT_WHILE_PAUSED = new Set<GameEvent['type']>(['RESUME', 'RESTART_MISSION', 'HOME', 'SETTINGS', 'PAUSE']);

export interface ControllerOptions {
  routes: Route[];
  teaching: Teaching[];
  store: Store;
  now?: Now;
}

export class GameController {
  readonly routes: Route[];
  readonly teaching: Teaching[];
  readonly clock: GameClock;
  private readonly store: Store;
  private s: GameState;
  private listeners = new Set<Listener>();
  private cueListeners = new Set<CueListener>();
  private warned = { rising: -1, pulse: -1 };
  private dispatching = false;
  private queue: (GameEvent | { type: 'TICK' })[] = [];

  constructor(opts: ControllerOptions) {
    this.routes = opts.routes;
    this.teaching = opts.teaching;
    this.store = opts.store;
    this.clock = new GameClock(opts.now);
    const loaded = parseSave(opts.store.read(), this.routes);
    this.s = {
      missionIndex: 0, missionId: this.routes[0].id, attemptId: 0, phase: 'boot', edgeIndex: 0, entered: '', loaded: 0, remaining: 0,
      collectedIds: [], elapsedActive: 0, misses: 0, revealedEdges: [], speed: 1, settings: loaded.file.settings,
      token: 1, shot: null, failure: null, lastEntry: null, untimed: false, paused: false, mode: 'campaign',
      progress: loaded.file.progress, joined: null, earned: 0,
      canContinue: !!loaded.file.checkpoint && loaded.file.checkpoint.phase !== 'recap', saveCorrupt: loaded.corrupt,
    };
    this.savedCheckpoint = loaded.file.checkpoint;
  }

  private savedCheckpoint: Checkpoint | null;

  get state(): Readonly<GameState> {
    return this.s;
  }

  get route(): Route {
    return this.routes[this.s.missionIndex];
  }

  get teach(): Teaching {
    return this.teaching[this.s.missionIndex];
  }

  /** Whether the active clock counts in this state (independent of holds). */
  get timed(): boolean {
    return !this.s.untimed && !this.s.settings.relaxedTide;
  }

  /** The next post this leg aims at, derived from state. */
  target(s: Readonly<GameState> = this.s): { edgeIndex: number; to: Route['posts'][number] } {
    const e = this.route.edges[s.edgeIndex];
    return { edgeIndex: s.edgeIndex, to: this.route.posts[e.to] };
  }

  urgent(s: Readonly<GameState> = this.s): Urgent {
    return urgentFor(this.route, s.collectedIds);
  }

  secondsLeft(): number {
    return secondsLeft(this.urgent().deadline, this.clock.elapsed());
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onCue(fn: CueListener): () => void {
    this.cueListeners.add(fn);
    return () => this.cueListeners.delete(fn);
  }

  // ------------------------------------------------------------------ dispatch
  dispatch(ev: GameEvent): boolean {
    if (this.dispatching) {
      this.queue.push(ev);
      return true;
    }
    this.dispatching = true;
    let accepted = false;
    try {
      accepted = this.apply(ev);
      while (this.queue.length) {
        const next = this.queue.shift()!;
        if (next.type === 'TICK') this.applyTick();
        else this.apply(next);
      }
    } finally {
      this.dispatching = false;
    }
    return accepted;
  }

  /** Called every frame by the host loop: refreshes elapsed time, fires warnings and timeouts. */
  tick(): void {
    if (this.dispatching) { this.queue.push({ type: 'TICK' }); return; }
    this.dispatching = true;
    try { this.applyTick(); } finally { this.dispatching = false; }
  }

  private applyTick(): void {
    if (!TIMED_PHASES.includes(this.s.phase) || this.s.paused || !this.timed) return;
    const elapsed = this.clock.elapsed();
    if (this.checkTimeout(elapsed, { type: 'TICK' })) return;
    const urgent = this.urgent();
    const left = urgent.deadline - elapsed;
    if (left <= 20 && this.warned.rising !== urgent.index) {
      this.warned.rising = urgent.index;
      this.emitCue({ type: 'rising', urgent });
    }
    if (left <= 8 && this.warned.pulse !== urgent.index) {
      this.warned.pulse = urgent.index;
      this.emitCue({ type: 'pulse', urgent });
    }
    if (Math.abs(elapsed - this.s.elapsedActive) >= 0.05) this.commit({ ...this.s, elapsedActive: elapsed }, { type: 'TICK' });
  }

  /** Timeout wins at elapsed >= deadline. Returns true when the attempt ended. */
  private checkTimeout(elapsed: number, ev: GameEvent | { type: 'TICK' }): boolean {
    if (!TIMED_PHASES.includes(this.s.phase) || !this.timed) return false;
    const urgent = this.urgent();
    if (!isExpired(urgent.deadline, elapsed)) return false;
    const failure: Failure = {
      kind: urgent.kind === 'base' ? 'tideBase' : 'tideIsland', shot: null, diagnosis: null, level: 0, name: urgent.name, entry: null,
    };
    this.go({ ...this.s, phase: 'tideFail', failure, elapsedActive: urgent.deadline }, ev);
    this.emitCue({ type: 'timeout', failure });
    this.saveCheckpoint('retry');
    return true;
  }

  private apply(ev: GameEvent): boolean {
    const s = this.s;
    if (s.paused && !INPUT_WHILE_PAUSED.has(ev.type)) return false;
    // Read the clock again before applying any player input in a timed phase.
    if (TIMED_PHASES.includes(s.phase) && ['KEY', 'ERASE', 'CLEAR', 'LOAD', 'FIRE'].includes(ev.type)) {
      if (this.checkTimeout(this.clock.elapsed(), ev)) return false;
    }
    if ('token' in ev && ev.token !== s.token) return false; // stale callback
    // Like Fire, the keypad works only once the planning panel has settled (typing during its slide-in costs nothing).
    if (s.phase === 'plan' && ['KEY', 'ERASE', 'CLEAR', 'LOAD'].includes(ev.type) && this.clock.isHeld('settle')) return false;
    switch (ev.type) {
      case 'BOOTED':
        if (s.phase !== 'boot') return false;
        return this.go({ ...s, phase: 'title' }, ev);
      case 'START':
        if (s.phase !== 'title' && s.phase !== 'recap') return false;
        return this.startCampaign(ev, true);
      case 'PLAY_AGAIN':
        if (s.phase !== 'recap') return false;
        return this.startCampaign(ev, true);
      case 'CONTINUE':
        return s.phase === 'title' && this.restore(ev);
      case 'INTRO_DONE':
        if (s.phase !== 'intro') return false;
        return this.go({ ...s, phase: 'brief' }, ev);
      case 'BRIEF_DONE':
        if (s.phase !== 'brief') return false;
        return this.go({ ...s, phase: s.progress.practiceDone ? 'survey' : 'practice' }, ev);
      case 'PRACTICE_DONE': {
        if (s.phase !== 'practice') return false;
        const progress = { ...s.progress, practiceDone: true };
        const ok = this.go({ ...s, phase: 'survey', progress }, ev);
        this.saveCheckpoint('survey');
        return ok;
      }
      case 'READY':
        if (s.phase !== 'survey') return false;
        return this.go({ ...s, phase: 'plan' }, ev);
      case 'KEY': {
        if (s.phase !== 'plan' || !Number.isInteger(ev.digit) || ev.digit < 0 || ev.digit > 9) return false;
        let entered = (s.entered + String(ev.digit)).replace(/^0+/, '');
        if (entered.length > 3) return false;
        if (entered === '' && ev.digit === 0) entered = '0';
        return this.commit({ ...s, entered }, ev);
      }
      case 'ERASE':
        if (s.phase !== 'plan' || s.entered === '') return false;
        return this.commit({ ...s, entered: s.entered.slice(0, -1) }, ev);
      case 'CLEAR':
        if (s.phase !== 'plan' || s.entered === '') return false;
        return this.commit({ ...s, entered: '' }, ev);
      case 'LOAD': {
        if (s.phase !== 'plan') return false;
        const n = Number(s.entered);
        if (!/^\d{1,3}$/.test(s.entered) || !Number.isInteger(n) || n < 1 || n > 999) return false; // empty or zero: no miss
        return this.go({ ...s, phase: 'target', loaded: n, remaining: n, lastEntry: n }, ev);
      }
      case 'FIRE':
        return this.fire(ev);
      case 'LATCH': {
        if (s.phase !== 'flight' || !s.shot || s.shot.outcome !== 'ok') return false;
        const e = this.route.edges[s.shot.edgeIndex];
        const revealedEdges = e.hidden && !s.revealedEdges.includes(e.number) ? [...s.revealedEdges, e.number] : s.revealedEdges;
        return this.go({ ...s, phase: 'slide', remaining: s.shot.after, revealedEdges }, ev);
      }
      case 'FLIGHT_FAILED': {
        if (s.phase !== 'flight' || !s.shot || s.shot.outcome === 'ok') return false;
        return this.go({ ...s, phase: 'shotFail', remaining: s.shot.after }, ev);
      }
      case 'SLIDE_DONE':
        return this.slideDone(ev);
      case 'TIDE_DONE':
        if (s.phase !== 'tideFail') return false;
        return this.go({ ...s, phase: 'retry' }, ev);
      case 'ACK':
        if (s.phase !== 'shotFail') return false;
        return this.go({ ...s, phase: 'retry' }, ev);
      case 'RETRY':
        if (s.phase !== 'retry') return false;
        return this.freshAttempt(ev, 'plan', false);
      case 'RETRY_UNTIMED':
        if (s.phase !== 'retry') return false;
        return this.freshAttempt(ev, 'plan', true);
      case 'NEXT':
        if (s.phase !== 'success' || s.mode !== 'campaign' || s.missionIndex >= this.routes.length - 1) return false;
        return this.enterMission(s.missionIndex + 1, 'transition', 'campaign', ev);
      case 'TRANSITION_DONE':
        if (s.phase !== 'transition') return false;
        return this.go({ ...s, phase: 'survey' }, ev);
      case 'FINISH': {
        if (s.phase !== 'success') return false;
        const last = s.missionIndex === this.routes.length - 1;
        if (s.mode === 'campaign' && !last) return false;
        const ok = this.go({ ...s, phase: s.mode === 'campaign' ? 'finale' : 'recap' }, ev);
        if (s.mode !== 'campaign') this.saveCheckpoint('recap');
        return ok;
      }
      case 'FINALE_DONE': {
        if (s.phase !== 'finale') return false;
        const ok = this.go({ ...s, phase: 'recap' }, ev);
        this.saveCheckpoint('recap');
        return ok;
      }
      case 'REPLAY':
        if (s.phase !== 'recap' || !Number.isInteger(ev.missionIndex) || !this.routes[ev.missionIndex]) return false;
        return this.enterMission(ev.missionIndex, 'transition', 'replay', ev);
      case 'HOME': {
        if (s.phase === 'boot' || s.phase === 'title') return false;
        this.saveClock();
        const canContinue = this.savedCheckpoint !== null && this.savedCheckpoint.phase !== 'recap';
        this.clock.setWanted(false);
        return this.go({ ...s, phase: 'title', paused: false, canContinue }, ev);
      }
      case 'PAUSE':
        if (s.paused || ['boot', 'title'].includes(s.phase)) return false;
        return this.commit({ ...s, paused: true }, ev);
      case 'RESUME':
        if (!s.paused) return false;
        return this.commit({ ...s, paused: false }, ev);
      case 'RESTART_MISSION': {
        if (['boot', 'title', 'recap', 'finale', 'intro', 'brief', 'practice'].includes(s.phase)) return false;
        return this.freshAttempt(ev, 'survey', s.untimed, false);
      }
      case 'SPEED':
        return this.commit({ ...s, speed: s.speed === 1 ? 2 : 1 }, ev);
      case 'SETTINGS': {
        const settings = { ...s.settings, ...ev.patch };
        const ok = this.commit({ ...s, settings }, ev);
        this.persist();
        return ok;
      }
    }
    return false;
  }

  private fire(ev: GameEvent): boolean {
    const s = this.s;
    if (s.phase !== 'target') return false;
    if (this.clock.isHeld('settle')) return false; // Fire is enabled only once the view has settled
    const shot = planShot(this.route, s.edgeIndex, s.remaining);
    const elapsed = this.clock.elapsed();
    if (shot.outcome === 'ok') {
      // Pre-shot snapshot: a reload mid-flight returns here, so a pickup can never happen twice.
      this.saveCheckpoint('target', { ...s, elapsedActive: elapsed });
      return this.go({ ...s, phase: 'flight', shot, elapsedActive: elapsed, joined: null }, ev);
    }
    // A short, empty or slack shot is a maths miss. It is decided now and saved at the retry point, so neither a
    // reload nor a reset can erase or duplicate it.
    const misses = s.misses + 1;
    const diagnosis = diagnose(this.route, this.teach, s.loaded);
    const failure: Failure = { kind: shot.outcome as FailKind, shot, diagnosis, level: ladderLevel(misses), name: null, entry: s.loaded };
    const ok = this.go({ ...s, phase: 'flight', shot, misses, failure, elapsedActive: elapsed, joined: null }, ev);
    this.saveCheckpoint('retry');
    return ok;
  }

  private slideDone(ev: GameEvent): boolean {
    const s = this.s;
    if (s.phase !== 'slide' || !s.shot) return false;
    const route = this.route;
    const e = route.edges[s.shot.edgeIndex];
    const to = route.posts[e.to];
    let collectedIds = s.collectedIds;
    let joined: string | null = null;
    if (to.kind === 'diver' && to.name && !collectedIds.includes(to.name)) {
      collectedIds = [...collectedIds, to.name];
      joined = to.name;
    }
    if (s.shot.final) {
      const won = s.remaining === 0 && collectedIds.length === route.pickups.length;
      if (!won) return false; // cannot happen with a valid plan; never award a partial win
      const { table } = recordBest(s.progress.best, route.id, s.misses);
      const campaignDone = s.mode === 'campaign' && !s.progress.campaignDone.includes(route.id)
        ? [...s.progress.campaignDone, route.id] : s.progress.campaignDone;
      const progress = { ...s.progress, best: table, campaignDone };
      const ok = this.go({ ...s, phase: 'success', collectedIds, edgeIndex: e.index, joined, earned: starsFor(s.misses), progress, shot: null }, ev);
      this.saveCheckpoint('success');
      return ok;
    }
    const ok = this.go({ ...s, phase: 'target', edgeIndex: s.edgeIndex + 1, collectedIds, joined, shot: null }, ev);
    this.saveCheckpoint('target');
    return ok;
  }

  private startCampaign(ev: GameEvent, intro: boolean): boolean {
    const progress = { ...this.s.progress, campaignDone: [] };
    this.s = { ...this.s, progress };
    this.savedCheckpoint = null;
    return this.enterMission(0, intro ? 'intro' : 'transition', 'campaign', ev);
  }

  private enterMission(index: number, phase: Phase, mode: 'campaign' | 'replay', ev: GameEvent): boolean {
    this.clock.reset();
    this.warned = { rising: -1, pulse: -1 };
    const s = this.s;
    const ok = this.go({
      ...s, missionIndex: index, missionId: this.routes[index].id, attemptId: s.attemptId + 1, phase, edgeIndex: 0, entered: '', loaded: 0,
      remaining: 0, collectedIds: [], elapsedActive: 0, misses: 0, revealedEdges: [], shot: null, failure: null, lastEntry: null,
      untimed: false, paused: false, mode, joined: null, earned: 0, canContinue: false,
    }, ev);
    this.saveCheckpoint('survey');
    return ok;
  }

  /** Fresh time and people for this mission; learning history (misses) and prior missions are kept. */
  private freshAttempt(ev: GameEvent, phase: 'plan' | 'survey', untimed: boolean, keepLast = true): boolean {
    this.clock.reset();
    this.warned = { rising: -1, pulse: -1 };
    const s = this.s;
    const ok = this.go({
      ...s, attemptId: s.attemptId + 1, phase, edgeIndex: 0, entered: '', loaded: 0, remaining: 0, collectedIds: [], elapsedActive: 0,
      revealedEdges: [], shot: null, failure: keepLast ? s.failure : null, untimed, paused: false, joined: null,
    }, ev);
    this.saveCheckpoint(phase);
    return ok;
  }

  private restore(ev: GameEvent): boolean {
    const c = this.savedCheckpoint;
    if (!c || c.phase === 'recap') return false;
    const route = this.routes[c.missionIndex];
    this.clock.set(c.elapsedActive);
    this.warned = { rising: -1, pulse: -1 };
    let failure: Failure | null = null;
    if (c.phase === 'retry' && c.failKind) {
      const maths = c.failKind === 'short' || c.failKind === 'empty' || c.failKind === 'slack';
      failure = {
        kind: c.failKind, shot: null, level: maths ? ladderLevel(c.misses) : 0, entry: c.lastEntry,
        diagnosis: maths && c.lastEntry ? diagnose(route, this.teaching[c.missionIndex], c.lastEntry) : null,
        name: c.failKind === 'tideIsland' ? (c.failName ?? urgentFor(route, c.collectedIds).name) : null,
      };
    }
    // A first run left before practice was finished picks practice up again (it then leads to the survey).
    const phase = c.phase === 'survey' && c.mode === 'campaign' && c.missionIndex === 0 && !this.s.progress.practiceDone ? 'practice' : c.phase;
    return this.go({
      ...this.s, missionIndex: c.missionIndex, missionId: route.id, mode: c.mode, attemptId: c.attemptId + 1, phase,
      edgeIndex: c.edgeIndex, entered: c.entered, loaded: c.loaded, remaining: c.remaining, collectedIds: c.collectedIds.slice(),
      elapsedActive: c.elapsedActive, misses: c.misses, revealedEdges: c.revealedEdges.slice(), untimed: c.untimed,
      lastEntry: c.lastEntry, failure, shot: null, joined: null, paused: true, canContinue: false,
      earned: c.phase === 'success' ? starsFor(c.misses) : 0,
    }, ev);
  }

  // ------------------------------------------------------------------ state plumbing
  /** Phase change: new transition token, clock re-evaluated. */
  private go(next: GameState, ev: GameEvent | { type: 'TICK' }): boolean {
    next = { ...next, token: this.s.token + 1 };
    if (TIMED_PHASES.includes(next.phase) && next.phase !== this.s.phase) this.clock.hold('settle', true);
    return this.commit(next, ev);
  }

  /** Same phase, new values (keypad entry, pause, settings). */
  private commit(next: GameState, ev: GameEvent | { type: 'TICK' }): boolean {
    const prev = this.s;
    this.s = next;
    this.clock.hold('paused', next.paused);
    this.clock.setWanted(TIMED_PHASES.includes(next.phase) && this.timed);
    if (!TIMED_PHASES.includes(next.phase)) this.clock.hold('settle', false);
    if (next.phase !== prev.phase || ev.type !== 'TICK') this.s = { ...this.s, elapsedActive: this.clock.elapsed() };
    for (const fn of this.listeners) fn(this.s, prev, ev);
    return true;
  }

  /**
   * Keep the tide where it is when the player leaves (Home, hidden or closed page): the time already spent goes into
   * this mission's checkpoint, so Continue resumes the same clock instead of a fresh one. Deadlines never reset.
   */
  saveClock(): void {
    const c = this.savedCheckpoint;
    if (!c || c.missionIndex !== this.s.missionIndex || !['survey', 'plan', 'target'].includes(c.phase)) return;
    const elapsed = this.clock.elapsed();
    if (!(elapsed > c.elapsedActive)) return;
    this.savedCheckpoint = { ...c, elapsedActive: elapsed };
    this.persist();
  }

  /** The view reports that a timed panel has settled and input is usable; the clock may start. */
  settled(): void {
    this.clock.hold('settle', false);
  }

  /** Block or release the clock for a host reason (hidden tab, resize, context loss, blocking overlay). */
  hold(reason: string, on: boolean): void {
    this.clock.hold(reason, on);
  }

  private emitCue(c: Cue): void {
    for (const fn of this.cueListeners) fn(c);
  }

  private saveCheckpoint(phase: CheckpointPhase, from: GameState = this.s): void {
    const s = from;
    const failKind = phase === 'retry' && s.failure ? s.failure.kind : null;
    const clean = phase === 'survey' || phase === 'plan' || phase === 'retry';
    this.savedCheckpoint = {
      missionIndex: s.missionIndex, mode: s.mode, attemptId: s.attemptId, phase,
      edgeIndex: clean ? 0 : s.edgeIndex, entered: phase === 'plan' ? s.entered : '', loaded: clean ? 0 : s.loaded,
      remaining: clean ? 0 : s.remaining, collectedIds: clean ? [] : s.collectedIds.slice(),
      elapsedActive: phase === 'target' ? s.elapsedActive : 0, misses: s.misses,
      revealedEdges: phase === 'target' ? s.revealedEdges.slice() : [], untimed: s.untimed, lastEntry: s.lastEntry, failKind,
      failName: failKind === 'tideIsland' ? s.failure?.name ?? null : null,
    };
    this.persist();
  }

  private persist(): void {
    const file: SaveFile = { v: SAVE_VERSION, settings: this.s.settings, progress: this.s.progress, checkpoint: this.savedCheckpoint };
    this.store.write(JSON.stringify(file));
    this.emitCue({ type: 'saved' });
  }

  /** Testing and diagnostics only: the current checkpoint (never contains an answer before it is solved). */
  checkpoint(): Checkpoint | null {
    return this.savedCheckpoint;
  }
}

export { DEFAULT_SETTINGS, emptyProgress };
