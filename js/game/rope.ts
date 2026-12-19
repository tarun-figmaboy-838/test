// One pre-cut line, paid out one span at a time. A leg either latches (deducted once, at latch) or fails:
//   short  - the line runs out before the next post; the tip stops at remaining / required along the span
//   empty  - nothing left on the reel (an empty reel, no projectile)
//   slack  - the final span to Base has line left over; the fixed-length latch cannot lock
// A shot that spends the last unit exactly at an intermediate post still completes that post.

import type { Route } from './route';

export type ShotOutcome = 'ok' | 'short' | 'empty' | 'slack';

export interface ShotPlan {
  edgeIndex: number;
  required: number;
  before: number;
  spent: number;
  after: number;
  outcome: ShotOutcome;
  /** How far along the span the tip travels (1 = reaches the post). */
  tipFraction: number;
  gap: number;
  excess: number;
  final: boolean;
}

export function planShot(route: Route, edgeIndex: number, remaining: number): ShotPlan {
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= route.edges.length) throw new RangeError('no such leg');
  if (!Number.isFinite(remaining) || remaining < 0) throw new RangeError('rope balance cannot be negative');
  const required = route.edges[edgeIndex].length;
  const final = edgeIndex === route.edges.length - 1;
  const base = { edgeIndex, required, before: remaining, final };
  if (remaining <= 0) return { ...base, spent: 0, after: 0, outcome: 'empty', tipFraction: 0, gap: required, excess: 0 };
  if (remaining < required) {
    return { ...base, spent: remaining, after: 0, outcome: 'short', tipFraction: remaining / required, gap: required - remaining, excess: 0 };
  }
  if (final && remaining > required) {
    // The whole tail pays out: the hook reaches Base but the latch stays open with a free loop in the sea.
    return { ...base, spent: remaining, after: 0, outcome: 'slack', tipFraction: 1, gap: 0, excess: remaining - required };
  }
  return { ...base, spent: required, after: remaining - required, outcome: 'ok', tipFraction: 1, gap: 0, excess: 0 };
}

export interface FullRunResult {
  won: boolean;
  /** Index of the leg that failed, or -1. */
  failedLeg: number;
  outcome: ShotOutcome | 'won';
  balances: number[];
  pickups: string[];
}

/** Play a whole route with one loaded length and no clock. Used by tests and the recap. */
export function simulateRun(route: Route, loaded: number): FullRunResult {
  let remaining = loaded;
  const balances: number[] = [];
  const pickups: string[] = [];
  for (let i = 0; i < route.edges.length; i++) {
    const shot = planShot(route, i, remaining);
    if (shot.outcome !== 'ok') return { won: false, failedLeg: i, outcome: shot.outcome, balances, pickups };
    remaining = shot.after;
    balances.push(remaining);
    const to = route.posts[route.edges[i].to];
    if (to.kind === 'diver' && to.name && !pickups.includes(to.name)) pickups.push(to.name);
  }
  return { won: remaining === 0 && pickups.length === route.pickups.length, failedLeg: -1, outcome: 'won', balances, pickups };
}

/** Sag of a span in metres: min(0.008 * span, 0.9 m). */
export function spanSag(spanMetres: number): number {
  return Math.min(0.008 * spanMetres, 0.9);
}

/** Cinematic ride time, 1.7 s at 30 m to 4.2 s at 210 m (clamped). */
export function rideSeconds(spanMetres: number): number {
  const t = (Math.min(315, Math.max(45, spanMetres)) - 45) / 270;
  return 1.9 + t * (5.2 - 1.9);
}

/** Rope flight time, 0.4 s to 0.9 s by distance. */
export function flightSeconds(spanMetres: number): number {
  const t = (Math.min(315, Math.max(45, spanMetres)) - 45) / 270;
  return 0.45 + t * 0.6;
}

/**
 * Normalised ride progress for u in [0,1] of time: gentle acceleration, readable cruise and braking over the
 * final 20 % of the distance. Monotonic, s(0)=0, s(1)=1, zero speed at the end.
 */
export function rideProgress(u: number): number {
  const x = Math.min(1, Math.max(0, u));
  // Piecewise in time: accelerate over the first 18 %, cruise, brake over the last 30 % of time covering 20 % distance.
  const ta = 0.18, tb = 0.7;
  // Speeds chosen so the distance pieces add to 1: accel covers v*ta/2, cruise v*(tb-ta), brake covers 0.2.
  // Brake: quadratic ease-out from speed v over (1-tb) covering v*(1-tb)/2 = 0.2  =>  v = 0.4/(1-tb)
  const v = 0.4 / (1 - tb);
  const dA = (v * ta) / 2;
  const dC = v * (tb - ta);
  const total = dA + dC + 0.2;
  if (x < ta) return ((v * x * x) / (2 * ta)) / total;
  if (x < tb) return (dA + v * (x - ta)) / total;
  const r = (x - tb) / (1 - tb);
  return (dA + dC + 0.2 * (1 - (1 - r) * (1 - r))) / total;
}
