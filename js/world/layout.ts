// Shared world dimensions (metres, y up, sea level at y = 0, north = -z). Every 3D module uses these so the cable,
// platforms, riders and terrain line up exactly. One rope unit = 10 m; posts sit exactly over their chart points.

import * as THREE from 'three';
import type { Route } from '../game/route';
import { toWorld } from '../game/route';

/** Common cable height above the reference sea. */
export const CABLE_H = 12;
/** Height of the pulley wheel axle above a standing rider's boot soles (arms up on the handles). */
export const HANG_H = 2.05;
/** Top of every landing deck: boots plant here when the axle is at cable height. */
export const DECK_H = CABLE_H - HANG_H; // 9.95
/** Landing deck half-size (room for six adults standing). */
export const DECK_HALF = { along: 2.6, across: 3.2 };
/** Riders brake to a stop this far before the anchor ring. */
export const STOP_BEFORE_RING = 1.4;
/** Wind direction shared by clouds, canopies, palms, pennants and spray (unit, blowing towards). */
export const WIND = new THREE.Vector3(0.82, 0, -0.57).normalize();

export function postWorld(route: Route, vertex: number): THREE.Vector3 {
  const w = toWorld(route, route.posts[vertex].point);
  return new THREE.Vector3(w.x, 0, w.z);
}

/** Anchor ring (cable socket) of a post. */
export function ringWorld(route: Route, vertex: number): THREE.Vector3 {
  return postWorld(route, vertex).setY(CABLE_H);
}

/** Outward direction of a post in world space (away from the reef). */
export function outwardWorld(route: Route, vertex: number): THREE.Vector3 {
  const o = route.posts[vertex].outward;
  return new THREE.Vector3(o[0], 0, -o[1]).normalize();
}

/**
 * Six standing spots on a post's deck, away from both cables (behind the ring, on the outward side), in order of
 * arrival. Spot 0 is where the lead rescuer stands to fire.
 */
export function landingSpots(route: Route, vertex: number): THREE.Vector3[] {
  const c = postWorld(route, vertex);
  const out = outwardWorld(route, vertex);
  const side = new THREE.Vector3(-out.z, 0, out.x);
  const spots: THREE.Vector3[] = [];
  const rows = [[0.9, -1.1], [0.9, 0], [0.9, 1.1], [1.9, -1.1], [1.9, 0], [1.9, 1.1]];
  for (const [a, b] of rows) spots.push(c.clone().addScaledVector(out, a).addScaledVector(side, b).setY(DECK_H));
  return spots;
}

/** Sampled cable curve P(u) = lerp(A,B,u) - up * 4 * sag * u * (1-u). */
export function cablePoint(a: THREE.Vector3, b: THREE.Vector3, sag: number, u: number, out = new THREE.Vector3()): THREE.Vector3 {
  out.lerpVectors(a, b, u);
  out.y -= 4 * sag * u * (1 - u);
  return out;
}

export function cableTangent(a: THREE.Vector3, b: THREE.Vector3, sag: number, u: number, out = new THREE.Vector3()): THREE.Vector3 {
  out.subVectors(b, a);
  out.y -= 4 * sag * (1 - 2 * u);
  return out.normalize();
}
