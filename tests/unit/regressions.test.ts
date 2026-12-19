// Regressions found in the game-logic review: each test failed before its fix.
import { describe, expect, it } from 'vitest';
import missions from '../../js/data/missions.json';
import { GameController } from '../../js/game/controller';
import { buildRoute, type MissionData } from '../../js/game/route';
import { memoryStore } from '../../js/game/save';
import { teachingFor } from '../../js/game/teaching';
import { transitionCues } from '../../js/game/script';

const routes = (missions as unknown as MissionData[]).map(buildRoute);
const teaching = routes.map((r) => teachingFor(r.id));

class FakeTime {
  t = 0;
  now = () => this.t;
  advance(sec: number) { this.t += sec * 1000; }
}

function make(store = memoryStore(), time = new FakeTime()) {
  return { c: new GameController({ routes, teaching, store, now: time.now }), store, time };
}

/** Title → planning panel of Palm Ridge, practice done, panel settled. */
function toPlan(c: GameController) {
  c.dispatch({ type: 'BOOTED' });
  c.dispatch({ type: 'START' });
  c.dispatch({ type: 'INTRO_DONE', token: c.state.token });
  c.dispatch({ type: 'BRIEF_DONE', token: c.state.token });
  c.dispatch({ type: 'PRACTICE_DONE' });
  c.dispatch({ type: 'READY' });
  c.settled();
}

function load(c: GameController, n: number) {
  for (const d of String(n)) c.dispatch({ type: 'KEY', digit: Number(d) });
  c.dispatch({ type: 'LOAD' });
  c.settled();
}

/** Fire one leg and let it finish. */
function leg(c: GameController) {
  c.settled();
  c.dispatch({ type: 'FIRE' });
  if (c.state.phase !== 'flight') return;
  if (c.state.shot?.outcome === 'ok') {
    c.dispatch({ type: 'LATCH', token: c.state.token });
    c.dispatch({ type: 'SLIDE_DONE', token: c.state.token });
  } else c.dispatch({ type: 'FLIGHT_FAILED', token: c.state.token });
  c.settled();
}

describe('logic review regressions', () => {
  it('Home then Continue keeps the tide where it was (no clock reset exploit)', () => {
    const { c, time } = make();
    toPlan(c);
    time.advance(85);
    c.tick();
    expect(c.state.elapsedActive).toBeCloseTo(85, 3);
    c.dispatch({ type: 'HOME' });
    c.dispatch({ type: 'CONTINUE' });
    expect(c.state.elapsedActive).toBeCloseTo(85, 3);
  });

  it('a reload keeps the time spent after the last landing', () => {
    const store = memoryStore();
    const time = new FakeTime();
    const { c } = make(store, time);
    toPlan(c);
    load(c, 54);
    leg(c); // Avi joins
    expect(c.state.collectedIds).toEqual(['Avi']);
    const landed = c.state.elapsedActive;
    time.advance(40);
    c.tick();
    c.saveClock(); // what the page does on pagehide
    const c2 = new GameController({ routes, teaching, store, now: time.now });
    c2.dispatch({ type: 'BOOTED' });
    c2.dispatch({ type: 'CONTINUE' });
    expect(c2.state.collectedIds).toEqual(['Avi']);
    expect(c2.state.elapsedActive).toBeCloseTo(landed + 40, 3);
  });

  it('after a reload the tide retry still names the diver the tide reached', () => {
    const store = memoryStore();
    const time = new FakeTime();
    const { c } = make(store, time);
    toPlan(c);
    load(c, 54);
    leg(c); // Avi joins; Bea is next
    time.advance(200);
    c.tick();
    expect(c.state.phase).toBe('tideFail');
    const live = c.state.failure?.name;
    expect(live).not.toBe('Avi');
    const c2 = new GameController({ routes, teaching, store, now: time.now });
    c2.dispatch({ type: 'BOOTED' });
    c2.dispatch({ type: 'CONTINUE' });
    expect(c2.state.failure?.name).toBe(live);
  });

  it('Try again after untimed practice gives fresh timed play', () => {
    const { c, time } = make();
    toPlan(c);
    time.advance(200);
    c.tick();
    c.dispatch({ type: 'TIDE_DONE', token: c.state.token });
    expect(c.state.phase).toBe('retry');
    c.dispatch({ type: 'RETRY_UNTIMED' });
    expect(c.state.untimed).toBe(true);
    c.settled();
    load(c, 4);
    leg(c); // too short
    expect(c.state.phase).toBe('shotFail');
    c.dispatch({ type: 'ACK' });
    c.dispatch({ type: 'RETRY' });
    expect(c.state.untimed).toBe(false);
  });

  it('Continue before practice was finished returns to practice', () => {
    const { c } = make();
    c.dispatch({ type: 'BOOTED' });
    c.dispatch({ type: 'START' });
    c.dispatch({ type: 'INTRO_DONE', token: c.state.token });
    c.dispatch({ type: 'HOME' });
    c.dispatch({ type: 'CONTINUE' });
    expect(c.state.phase).toBe('practice');
    c.dispatch({ type: 'RESUME' });
    c.dispatch({ type: 'PRACTICE_DONE' });
    expect(c.state.phase).toBe('survey');
  });

  it('the keypad waits for the planning panel to settle', () => {
    const { c } = make();
    c.dispatch({ type: 'BOOTED' });
    c.dispatch({ type: 'START' });
    c.dispatch({ type: 'INTRO_DONE', token: c.state.token });
    c.dispatch({ type: 'BRIEF_DONE', token: c.state.token });
    c.dispatch({ type: 'PRACTICE_DONE' });
    c.dispatch({ type: 'READY' });
    c.dispatch({ type: 'KEY', digit: 5 });
    expect(c.state.entered).toBe('');
    c.settled();
    c.dispatch({ type: 'KEY', digit: 5 });
    expect(c.state.entered).toBe('5');
  });

  it('a replay does not announce "next drop"', () => {
    expect(transitionCues(1, 's17KiteLine', true).map((x) => x.key)).toEqual(['s17KiteLine']);
    expect(transitionCues(0, null, true)).toEqual([]);
    expect(transitionCues(1, 's17KiteLine').map((x) => x.key)).toEqual(['voNextKite', 's17KiteLine']);
  });
});
