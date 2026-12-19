import { describe, expect, it } from 'vitest';
import missions from '../../js/data/missions.json';
import { buildRoute, type MissionData, RouteError, toWorld } from '../../js/game/route';
import { planShot, rideProgress, rideSeconds, simulateRun, spanSag, flightSeconds } from '../../js/game/rope';
import { diagnose, ladderLevel, relationText, relationValue, relationWorking, sumText, teachingFor } from '../../js/game/teaching';

const data = missions as unknown as MissionData[];
const routes = data.map(buildRoute);
const [palm, kite, twin] = routes;

describe('ordered edge arrays', () => {
  it('Palm Ridge edges, guide, answer and remainders', () => {
    expect(palm.edges.map((e) => e.length)).toEqual([5, 4, 6, 9, 6, 3, 5, 16]);
    expect(palm.guides.map((g) => g.length)).toEqual([9]);
    expect(palm.perimeter).toBe(54);
    expect(palm.remainders).toEqual([49, 45, 39, 30, 24, 21, 16, 0]);
    expect(palm.edges.filter((e) => e.hidden).map((e) => e.number)).toEqual([7]);
  });
  it('Kite Point edges, guide, answer and remainders', () => {
    expect(kite.edges.map((e) => e.length)).toEqual([14, 3, 5, 5, 7, 14, 16]);
    expect(kite.guides.map((g) => g.length)).toEqual([6]);
    expect(kite.perimeter).toBe(64);
    expect(kite.remainders).toEqual([50, 47, 42, 37, 30, 16, 0]);
  });
  it('Twin Steps edges, answer and remainders', () => {
    expect(twin.edges.map((e) => e.length)).toEqual([17, 8, 5, 7, 8, 6, 4, 21]);
    expect(twin.guides).toEqual([]);
    expect(twin.perimeter).toBe(76);
    expect(twin.remainders).toEqual([59, 51, 46, 39, 31, 25, 21, 0]);
  });
  it('edge N closes to Base and edge 1 starts at Base', () => {
    for (const r of routes) {
      expect(r.edges[0].from).toBe(0);
      expect(r.edges[r.edges.length - 1].to).toBe(0);
      expect(r.edges.map((e) => e.number)).toEqual(r.edges.map((_, i) => i + 1));
    }
  });
  it('pickups are five distinct people in route order with strictly increasing deadlines', () => {
    expect(palm.pickups.map((p) => p.name)).toEqual(['Avi', 'Bea', 'Jay', 'Uma', 'Kai']);
    expect(kite.pickups.map((p) => p.name)).toEqual(['Nia', 'Leo', 'Zia', 'Ash', 'Mia']);
    expect(twin.pickups.map((p) => p.name)).toEqual(['Rio', 'Ira', 'Max', 'Ana', 'Tej']);
    for (const r of routes) {
      expect(r.pickups.map((p) => p.deadline)).toEqual(r.deadlines.slice(0, 5));
      expect(r.baseCutoff).toBe(r.deadlines[5]);
    }
  });
  it('outward normals point away from the interior', () => {
    // Palm Ridge edge 8 is the top (y = 11): its outward normal points north.
    expect(palm.edges[7].normal[1]).toBeCloseTo(1);
    // Twin Steps edge 8 is the bottom (y = 0): outward is south.
    expect(twin.edges[7].normal[1]).toBeCloseTo(-1);
  });
  it('maps one rope unit to 15 m (channels too wide to swim), north to -z, centred on the bounds', () => {
    const w = toWorld(palm, [16, 11]);
    expect(w.x).toBeCloseTo(120);
    expect(w.z).toBeCloseTo(-82.5);
  });
});

