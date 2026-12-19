// The contract between the director and a view of the world. The 3D world and the low-power map view both
// implement it, so every rule (timing, order, tokens) lives in one place: the director and the controller.

import type { Failure, GameState } from '../game/controller';
import type { Route } from '../game/route';
import type { ShotPlan } from '../game/rope';
import type { Seq } from '../game/sequence';
import type { Teaching } from '../game/teaching';
import type { Line } from '../ui/captions';

export interface StageEnv {
  /** Queue a captioned line. */
  say(line: Line): void;
  /** Play a sound cue. */
  sfx(name: string, opts?: { pan?: number; gain?: number; rate?: number }): void;
  /** Continuous sound, keyed: start, update and stop. */
  loop(name: string, on: boolean, opts?: { gain?: number; rate?: number; pan?: number }): void;
}

export interface TideView {
  elapsed: number;
  /** 0..1 per pickup island (index = pickup order). */
  flood: number[];
  /** 0..1 daylight towards evening. */
  day: number;
  collected: readonly string[];
  /** Islands already lost to the tide this attempt (by diver name). */
  lost: readonly string[];
}

export interface Stage {
  readonly kind: '3d' | 'map';
  setMission(route: Route, teaching: Teaching, index: number): void;
  /** Called every frame with real seconds (0 while paused). */
  update(dt: number, st: Readonly<GameState>, tide: TideView): void;
  resize(): void;

  titleView(): void;
  introSeq(): Seq;
  briefSeq(): Seq;
  transitionSeq(index: number, lessonKey: string | null, replay?: boolean): Seq;
  finaleSeq(): Seq;
  /** Frame the chart: orthographic, north up, matching the chart's screen rectangle. */
  surveyView(rect: DOMRect | null, instant: boolean): Seq;
  /** Ease to the aim for the next leg; the sequence ends when Fire may be enabled. */
  aimSeq(st: Readonly<GameState>): Seq;
  /** Rope flight; calls latch() at the catch or failed() at the end of a failed shot. */
  flightSeq(st: Readonly<GameState>, shot: ShotPlan, latch: () => void, failed: () => void): Seq;
  /** One leg on the slider; joiner clips in at the end. */
  slideSeq(st: Readonly<GameState>, shot: ShotPlan, riders: string[], joiner: string | null): Seq;
  shotFailSeq(st: Readonly<GameState>, shot: ShotPlan): Seq;
  tideFailSeq(st: Readonly<GameState>, failure: Failure): Seq;
  successSeq(st: Readonly<GameState>): Seq;
  /** Reset people, anchors, ropes and tide to the mission's ready state. */
  resetAttempt(st: Readonly<GameState>): void;
  /** Restore pinned ropes and riders for a state restored mid-mission (Continue). */
  restoreProgress(st: Readonly<GameState>): void;
  dispose(): void;
}
