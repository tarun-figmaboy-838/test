// The map view stage: the whole rescue played on the chart (low-power fallback, failed WebGL, and the legs under
// reduced motion). People slide on the actual line as harness markers, with the same choreography as the 3D view.

import type { Failure, GameState } from '../game/controller';
import { planRide, riderDistance, type RidePlan } from '../game/choreo';
import { flightSeconds, type ShotPlan } from '../game/rope';
import { METRES_PER_UNIT, type Route } from '../game/route';
import { Seq } from '../game/sequence';
import { Timeline, type Cue, type Shot } from '../game/beats';
import { BRIEF_CUES, FINALE_CUES, INTRO_CUES, joinKey, transitionCues } from '../game/script';
import { lineSeconds } from './captions';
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

  /** The same lines as the 3D cinematics, on the same clock, over the chart. */
  private spoken(name: string, shots: Shot[], cues: Cue[]): { q: Seq; tl: Timeline } {
    const q = new Seq(name);
    const tl = new Timeline(shots, cues, lineSeconds, 0.3);
    tl.speak(q, (c) => this.env.say({ speaker: c.speaker, key: c.key }));
    return { q, tl };
  }

  introSeq(): Seq {
    const { q, tl } = this.spoken('map-intro', [{ to: 3.2, min: 3 }, { to: 7.9, min: 3 }, { to: 12.8, min: 3 }], INTRO_CUES);
    tl.at(q, 0.2, () => this.env.sfx('radioChirp'));
    tl.at(q, 7.9, () => this.env.sfx('fabricSnap'));
    tl.at(q, 10.7, () => this.env.sfx('sandScuff'));
    return q;
  }

  briefSeq(): Seq {
    return this.spoken('map-brief', [{ to: 2, min: 1 }], BRIEF_CUES).q;
  }

  transitionSeq(index: number, lessonKey: string | null, replay = false): Seq {
    return this.spoken('map-transition', [{ to: 2, min: 2 }], transitionCues(index, lessonKey, replay)).q;
  }

  finaleSeq(): Seq {
    const { q, tl } = this.spoken('map-finale', [{ to: 4, min: 4 }], FINALE_CUES);
    tl.at(q, 0.2, () => this.env.sfx('beacon', { rate: 1 }));
    tl.at(q, 0.7, () => this.env.sfx('beacon', { rate: 1.26 }));
    tl.at(q, 1.2, () => this.env.sfx('beacon', { rate: 1.5 }));
    tl.at(q, 1.6, () => this.env.sfx('resolution'));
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
    const span = r.edges[shot.edgeIndex].length * METRES_PER_UNIT;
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
    const plan: RidePlan = planRide(e.length * METRES_PER_UNIT, riders, joiner);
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
    if (joiner && plan.joinAt !== null) q.at(plan.joinAt, () => this.env.say({ speaker: null, who: joiner, key: joinKey(joiner) }));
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
