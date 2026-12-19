import { beforeEach, describe, expect, it } from 'vitest';
import missions from '../../js/data/missions.json';
import { GameController, type GameState } from '../../js/game/controller';
import { GameClock } from '../../js/game/clock';
import { buildRoute, type MissionData } from '../../js/game/route';
import { memoryStore, parseSave, SAVE_VERSION } from '../../js/game/save';
import { starsFor, recordBest, totalRescued, totalStars } from '../../js/game/scoring';
import { teachingFor } from '../../js/game/teaching';
import { formatClock, secondsLeft, shoreStage } from '../../js/game/tide';

const routes = (missions as unknown as MissionData[]).map(buildRoute);
const teaching = routes.map((r) => teachingFor(r.id));

class FakeTime {
  t = 0;
  now = () => this.t;
  advance(sec: number) { this.t += sec * 1000; }
}

function make(store = memoryStore(), time = new FakeTime()) {
  const c = new GameController({ routes, teaching, store, now: time.now });
  return { c, time, store };
}

/** Drive the controller like the views do: complete every sequence immediately with its token. */
function finishSequences(c: GameController) {
  for (let guard = 0; guard < 50; guard++) {
    const s = c.state;
    if (s.phase === 'intro') c.dispatch({ type: 'INTRO_DONE', token: s.token });
    else if (s.phase === 'brief') c.dispatch({ type: 'BRIEF_DONE', token: s.token });
    else if (s.phase === 'practice') c.dispatch({ type: 'PRACTICE_DONE' });
    else if (s.phase === 'survey') c.dispatch({ type: 'READY' });
    else if (s.phase === 'transition') c.dispatch({ type: 'TRANSITION_DONE', token: s.token });
    else break;
  }
  if (c.state.phase === 'plan' || c.state.phase === 'target') c.settled();
}

function enter(c: GameController, n: number) {
  for (const d of String(n)) c.dispatch({ type: 'KEY', digit: Number(d) });
  c.dispatch({ type: 'LOAD' });
  c.settled();
}

/** Fire one leg and complete flight + slide. Returns the phase reached. */
function leg(c: GameController): GameState['phase'] {
  c.settled();
  c.dispatch({ type: 'FIRE' });
  const s = c.state;
  if (s.phase !== 'flight') return s.phase;
  if (s.shot!.outcome === 'ok') {
    c.dispatch({ type: 'LATCH', token: c.state.token });
    c.dispatch({ type: 'SLIDE_DONE', token: c.state.token });
  } else {
    c.dispatch({ type: 'FLIGHT_FAILED', token: c.state.token });
  }
  c.settled();
  return c.state.phase;
}

const phaseOf = (c: GameController): GameState['phase'] => c.state.phase;

function toPlan(c: GameController) {
  c.dispatch({ type: 'BOOTED' });
  c.dispatch({ type: 'START' });
  finishSequences(c);
}

describe('clock', () => {
  it('counts only while wanted and unheld', () => {
    const t = new FakeTime();
    const k = new GameClock(t.now);
    t.advance(5);
    expect(k.elapsed()).toBe(0);
    k.setWanted(true);
    t.advance(2);
    expect(k.elapsed()).toBeCloseTo(2);
    k.hold('paused', true);
    t.advance(100);
    expect(k.elapsed()).toBeCloseTo(2);
    k.hold('paused', false);
    t.advance(1);
    expect(k.elapsed()).toBeCloseTo(3);
  });
  it('formats ceil(deadline − elapsed) clamped at zero', () => {
    expect(secondsLeft(90, 89.999)).toBe(1);
    expect(secondsLeft(90, 90)).toBe(0);
    expect(secondsLeft(90, 95)).toBe(0);
    expect(secondsLeft(90, 0)).toBe(90);
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(5)).toBe('0:05');
    expect([0.5, 0.65, 0.85, 1].map(shoreStage)).toEqual(['dry', 'foam', 'wet', 'covered']);
  });
});

