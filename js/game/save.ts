// Versioned local saves: settings, best results and the latest stable decision point. Every field is validated on
// load; a stale or corrupt save is discarded piece by piece (settings survive a bad checkpoint).

import type { Route } from './route';
import type { BestTable } from './scoring';

export const SAVE_KEY = 'llr.save';
export const SAVE_VERSION = 3;

export interface Settings {
  sound: boolean;
  music: number;
  effects: number;
  ambience: number;
  speech: number;
  captions: boolean;
  reducedMotion: boolean;
  relaxedTide: boolean;
  mapView: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  sound: true, music: 0.7, effects: 0.9, ambience: 0.7, speech: 1,
  captions: true, reducedMotion: false, relaxedTide: false, mapView: false,
};

export type CheckpointPhase = 'survey' | 'plan' | 'target' | 'retry' | 'success' | 'recap';

export interface Checkpoint {
  missionIndex: number;
  mode: 'campaign' | 'replay';
  attemptId: number;
  phase: CheckpointPhase;
  edgeIndex: number;
  entered: string;
  loaded: number;
  remaining: number;
  collectedIds: string[];
  elapsedActive: number;
  misses: number;
  revealedEdges: number[];
  untimed: boolean;
  lastEntry: number | null;
  /** Failure that led to a retry checkpoint (re-derived into a hint on restore). */
  failKind: 'short' | 'empty' | 'slack' | 'tideIsland' | 'tideBase' | null;
  /** Who the tide reached first, for a tide retry (older saves lack it). */
  failName?: string | null;
}

export interface Progress {
  best: BestTable;
  practiceDone: boolean;
  /** Missions finished in the current campaign (for the recap). */
  campaignDone: string[];
}

export interface SaveFile {
  v: number;
  settings: Settings;
  progress: Progress;
  checkpoint: Checkpoint | null;
}

export const emptyProgress = (): Progress => ({ best: {}, practiceDone: false, campaignDone: [] });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const isNum01 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

export function validSettings(raw: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS };
  if (!isObj(raw)) return s;
  for (const k of ['sound', 'captions', 'reducedMotion', 'relaxedTide', 'mapView'] as const) if (typeof raw[k] === 'boolean') s[k] = raw[k] as boolean;
  for (const k of ['music', 'effects', 'ambience', 'speech'] as const) if (isNum01(raw[k])) s[k] = raw[k] as number;
  return s;
}

export function validProgress(raw: unknown, routes: readonly Route[]): Progress {
  const p = emptyProgress();
  if (!isObj(raw)) return p;
  const ids = routes.map((r) => r.id);
  if (isObj(raw.best)) {
    for (const id of ids) {
      const b = raw.best[id];
      if (isObj(b) && isInt(b.stars, 1, 3) && isInt(b.misses, 0, 999)) p.best[id] = { stars: b.stars, misses: b.misses };
    }
  }
  if (typeof raw.practiceDone === 'boolean') p.practiceDone = raw.practiceDone;
  if (Array.isArray(raw.campaignDone)) p.campaignDone = ids.filter((id) => (raw.campaignDone as unknown[]).includes(id));
  return p;
}

