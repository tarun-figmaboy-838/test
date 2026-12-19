// Who says what in the cinematics, on each cinematic's story clock (see js/game/beats.ts). The 3D world and the
// map view play the same lines, so the story is the same with or without WebGL. Every line is a text key in
// locales/locales.json and, when recorded, a clip assets/VO/en/<key>.m4a (tools/vo/build_vo.mjs).

import type { Cue } from './beats';

/** S03-S05: the radio call, the jump, the canopies, the landing and the turn of the tide. */
export const INTRO_CUES: Cue[] = [
  { at: 0.35, key: 'voFlyIn', speaker: 'spkPilot' },
  { at: 1.7, key: 'voFlyReply', speaker: 'spkBase' },
  { at: 3.2, key: 'voJump', speaker: 'spkPilot' },
  { at: 4.5, key: 'voGo', speaker: 'spkLead' },
  { at: 6.6, key: 'voAllOut', speaker: 'spkPilot' },
  { at: 8.0, key: 'voCanopies', speaker: 'spkLead' },
  { at: 11.45, key: 'voTide', speaker: 'spkLead' },
  { at: 12.2, key: 'voOnMyWay', speaker: 'spkBase' },
];

/** S06: who the player is (held on the rescuer at Base), then the goal as the view lifts to the chart. */
export const BRIEF_CUES: Cue[] = [
  { at: 0.05, key: 'voBriefWho', speaker: 'spkBase' },
  { at: 1.0, key: 'voBrief', speaker: 'spkBase' },
];

/**
 * S17 / S18: the next mission is announced over the flight, its lesson over the landing. A replay from the recap
 * skips the "X is clear, next drop" line (nothing was just cleared) and keeps only the lesson.
 */
export function transitionCues(index: number, lessonKey: string | null, replay = false): Cue[] {
  const cues: Cue[] = replay ? [] : [{ at: 0.05, key: index === 2 ? 'voNextTwin' : 'voNextKite', speaker: 'spkPilot' }];
  if (lessonKey) cues.push({ at: replay ? 0.4 : 1.0, key: lessonKey, speaker: 'spkPilot' });
  return cues;
}

/** S19: the beacons light up. */
export const FINALE_CUES: Cue[] = [
  { at: 1.0, key: 'finaleLine', speaker: 'spkBase' },
  { at: 2.6, key: 'voFinaleThanks', speaker: 'spkLead' },
];

/** What a diver says on clipping in (one recorded line per diver). */
export function joinKey(name: string): string {
  return `join${name}`;
}

/** The line for a failed shot. */
export function failKey(kind: 'short' | 'slack' | 'empty' | string): string {
  return kind === 'short' ? 'voShort' : kind === 'slack' ? 'voSlack' : 'voEmpty';
}
