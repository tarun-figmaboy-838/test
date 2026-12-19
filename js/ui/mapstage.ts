// The map view stage: the whole rescue played on the chart (low-power fallback, failed WebGL, and the legs under
// reduced motion). People slide on the actual line as harness markers, with the same choreography as the 3D view.

import type { Failure, GameState } from '../game/controller';
import { planRide, riderDistance, type RidePlan } from '../game/choreo';
import { flightSeconds, type ShotPlan } from '../game/rope';
import type { Route } from '../game/route';
import { Seq } from '../game/sequence';
import type { Teaching } from '../game/teaching';
import type { Stage, StageEnv, TideView } from '../world/stage';
import type { Desk } from './desk';
import type { RiderMark } from './chart';
import { lerp2 } from '../game/geometry';

export class MapStage implements Stage {
  readonly kind = 'map' as const;
  private route: Route | null = null;
  private marks: RiderMark[] = [];
  /** Where each person currently stands (vertex index); riders on a line are animated by the slide sequence. */
  private at = new Map<string, number>();

  constructor(private desk: Desk, private env: StageEnv) {}

  setMission(route: Route, _t: Teaching, _i: number): void {
    this.route = route;
    this.marks = [];
  }

  update(_dt: number, _st: Readonly<GameState>, _tide: TideView): void {
    // Animation is driven by sequences; nothing continuous here.
  }

  resize(): void {
    this.desk.chart.layout();
  }

  riders(): RiderMark[] {
    return this.marks;
  }

  titleView(): void {
    this.marks = [];
  }

  private seqWithLines(lines: [number, string, string][], dur: number): Seq {
    const q = new Seq('map-cine');
    for (const [t, speaker, key] of lines) q.at(t, () => this.env.say({ speaker, key }));
    q.at(dur, () => undefined);
    return q;
  }

  introSeq(): Seq {
    const q = this.seqWithLines([[0.3, 'spkPilot', 'voJump'], [3.4, 'spkLead', 'voTide']], 6.5);
    q.at(0.2, () => this.env.sfx('radioChirp')).at(2.6, () => this.env.sfx('fabricSnap')).at(3.3, () => this.env.sfx('sandScuff'));
    return q;
  }

  briefSeq(): Seq {
    return new Seq('map-brief').at(0.6, () => undefined);
  }

  transitionSeq(_index: number): Seq {
    return new Seq('map-transition').at(2, () => undefined);
  }

  finaleSeq(): Seq {
    const q = new Seq('map-finale');
    q.at(0.2, () => this.env.sfx('beacon', { rate: 1 })).at(0.7, () => this.env.sfx('beacon', { rate: 1.26 })).at(1.2, () => this.env.sfx('beacon', { rate: 1.5 }));
    q.at(1.6, () => this.env.sfx('resolution')).at(4, () => undefined);
    return q;
  }

  surveyView(_rect: DOMRect | null, _instant: boolean): Seq {
    return new Seq('map-survey');
  }

  aimSeq(st: Readonly<GameState>): Seq {
    this.placeAll(st);
    return new Seq('map-aim').at(0.2, () => undefined);
  }

  /** Everyone at their posts for the current state: crew at the current post, waiting divers at theirs. */
  private placeAll(st: Readonly<GameState>): void {
    const r = this.route;
    if (!r) return;
    const here = st.phase === 'success' ? 0 : r.edges[Math.min(st.edgeIndex, r.edges.length - 1)].from;
    this.at.set('op', here);
    for (const id of st.collectedIds) this.at.set(id, here);
    this.marks = [{ id: 'op', pos: r.posts[here].point, op: true }];
  }

  flightSeq(st: Readonly<GameState>, shot: ShotPlan, latch: () => void, failed: () => void): Seq {
    const r = this.route as Route;
    const chart = this.desk.chart;
    const span = r.edges[shot.edgeIndex].length * 10;
    const dur = shot.outcome === 'empty' ? 0.35 : flightSeconds(span) * Math.max(0.3, shot.tipFraction);
    const q = new Seq('map-flight');
    this.placeAll(st);
    if (shot.outcome === 'empty') {
      q.at(0.05, () => this.env.sfx('emptyTicks'));
    } else {
      q.at(0, () => this.env.sfx('airRelease'));
      q.span(0, dur, (u) => chart.setLive(shot.edgeIndex, u * shot.tipFraction, 'live'));
    }
    if (shot.outcome === 'ok') {
      q.at(dur, () => { this.env.sfx('latchClick'); chart.setLive(null); latch(); });
    } else {
      q.at(dur, () => {
        if (shot.outcome === 'short') this.env.sfx('shortStop');
        if (shot.outcome === 'slack') this.env.sfx('slackSplash');
        chart.setLive(shot.edgeIndex, shot.tipFraction, shot.outcome === 'slack' ? 'slack' : 'live');
      });
      q.at(dur + 0.7, () => { chart.setLive(null); failed(); });
    }
    return q;
  }

  slideSeq(st: Readonly<GameState>, shot: ShotPlan, riders: string[], joiner: string | null): Seq {
    const r = this.route as Route;
    const e = r.edges[shot.edgeIndex];
    const plan: RidePlan = planRide(e.length * 10, riders, joiner);
    const q = new Seq('map-slide');
    const chart = this.desk.chart;
    chart.setProgress({ revealed: st.revealedEdges, done: shot.edgeIndex + 1, safe: st.collectedIds, flooded: [], next: e.to });
    const update = (t: number) => {
      this.marks = plan.riders.map((slot, k) => {
        const d = riderDistance(plan, slot, t) / plan.span;
        return { id: slot.id, pos: lerp2(e.a, e.b, d), op: k === 0 };
      });
      if (joiner && plan.joinAt !== null && t >= plan.joinAt) this.marks.push({ id: joiner, pos: e.b, op: false });
    };
    q.span(0, plan.total, (_u, _dt) => update(q.t));
    plan.riders.forEach((slot) => {
      q.at(slot.clip, () => this.env.sfx('harnessClick'));
      q.at(slot.arrive, () => this.env.sfx('boot'));
    });
    q.at(plan.total, () => { update(plan.total); for (const id of riders) this.at.set(id, e.to); });
    return q;
  }

  shotFailSeq(_st: Readonly<GameState>, shot: ShotPlan): Seq {
    this.desk.chart.showFail(shot);
    return new Seq('map-fail').at(0.7, () => undefined);
  }

  tideFailSeq(_st: Readonly<GameState>, _failure: Failure): Seq {
    return new Seq('map-tide').at(1.6, () => undefined);
  }

  successSeq(_st: Readonly<GameState>): Seq {
    const q = new Seq('map-success');
    q.at(0, () => this.desk.chart.setGold(true)).at(1.2, () => undefined);
    return q;
  }

  resetAttempt(_st: Readonly<GameState>): void {
    this.marks = [];
    this.at.clear();
    this.desk.chart.setLive(null);
  }

  restoreProgress(st: Readonly<GameState>): void {
    this.placeAll(st);
  }

  dispose(): void {
    this.marks = [];
  }
}