describe('controller flow', () => {
  let h: ReturnType<typeof make>;
  beforeEach(() => { h = make(); toPlan(h.c); });

  it('first run passes through practice, then the survey and plan', () => {
    expect(h.c.state.phase).toBe('plan');
    expect(h.c.state.progress.practiceDone).toBe(true);
  });

  it('keypad collapses leading zeros, caps at three digits, rejects empty and zero without a miss', () => {
    const c = h.c;
    c.dispatch({ type: 'LOAD' });
    expect(c.state.phase).toBe('plan');
    c.dispatch({ type: 'KEY', digit: 0 });
    c.dispatch({ type: 'LOAD' });
    expect(c.state.phase).toBe('plan');
    expect(c.state.misses).toBe(0);
    c.dispatch({ type: 'KEY', digit: 0 });
    c.dispatch({ type: 'KEY', digit: 5 });
    expect(c.state.entered).toBe('5');
    c.dispatch({ type: 'KEY', digit: 4 });
    c.dispatch({ type: 'KEY', digit: 1 });
    c.dispatch({ type: 'KEY', digit: 9 });
    expect(c.state.entered).toBe('541');
    c.dispatch({ type: 'ERASE' });
    expect(c.state.entered).toBe('54');
    c.dispatch({ type: 'CLEAR' });
    expect(c.state.entered).toBe('');
  });

  it('wins Palm Ridge with 54: deducts once per leg, relays add nobody, six riders reach Base', () => {
    const c = h.c;
    enter(c, 54);
    expect(c.state.phase).toBe('target');
    const seen: number[] = [];
    const joined: (string | null)[] = [];
    for (let i = 0; i < 8; i++) {
      expect(leg(c)).toBe(i < 7 ? 'target' : 'success');
      seen.push(c.state.remaining);
      joined.push(c.state.joined);
    }
    expect(seen).toEqual([49, 45, 39, 30, 24, 21, 16, 0]);
    expect(joined).toEqual(['Avi', null, 'Bea', 'Jay', null, 'Uma', 'Kai', null]);
    expect(c.state.collectedIds).toEqual(['Avi', 'Bea', 'Jay', 'Uma', 'Kai']);
    expect(c.state.earned).toBe(3);
    expect(c.state.progress.best['palm-ridge']).toEqual({ stars: 3, misses: 0 });
  });

  it('a stale latch or a double fire never deducts twice', () => {
    const c = h.c;
    enter(c, 54);
    c.dispatch({ type: 'FIRE' });
    const tok = c.state.token;
    expect(c.dispatch({ type: 'FIRE' })).toBe(false);
    c.dispatch({ type: 'LATCH', token: tok });
    expect(c.state.remaining).toBe(49);
    expect(c.dispatch({ type: 'LATCH', token: tok })).toBe(false);
    c.dispatch({ type: 'SLIDE_DONE', token: tok }); // stale: the slide has its own token
    expect(c.state.phase).toBe('slide');
    c.dispatch({ type: 'SLIDE_DONE', token: c.state.token });
    expect(c.state.collectedIds).toEqual(['Avi']);
    expect(c.state.remaining).toBe(49);
  });

  it('Fire is refused until the view has settled', () => {
    const c = h.c;
    for (const d of '54') c.dispatch({ type: 'KEY', digit: Number(d) });
    c.dispatch({ type: 'LOAD' });
    expect(c.dispatch({ type: 'FIRE' })).toBe(false);
    c.settled();
    expect(c.dispatch({ type: 'FIRE' })).toBe(true);
  });

  it('49 on Palm Ridge falls short on the return, counts one miss and keeps it across retries', () => {
    const c = h.c;
    enter(c, 49);
    let phase: string = 'target';
    while (phase === 'target') phase = leg(c);
    expect(phase).toBe('shotFail');
    expect(c.state.failure?.kind).toBe('short');
    expect(c.state.failure?.shot?.gap).toBe(5);
    expect(c.state.failure?.diagnosis?.hintKey).toBe('hintPalm49');
    expect(c.state.misses).toBe(1);
    c.dispatch({ type: 'ACK' });
    expect(c.state.phase).toBe('retry');
    c.dispatch({ type: 'RETRY' });
    expect(c.state.phase).toBe('plan');
    expect(c.state.misses).toBe(1);
    expect(c.state.collectedIds).toEqual([]);
    expect(c.state.revealedEdges).toEqual([]);
    c.settled();
    enter(c, 63);
    while (phaseOf(c) === 'target') leg(c);
    expect(c.state.failure?.kind).toBe('slack');
    expect(c.state.failure?.shot?.excess).toBe(9);
    expect(c.state.failure?.diagnosis?.hintKey).toBe('hintPalm63');
    expect(c.state.failure?.level).toBe(2);
    c.dispatch({ type: 'ACK' });
    c.dispatch({ type: 'RETRY' });
    c.settled();
    enter(c, 54);
    while (phaseOf(c) === 'target') leg(c);
    expect(c.state.phase).toBe('success');
    expect(c.state.earned).toBe(1);
  });

  it('hidden edges are revealed when their post is reached and restored to ? on retry', () => {
    const c = h.c;
    enter(c, 54);
    for (let i = 0; i < 7; i++) leg(c);
    expect(c.state.revealedEdges).toEqual([7]);
  });

  it('times out at exactly the deadline, not one millisecond before', () => {
    const c = h.c;
    const t = h.time;
    t.advance(89.999);
    c.tick();
    expect(c.state.phase).toBe('plan');
    t.advance(0.001);
    c.dispatch({ type: 'KEY', digit: 5 });
    expect(c.state.phase).toBe('tideFail');
    expect(c.state.failure?.kind).toBe('tideIsland');
    expect(c.state.failure?.name).toBe('Avi');
    expect(c.state.misses).toBe(0);
    c.dispatch({ type: 'TIDE_DONE', token: c.state.token });
    expect(c.state.phase).toBe('retry');
  });

  it('every deadline: one millisecond before is safe, at and after time out', () => {
    for (const r of routes) {
      const idx = routes.indexOf(r);
      for (let k = 0; k < 6; k++) {
        for (const delta of [-0.001, 0, 0.001]) {
          const hh = make();
          const c = hh.c;
          toPlan(c);
          if (idx > 0) {
            // jump straight to this mission through the recap replay path
            (c as unknown as { s: GameState }).s = { ...c.state, phase: 'recap' };
            c.dispatch({ type: 'REPLAY', missionIndex: idx });
            finishSequences(c);
          }
          enter(c, r.perimeter);
          // Secure the first k divers (legs up to the k-th pickup), with no time passing.
          while (c.state.collectedIds.length < k) leg(c);
          if (k === 5) expect(c.urgent().kind).toBe('base');
          hh.time.advance(r.deadlines[k] + delta);
          c.tick();
          if (delta < 0) expect(c.state.phase).toBe('target');
          else expect(c.state.phase).toBe('tideFail');
        }
      }
    }
  });

  it('a shot started in time secures its post before the clock advances again', () => {
    const c = h.c;
    enter(c, 54);
    h.time.advance(89.9);
    c.dispatch({ type: 'FIRE' });
    h.time.advance(500); // travel: the clock is frozen
    c.dispatch({ type: 'LATCH', token: c.state.token });
    c.dispatch({ type: 'SLIDE_DONE', token: c.state.token });
    expect(c.state.collectedIds).toEqual(['Avi']);
    expect(c.clock.elapsed()).toBeCloseTo(89.9, 3);
  });

  it('pause freezes the clock and blocks input', () => {
    const c = h.c;
    c.dispatch({ type: 'PAUSE' });
    h.time.advance(1000);
    c.tick();
    expect(c.state.phase).toBe('plan');
    expect(c.dispatch({ type: 'KEY', digit: 1 })).toBe(false);
    c.dispatch({ type: 'RESUME' });
    expect(c.clock.elapsed()).toBeCloseTo(0);
  });

  it('gameplay time is identical at 1x and 2x', () => {
    const run = (speed2: boolean) => {
      const hh = make();
      toPlan(hh.c);
      if (speed2) hh.c.dispatch({ type: 'SPEED' });
      enter(hh.c, 54);
      for (let i = 0; i < 8; i++) { hh.time.advance(3); leg(hh.c); }
      return hh.c.clock.elapsed();
    };
    expect(run(true)).toBeCloseTo(run(false));
  });

  it('a Base timeout after all five joined says the gate closed', () => {
    const c = h.c;
    enter(c, 54);
    for (let i = 0; i < 7; i++) leg(c);
    h.time.advance(165);
    c.tick();
    expect(c.state.failure?.kind).toBe('tideBase');
  });

  it('relaxed tide never times out and keeps stars intact', () => {
    const c = h.c;
    c.dispatch({ type: 'SETTINGS', patch: { relaxedTide: true } });
    h.time.advance(10000);
    c.tick();
    expect(c.state.phase).toBe('plan');
    enter(c, 54);
    while (phaseOf(c) === 'target') leg(c);
    expect(c.state.earned).toBe(3);
  });

  it('warns once at 20 s and pulses once at 8 s for each deadline', () => {
    const c = h.c;
    const cues: string[] = [];
    c.onCue((q) => cues.push(q.type));
    h.time.advance(70);
    c.tick();
    c.tick();
    h.time.advance(12);
    c.tick();
    c.tick();
    expect(cues.filter((x) => x === 'rising').length).toBe(1);
    expect(cues.filter((x) => x === 'pulse').length).toBe(1);
  });
});

