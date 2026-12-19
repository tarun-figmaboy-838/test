// Rope-slider choreography, shared by the 3D view and the map view so both obey the same rules:
// clip 0.28 s -> ride (1.7-4.2 s by span) -> brake over the final 20 % -> unload 0.35 s -> clear the landing.
// Followers start at least 0.35 s after the rider ahead, keep at least 2.5 m along the span, and never arrive
// before the landing is clear.

import { rideProgress, rideSeconds } from './rope';

export const CLIP_S = 0.28;
export const UNLOAD_S = 0.35;
export const CLEAR_S = 0.45;
export const JOIN_S = 0.9;
export const MIN_STAGGER_S = 0.35;
export const MIN_SPACING_M = 2.5;

export interface RiderSlot {
  id: string;
  /** Time the rider starts clipping on. */
  clip: number;
  /** Time the rider leaves the platform. */
  depart: number;
  /** Time boots touch the receiving platform. */
  arrive: number;
  /** Time the rider is unclipped. */
  unclipped: number;
  /** Time the rider has cleared to a standing spot. */
  cleared: number;
}

export interface RidePlan {
  span: number;
  rideTime: number;
  gap: number;
  riders: RiderSlot[];
  /** When the last rider has cleared the landing. */
  allLanded: number;
  /** End of the leg, including a teammate joining if one waits there. */
  total: number;
  joinAt: number | null;
}

/** Distance along the span (metres) of a rider at time t. */
export function riderDistance(plan: RidePlan, slot: RiderSlot, t: number): number {
  if (t <= slot.depart) return 0;
  if (t >= slot.arrive) return plan.span;
  return plan.span * Math.min(1, rideProgress((t - slot.depart) / plan.rideTime));
}

/** Rider speed in m/s (for wheel spin and the rolling tone). */
export function riderSpeed(plan: RidePlan, slot: RiderSlot, t: number): number {
  const h = 1 / 60;
  return Math.max(0, (riderDistance(plan, slot, t + h) - riderDistance(plan, slot, t - h)) / (2 * h));
}

function minGap(span: number, rideTime: number): number {
  const d = (t: number) => (t <= 0 ? 0 : t >= rideTime ? span : span * rideProgress(t / rideTime));
  for (let g = Math.max(MIN_STAGGER_S, UNLOAD_S + CLEAR_S); g < 6; g += 0.05) {
    let ok = true;
    // The rider ahead occupies the span until unclipped at rideTime + UNLOAD_S.
    for (let t = 0; t <= rideTime + UNLOAD_S && ok; t += 0.02) {
      const lead = d(t), follow = d(t - g);
      if (t - g > 0 && lead - follow < MIN_SPACING_M) ok = false;
    }
    if (ok) return Math.round(g * 100) / 100;
  }
  return 6;
}

/** Plan one leg for riders in order (lead rescuer first). `joiner` waits at the destination. */
export function planRide(spanMetres: number, riderIds: readonly string[], joiner: string | null): RidePlan {
  const rideTime = rideSeconds(spanMetres);
  const gap = minGap(spanMetres, rideTime);
  const riders: RiderSlot[] = riderIds.map((id, k) => {
    const clip = k * gap;
    const depart = clip + CLIP_S;
    const arrive = depart + rideTime;
    return { id, clip, depart, arrive, unclipped: arrive + UNLOAD_S, cleared: arrive + UNLOAD_S + CLEAR_S };
  });
  const allLanded = riders.length ? riders[riders.length - 1].cleared : 0;
  const joinAt = joiner ? allLanded : null;
  return { span: spanMetres, rideTime, gap, riders, allLanded, joinAt, total: allLanded + (joiner ? JOIN_S : 0) };
}
