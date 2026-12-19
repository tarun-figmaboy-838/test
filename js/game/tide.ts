// The rising tide, derived from the active clock and each island's absolute deadline.

import type { Route } from './route';

export interface Urgent {
  /** Absolute deadline in active seconds. */
  deadline: number;
  /** 'pickup' while divers remain, 'base' once all five have joined. */
  kind: 'pickup' | 'base';
  /** Next unrescued diver, or null for Base. */
  name: string | null;
  /** Index into route.deadlines. */
  index: number;
}

/** The one urgent timer: the next unrescued diver (relays keep timing that person), else the Base cutoff. */
export function urgentFor(route: Route, collected: readonly string[]): Urgent {
  const next = route.pickups.find((p) => !collected.includes(p.name as string));
  if (next) return { deadline: next.deadline as number, kind: 'pickup', name: next.name, index: next.pickup as number };
  return { deadline: route.baseCutoff, kind: 'base', name: null, index: 5 };
}

/** Whole seconds shown on the timer: ceil(deadline - elapsed), clamped at zero. */
export function secondsLeft(deadline: number, elapsed: number): number {
  return Math.max(0, Math.ceil(deadline - elapsed - 1e-9));
}

/** "1:05" style minutes and seconds. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Timeout wins at elapsed >= deadline. */
export function isExpired(deadline: number, elapsed: number): boolean {
  return elapsed >= deadline;
}

/** 0..1 flood level of one island from its own deadline. */
export function floodFraction(deadline: number, elapsed: number): number {
  return Math.min(1, Math.max(0, elapsed / deadline));
}

export type ShoreStage = 'dry' | 'foam' | 'wet' | 'covered';

/** Foam at 65 %, wet sand at 85 %, the last dry patch covered at 100 %. */
export function shoreStage(f: number): ShoreStage {
  if (f >= 1) return 'covered';
  if (f >= 0.85) return 'wet';
  if (f >= 0.65) return 'foam';
  return 'dry';
}

/** 0 = early afternoon, 1 = evening at the Base cutoff. */
export function dayFraction(route: Route, elapsed: number): number {
  return Math.min(1, Math.max(0, elapsed / route.baseCutoff));
}
