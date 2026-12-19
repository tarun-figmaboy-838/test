import { describe, expect, it } from 'vitest';
import { MIN_SPACING_M, MIN_STAGGER_S, planRide, riderDistance, UNLOAD_S } from '../../js/game/choreo';
import { Seq } from '../../js/game/sequence';

describe('rope slider choreography', () => {
  for (const span of [30, 40, 50, 90, 160, 210]) {
    it(`keeps spacing, stagger, order and a clear landing on a ${span} m span with six riders`, () => {
      const plan = planRide(span, ['op', 'a', 'b', 'c', 'd', 'e'], null);
      for (let k = 1; k < plan.riders.length; k++) {
        const lead = plan.riders[k - 1], me = plan.riders[k];
        expect(me.clip - lead.clip).toBeGreaterThanOrEqual(MIN_STAGGER_S);
        expect(me.arrive).toBeGreaterThan(lead.arrive);
        expect(me.arrive).toBeGreaterThanOrEqual(lead.cleared - 1e-9);
        for (let t = me.depart; t <= lead.unclipped; t += 0.01) {
          const gap = riderDistance(plan, lead, t) - riderDistance(plan, me, t);
          expect(gap).toBeGreaterThanOrEqual(MIN_SPACING_M - 1e-6);
        }
      }
      expect(plan.riders[0].unclipped - plan.riders[0].arrive).toBeCloseTo(UNLOAD_S);
    });
  }
  it('a lone first crossing is short and a joiner adds the join beat', () => {
    const solo = planRide(50, ['op'], 'Avi');
    expect(solo.riders.length).toBe(1);
    expect(solo.joinAt).toBe(solo.allLanded);
    expect(solo.total).toBeGreaterThan(solo.allLanded);
  });
});

describe('sequence', () => {
  it('skip leaves the same end state as playing through', () => {
    const run = (skip: boolean) => {
      const log: string[] = [];
      let x = 0;
      const q = new Seq().at(0.5, () => log.push('a')).span(0, 2, (u) => { x = u; }).at(1.5, () => log.push('b')).onEnd(() => log.push('end'));
      if (skip) { q.update(0.2); q.skip(); } else for (let i = 0; i < 100; i++) q.update(0.05);
      return { log, x };
    };
    expect(run(true)).toEqual(run(false));
  });
  it('a cancelled sequence never ends or fires again', () => {
    const log: string[] = [];
    const q = new Seq().at(1, () => log.push('x')).onEnd(() => log.push('end'));
    q.cancel();
    q.update(5);
    q.skip();
    expect(log).toEqual([]);
  });
});

describe('Seq ordering', () => {
  it('runs a setup event before a span that starts at the same moment, even across a large frame', () => {
    const log: string[] = [];
    let ready = false;
    const q = new Seq('order')
      .at(1, () => { ready = true; log.push('setup'); })
      .span(1, 2, () => { if (!ready) throw new Error('span ran before its setup'); log.push('span'); });
    q.update(0.5);
    q.update(1.0); // crosses t = 1 inside one frame
    expect(log.slice(0, 2)).toEqual(['setup', 'span']);
  });

  it('updates an already-running span before an event later in the same frame', () => {
    const log: string[] = [];
    const q = new Seq('order2')
      .span(0, 1, (u) => log.push(`span ${u.toFixed(2)}`))
      .at(1, () => log.push('after'));
    q.update(0.5);
    q.update(0.6);
    expect(log).toEqual(['span 0.50', 'span 1.00', 'after']);
  });
});
