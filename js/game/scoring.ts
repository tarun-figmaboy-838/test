// Stars depend only on maths misses (short or slack shots). Timeouts, pauses, resets and accessibility options
// never lower them. Best results are kept per mission; replays only replace a best when higher.

export interface MissionBest {
  stars: number;
  misses: number;
}

export type BestTable = Record<string, MissionBest>;

export const MAX_STARS_PER_MISSION = 3;
export const PEOPLE_PER_MISSION = 5;

export function starsFor(misses: number): number {
  return Math.max(1, MAX_STARS_PER_MISSION - Math.max(0, Math.floor(misses)));
}

/** Returns a new table; the old best is kept unless the new result is strictly higher. */
export function recordBest(best: BestTable, missionId: string, misses: number): { table: BestTable; improved: boolean } {
  const stars = starsFor(misses);
  const prev = best[missionId];
  if (prev && prev.stars >= stars) return { table: best, improved: false };
  return { table: { ...best, [missionId]: { stars, misses } }, improved: true };
}

export function totalStars(best: BestTable, missionIds: readonly string[]): number {
  const sum = missionIds.reduce((s, id) => s + Math.min(MAX_STARS_PER_MISSION, best[id]?.stars ?? 0), 0);
  return Math.min(missionIds.length * MAX_STARS_PER_MISSION, sum);
}

/** People rescued across completed missions, each counted once. */
export function totalRescued(best: BestTable, missionIds: readonly string[]): number {
  return missionIds.filter((id) => best[id]).length * PEOPLE_PER_MISSION;
}