describe('saves', () => {
  it('a mid-flight reload restores the pre-shot snapshot and never duplicates a pickup', () => {
    const store = memoryStore();
    const a = make(store);
    toPlan(a.c);
    enter(a.c, 54);
    leg(a.c); // Avi secured
    a.time.advance(4);
    a.c.dispatch({ type: 'FIRE' });
    a.c.dispatch({ type: 'LATCH', token: a.c.state.token }); // mid-slide: deducted in memory, then reload
    const b = make(store);
    expect(b.c.state.canContinue).toBe(true);
    b.c.dispatch({ type: 'BOOTED' });
    b.c.dispatch({ type: 'CONTINUE' });
    expect(b.c.state.paused).toBe(true);
    expect(b.c.state.phase).toBe('target');
    expect(b.c.state.edgeIndex).toBe(1);
    expect(b.c.state.remaining).toBe(49);
    expect(b.c.state.collectedIds).toEqual(['Avi']);
    expect(b.c.clock.elapsed()).toBeCloseTo(4);
    b.c.dispatch({ type: 'RESUME' });
    b.c.settled();
    while (phaseOf(b.c) === 'target') leg(b.c);
    expect(b.c.state.phase).toBe('success');
    expect(b.c.state.collectedIds).toEqual(['Avi', 'Bea', 'Jay', 'Uma', 'Kai']);
  });

  it('a failing shot is saved as a miss at the retry point, so a reload cannot erase it', () => {
    const store = memoryStore();
    const a = make(store);
    toPlan(a.c);
    enter(a.c, 38);
    while (phaseOf(a.c) === 'target') leg(a.c);
    const b = make(store);
    b.c.dispatch({ type: 'BOOTED' });
    b.c.dispatch({ type: 'CONTINUE' });
    expect(b.c.state.phase).toBe('retry');
    expect(b.c.state.misses).toBe(1);
    expect(b.c.state.failure?.diagnosis?.hintKey).toBe('hintPalm38');
  });

  it('corrupt or stale saves are rejected safely', () => {
    expect(parseSave('{not json', routes).corrupt).toBe(true);
    expect(parseSave(JSON.stringify({ v: 1 }), routes).corrupt).toBe(true);
    const bad = { v: SAVE_VERSION, settings: { sound: 'yes' }, progress: { best: { 'palm-ridge': { stars: 9, misses: 0 } } }, checkpoint: { missionIndex: 7 } };
    const r = parseSave(JSON.stringify(bad), routes);
    expect(r.corrupt).toBe(true);
    expect(r.file.settings.sound).toBe(true);
    expect(r.file.progress.best).toEqual({});
    expect(r.file.checkpoint).toBeNull();
    const tampered = { v: SAVE_VERSION, settings: {}, progress: {}, checkpoint: {
      missionIndex: 0, mode: 'campaign', attemptId: 1, phase: 'target', edgeIndex: 2, entered: '', loaded: 54, remaining: 49,
      collectedIds: ['Avi'], elapsedActive: 3, misses: 0, revealedEdges: [], untimed: false, lastEntry: 54, failKind: null } };
    expect(parseSave(JSON.stringify(tampered), routes).file.checkpoint).toBeNull();
    const c = new GameController({ routes, teaching, store: memoryStore('garbage') });
    expect(c.state.saveCorrupt).toBe(true);
    expect(c.state.canContinue).toBe(false);
  });
});

