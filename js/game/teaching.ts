// Diagnosis without guessing the learner's intent. Entries are never marked wrong on load: after a short or slack
// shot, the entry is matched against likely mistakes and phrased as a check. The hint ladder grows with misses.

import type { Route } from './route';
import teachingData from '../data/teaching.json';

export interface Relation {
  edge: number;
  labelKey: string;
  from: string;
  minus: string[];
}

export interface Teaching {
  theme: 'palm' | 'kite' | 'twin';
  surveyKey: string;
  goalKey: string;
  transitionKey: string | null;
  relations: Relation[];
  diagnosis: Record<string, string>;
  ladderTitleKey: string;
}

const TEACHING = teachingData as unknown as Record<string, Teaching>;

export function teachingFor(missionId: string): Teaching {
  const t = TEACHING[missionId];
  if (!t) throw new Error(`no teaching notes for ${missionId}`);
  return t;
}

/** Length of a term: "e7" = edge 7 (one-based), "g0" = guide 0. */
export function termLength(route: Route, term: string): number {
  const m = /^([eg])(\d+)$/.exec(term);
  if (!m) throw new Error(`bad term ${term}`);
  const i = Number(m[2]);
  if (m[1] === 'e') {
    const e = route.edges[i - 1];
    if (!e) throw new Error(`no edge ${i}`);
    return e.length;
  }
  const g = route.guides[i];
  if (!g) throw new Error(`no guide ${i}`);
  return g.length;
}

/** The value a relation computes (for tests: it must equal the hidden edge's true length). */
export function relationValue(route: Route, r: Relation): number {
  return r.minus.reduce((s, t) => s - termLength(route, t), termLength(route, r.from));
}

/** Names an edge by its one-based number (the UI passes a localised "Edge {n}"). */
export type EdgeName = (n: number) => string;

/**
 * "16 − 6 − 3 = ?", or "? = Edge 1" when the hidden edge simply matches another one (writing that edge's length
 * would give the answer away). Never contains the hidden value.
 */
export function relationText(route: Route, r: Relation, edgeName: EdgeName = (n) => `#${n}`): string {
  if (r.minus.length === 0) return `? = ${edgeName(Number(r.from.slice(1)))}`;
  return `${[r.from, ...r.minus].map((t) => termLength(route, t)).join(' − ')} = ?`;
}

/** The solved working shown once the mission is won: "16 − 6 − 3 = 7" or "Edge 1 = 5". */
export function relationWorking(route: Route, r: Relation, value: number, edgeName: EdgeName = (n) => `#${n}`): string {
  if (r.minus.length === 0) return `${edgeName(Number(r.from.slice(1)))} = ${value}`;
  return relationText(route, r, edgeName).replace('?', String(value));
}

/** "17 + 8 + ? + ? + 8 + 6 + 4 + 21" with hidden edges blank unless revealed. */
export function sumText(route: Route, revealed: readonly number[] = [], blanks = true): string {
  return route.edges.map((e) => (e.hidden && blanks && !revealed.includes(e.number) ? '?' : String(e.length))).join(' + ');
}

export type DiagnosisKind = 'specific' | 'oneEdge' | 'oneEdgeShort' | 'short' | 'long';

export interface Diagnosis {
  kind: DiagnosisKind;
  hintKey: string;
  /** One-based edge numbers to highlight on the chart. */
  highlightEdges: number[];
  /** Trace the entire loop on the chart. */
  showLoop: boolean;
}

/** Match a failed entry to one targeted, check-style hint. */
export function diagnose(route: Route, teaching: Teaching, entry: number): Diagnosis {
  const specific = teaching.diagnosis[String(entry)];
  if (specific) return { kind: 'specific', hintKey: specific, highlightEdges: [], showLoop: false };
  if (route.edges.some((e) => e.length === entry)) {
    return { kind: 'oneEdge', hintKey: 'hintOneEdge', highlightEdges: [], showLoop: true };
  }
  const missing = route.perimeter - entry;
  const matches = route.edges.filter((e) => e.length === missing).map((e) => e.number);
  if (matches.length > 0) return { kind: 'oneEdgeShort', hintKey: 'hintOneEdgeShort', highlightEdges: matches, showLoop: false };
  if (entry < route.perimeter) return { kind: 'short', hintKey: 'hintShort', highlightEdges: [], showLoop: false };
  return { kind: 'long', hintKey: 'hintLong', highlightEdges: [], showLoop: false };
}

/** Hint ladder level for a miss count: 1 = result + clue, 2 = also trace the exterior, 3 = relationships + equation. */
export function ladderLevel(misses: number): 0 | 1 | 2 | 3 {
  if (misses <= 0) return 0;
  return misses >= 3 ? 3 : (misses as 1 | 2);
}