describe('validation', () => {
  const base = data[0];
  const bad = (patch: Partial<MissionData>) => () => buildRoute({ ...base, ...patch } as MissionData);
  it('rejects a duplicate Base', () => expect(bad({ points: [...base.points, base.points[0]], occupants: [...base.occupants, 'base'] })).toThrow(RouteError));
  it('rejects non-integer lengths', () => expect(bad({ points: [[16, 11], [16, 6], [12, 6], [12, 0], [3, 0], [3, 6], [0, 6], [1, 11]] })).toThrow(/non-integer/));
  it('rejects self-intersection', () => expect(bad({ points: [[16, 11], [16, 6], [12, 6], [12, 0], [3, 0], [3, 6], [20, 6], [0, 11]] })).toThrow(RouteError));
  it('rejects repeated names', () => expect(bad({ occupants: ['base', 'Avi', 'relay', 'Avi', 'Jay', 'relay', 'Uma', 'Kai'] })).toThrow(/unique/));
  it('rejects the wrong number of pickups', () => expect(bad({ occupants: ['base', 'Avi', 'relay', 'relay', 'Jay', 'relay', 'Uma', 'Kai'] })).toThrow(/five/));
  it('rejects non-increasing deadlines', () => expect(bad({ deadlinesSec: [90, 90, 120, 135, 150, 165] })).toThrow(/increase/));
  it('rejects a guide that is an outside edge or not interior', () => {
    expect(bad({ guides: [[1, 2]] })).toThrow(/outside edge/);
    expect(bad({ guides: [[0, 3]] })).toThrow(RouteError);
  });
  it('rejects one-based hidden edges out of range', () => expect(bad({ hiddenEdges: [0] })).toThrow(/out of range/));
});

describe('rope legs', () => {
  it('has exactly one winning input in 1..999 for each mission and never a negative balance', () => {
    for (const r of routes) {
      const winners: number[] = [];
      for (let n = 1; n <= 999; n++) {
        const run = simulateRun(r, n);
        expect(run.balances.every((b) => b >= 0)).toBe(true);
        if (run.won) winners.push(n);
      }
      expect(winners).toEqual([r.perimeter]);
    }
  });
  it('relays never add passengers', () => {
    for (const r of routes) {
      const run = simulateRun(r, r.perimeter);
      expect(run.pickups).toEqual(r.pickups.map((p) => p.name));
      expect(run.pickups.length).toBe(5);
    }
  });
  it('an empty spool exactly at an intermediate post still completes that post', () => {
    // Palm Ridge: loading 5 reaches Avi with zero left; the next leg is an empty reel.
    const first = planShot(palm, 0, 5);
    expect(first.outcome).toBe('ok');
    expect(first.after).toBe(0);
    const run = simulateRun(palm, 5);
    expect(run.pickups).toEqual(['Avi']);
    expect(run.failedLeg).toBe(1);
    expect(run.outcome).toBe('empty');
  });
  it('the return to Base is mandatory: stopping at the last diver is not a win', () => {
    for (const r of routes) {
      const withoutReturn = r.perimeter - r.edges[r.edges.length - 1].length;
      const run = simulateRun(r, withoutReturn);
      expect(run.won).toBe(false);
      expect(run.pickups.length).toBe(5);
      expect(run.outcome).toBe('empty');
    }
  });
  it('a short shot stops the tip at remaining / required and spends only what is there', () => {
    const shot = planShot(kite, 6, 12); // needs 16
    expect(shot.outcome).toBe('short');
    expect(shot.tipFraction).toBeCloseTo(12 / 16);
    expect(shot.spent).toBe(12);
    expect(shot.gap).toBe(4);
    expect(shot.after).toBe(0);
  });
  it('excess on the final leg is slack, not a win', () => {
    const shot = planShot(twin, 7, 30);
    expect(shot.outcome).toBe('slack');
    expect(shot.excess).toBe(9);
  });
  it('excess on an intermediate leg is fine', () => {
    expect(planShot(twin, 0, 100).outcome).toBe('ok');
  });
  it('sag, ride and flight timings stay in range', () => {
    expect(spanSag(30)).toBeCloseTo(0.24);
    expect(spanSag(210)).toBe(0.9);
    expect(rideSeconds(45)).toBeCloseTo(1.9);
    expect(rideSeconds(315)).toBeCloseTo(5.2);
    expect(flightSeconds(45)).toBeCloseTo(0.45);
    expect(flightSeconds(315)).toBeCloseTo(1.05);
    let last = 0;
    for (let i = 0; i <= 100; i++) {
      const p = rideProgress(i / 100);
      expect(p).toBeGreaterThanOrEqual(last - 1e-12);
      last = p;
    }
    expect(rideProgress(0)).toBe(0);
    expect(rideProgress(1)).toBeCloseTo(1);
  });
});