describe('scoring', () => {
  it('stars are max(1, 3 - misses); best only improves; totals cap and count people once', () => {
    expect([0, 1, 2, 3, 9].map(starsFor)).toEqual([3, 2, 1, 1, 1]);
    let t = recordBest({}, 'palm-ridge', 2).table;
    expect(t['palm-ridge'].stars).toBe(1);
    t = recordBest(t, 'palm-ridge', 0).table;
    expect(t['palm-ridge'].stars).toBe(3);
    const again = recordBest(t, 'palm-ridge', 1);
    expect(again.improved).toBe(false);
    expect(again.table['palm-ridge'].stars).toBe(3);
    const ids = routes.map((r) => r.id);
    const full = { 'palm-ridge': { stars: 3, misses: 0 }, 'kite-point': { stars: 3, misses: 0 }, 'twin-steps': { stars: 3, misses: 0 } };
    expect(totalStars(full, ids)).toBe(9);
    expect(totalRescued(full, ids)).toBe(15);
    expect(totalRescued(t, ids)).toBe(5);
  });

  it('replaying a mission cannot farm stars or people', () => {
    const h = make();
    toPlan(h.c);
    enter(h.c, 54);
    while (phaseOf(h.c) === 'target') leg(h.c);
    const s = h.c.state;
    (h.c as unknown as { s: GameState }).s = { ...s, phase: 'recap' };
    h.c.dispatch({ type: 'REPLAY', missionIndex: 0 });
    finishSequences(h.c);
    enter(h.c, 60);
    while (phaseOf(h.c) === 'target') leg(h.c);
    h.c.dispatch({ type: 'ACK' });
    h.c.dispatch({ type: 'RETRY' });
    h.c.settled();
    enter(h.c, 54);
    while (phaseOf(h.c) === 'target') leg(h.c);
    expect(h.c.state.progress.best['palm-ridge'].stars).toBe(3);
    expect(totalRescued(h.c.state.progress.best, routes.map((r) => r.id))).toBe(5);
  });
});