/** Validate a checkpoint against the route it names. Returns null when anything is inconsistent. */
export function validCheckpoint(raw: unknown, routes: readonly Route[]): Checkpoint | null {
  if (!isObj(raw)) return null;
  if (!isInt(raw.missionIndex, 0, routes.length - 1)) return null;
  const route = routes[raw.missionIndex];
  const n = route.edges.length;
  const phases: CheckpointPhase[] = ['survey', 'plan', 'target', 'retry', 'success', 'recap'];
  if (!phases.includes(raw.phase as CheckpointPhase)) return null;
  if (raw.mode !== 'campaign' && raw.mode !== 'replay') return null;
  if (!isInt(raw.attemptId, 0, 1e9) || !isInt(raw.edgeIndex, 0, n - 1) || !isInt(raw.loaded, 0, 999) || !isInt(raw.remaining, 0, 999)) return null;
  if (typeof raw.entered !== 'string' || !/^\d{0,3}$/.test(raw.entered)) return null;
  if (typeof raw.elapsedActive !== 'number' || !Number.isFinite(raw.elapsedActive) || raw.elapsedActive < 0 || raw.elapsedActive > 1e5) return null;
  if (!isInt(raw.misses, 0, 999) || typeof raw.untimed !== 'boolean') return null;
  if (!(raw.lastEntry === null || isInt(raw.lastEntry, 1, 999))) return null;
  const kinds = [null, 'short', 'empty', 'slack', 'tideIsland', 'tideBase'];
  if (!kinds.includes(raw.failKind as string | null)) return null;
  if (!Array.isArray(raw.collectedIds) || !Array.isArray(raw.revealedEdges)) return null;
  const edgeIndex = raw.edgeIndex as number;
  // People collected must be exactly the divers whose posts lie before the next leg's start.
  const expected = route.posts.slice(1, edgeIndex + 1).filter((p) => p.kind === 'diver').map((p) => p.name as string);
  const collected = raw.collectedIds as unknown[];
  if (raw.phase === 'target') {
    if (collected.length !== expected.length || !expected.every((x) => collected.includes(x))) return null;
    const spentBefore = route.edges.slice(0, edgeIndex).reduce((s, e) => s + e.length, 0);
    if ((raw.loaded as number) < 1 || (raw.loaded as number) - spentBefore !== raw.remaining) return null;
  } else if (collected.length !== 0 || edgeIndex !== 0) {
    if (raw.phase !== 'success' && raw.phase !== 'recap') return null;
  }
  const revealed = raw.revealedEdges as unknown[];
  if (!revealed.every((e) => isInt(e, 1, n) && route.edges[(e as number) - 1].hidden)) return null;
  if (new Set(collected).size !== collected.length || !collected.every((c) => typeof c === 'string' && route.pickups.some((p) => p.name === c))) return null;
  return {
    missionIndex: raw.missionIndex as number, mode: raw.mode, attemptId: raw.attemptId as number, phase: raw.phase as CheckpointPhase,
    edgeIndex, entered: raw.entered, loaded: raw.loaded as number, remaining: raw.remaining as number,
    collectedIds: collected as string[], elapsedActive: raw.elapsedActive, misses: raw.misses as number,
    revealedEdges: revealed as number[], untimed: raw.untimed, lastEntry: raw.lastEntry as number | null,
    failKind: raw.failKind as Checkpoint['failKind'],
    failName: typeof raw.failName === 'string' && route.pickups.some((p) => p.name === raw.failName) ? raw.failName : null,
  };
}

export interface LoadResult {
  file: SaveFile;
  /** True when something stored could not be used and was replaced by defaults. */
  corrupt: boolean;
}

export function parseSave(text: string | null, routes: readonly Route[]): LoadResult {
  const fresh: SaveFile = { v: SAVE_VERSION, settings: { ...DEFAULT_SETTINGS }, progress: emptyProgress(), checkpoint: null };
  if (text == null || text === '') return { file: fresh, corrupt: false };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { file: fresh, corrupt: true }; }
  if (!isObj(raw) || raw.v !== SAVE_VERSION) return { file: { ...fresh, settings: validSettings(isObj(raw) ? raw.settings : null) }, corrupt: true };
  const settings = validSettings(raw.settings);
  const progress = validProgress(raw.progress, routes);
  const checkpoint = raw.checkpoint == null ? null : validCheckpoint(raw.checkpoint, routes);
  const corrupt = raw.checkpoint != null && checkpoint === null;
  return { file: { v: SAVE_VERSION, settings, progress, checkpoint }, corrupt };
}

export interface Store {
  read(): string | null;
  write(text: string): void;
}

export const localStore: Store = {
  read() {
    try { return globalThis.localStorage?.getItem(SAVE_KEY) ?? null; } catch { return null; }
  },
  write(text) {
    try { globalThis.localStorage?.setItem(SAVE_KEY, text); } catch { /* storage full or blocked: play on without saving */ }
  },
};

export const memoryStore = (initial: string | null = null): Store & { text: string | null } => {
  const s = { text: initial, read: () => s.text, write: (t: string) => { s.text = t; } };
  return s;
};