describe('teaching', () => {
  it('relations evaluate to the hidden lengths and their text never contains the answer', () => {
    for (const r of routes) {
      const t = teachingFor(r.id);
      for (const rel of t.relations) {
        const e = r.edges[rel.edge - 1];
        expect(e.hidden).toBe(true);
        expect(relationValue(r, rel)).toBe(e.length);
        expect(relationText(r, rel)).toMatch(/\?/);
      }
    }
    expect(relationText(twin, teachingFor('twin-steps').relations[0])).toBe('17 − 8 − 4 = ?');
    expect(relationText(twin, teachingFor('twin-steps').relations[1])).toBe('21 − 8 − 6 = ?');
    expect(relationText(kite, teachingFor('kite-point').relations[0])).toBe('16 − 6 − 3 = ?');
    // A hidden edge that simply matches another names that edge, never its length (the answer).
    expect(relationText(kite, teachingFor('kite-point').relations[1], (n) => `Edge ${n}`)).toBe('? = Edge 1');
    expect(relationWorking(kite, teachingFor('kite-point').relations[1], 14, (n) => `Edge ${n}`)).toBe('Edge 1 = 14');
    expect(relationWorking(twin, teachingFor('twin-steps').relations[0], 5)).toBe('17 − 8 − 4 = 5');
    for (const r of routes) for (const rel of teachingFor(r.id).relations) {
      expect(relationText(r, rel)).not.toMatch(new RegExp(`(^|\\D)${r.edges[rel.edge - 1].length}(\\D|$)`));
    }
    expect(sumText(twin)).toBe('17 + 8 + ? + ? + 8 + 6 + 4 + 21');
    expect(sumText(twin, [], false)).toBe('17 + 8 + 5 + 7 + 8 + 6 + 4 + 21');
  });
  it('matches the specific clues per mission', () => {
    const t = (id: string, n: number) => diagnose(routes.find((r) => r.id === id)!, teachingFor(id), n).hintKey;
    expect(t('palm-ridge', 49)).toBe('hintPalm49');
    expect(t('palm-ridge', 38)).toBe('hintPalm38');
    expect(t('palm-ridge', 63)).toBe('hintPalm63');
    expect(t('palm-ridge', 72)).toBe('hintPalm72');
    expect(t('kite-point', 60)).toBe('hintKite60');
    expect(t('kite-point', 70)).toBe('hintKite70');
    expect(t('twin-steps', 64)).toBe('hintTwin64');
    expect(t('twin-steps', 55)).toBe('hintTwin55');
  });
  it('falls back to loop, candidates, short and long checks', () => {
    expect(diagnose(palm, teachingFor('palm-ridge'), 16).kind).toBe('oneEdge');
    const cand = diagnose(palm, teachingFor('palm-ridge'), 50); // 54 - 4
    expect(cand.kind).toBe('oneEdgeShort');
    expect(cand.highlightEdges).toEqual([2]);
    const six = diagnose(palm, teachingFor('palm-ridge'), 48); // 54 - 6: edges 3 and 5
    expect(six.highlightEdges).toEqual([3, 5]);
    expect(diagnose(palm, teachingFor('palm-ridge'), 20).kind).toBe('short');
    expect(diagnose(palm, teachingFor('palm-ridge'), 99).kind).toBe('long');
  });
  it('ladder levels', () => {
    expect([0, 1, 2, 3, 7].map(ladderLevel)).toEqual([0, 1, 2, 3, 3]);
  });
});
