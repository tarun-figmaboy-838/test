// Camera rig: one perspective action camera and one orthographic survey camera. Moves are time-based tracks of
// position and focus with damped quaternion orientation. The chart view is matched at the water plane before the
// projection swaps, so the hand-off is seamless. Skip snaps to the settled pose; obsolete tracks are cancelled.

import * as THREE from 'three';
import type { ChartMapping } from '../ui/chart';
import type { Route } from '../game/route';

export type Ease = (u: number) => number;
export const easeInOut: Ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
export const easeOutC: Ease = (u) => 1 - Math.pow(1 - u, 3);

export interface Pose {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  fov: number;
}

const DOWN_QUAT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0, 'YXZ'));
const tmpM = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

export function lookQuat(pos: THREE.Vector3, target: THREE.Vector3, out = new THREE.Quaternion()): THREE.Quaternion {
  const d = target.clone().sub(pos);
  if (Math.abs(d.clone().normalize().y) > 0.995) {
    // Straight down: keep north up on screen.
    return out.copy(DOWN_QUAT);
  }
  tmpM.lookAt(pos, target, UP);
  return out.setFromRotationMatrix(tmpM);
}

export class CameraRig {
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
  active: THREE.Camera;
  private track: { from: Pose; to: Pose; t: number; dur: number; ease: Ease; done?: () => void } | null = null;
  private follow: ((dt: number) => Pose) | null = null;
  private followDamp = 6;
  private shake = 0;
  /** Current (unshaken) pose of the perspective camera. */
  readonly pose: Pose;

  constructor(aspect: number) {
    this.persp = new THREE.PerspectiveCamera(48, aspect, 0.3, 9000);
    this.ortho = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 2000);
    this.ortho.position.set(0, 600, 0);
    this.ortho.quaternion.copy(DOWN_QUAT);
    this.active = this.persp;
    this.pose = { pos: new THREE.Vector3(0, 80, 200), quat: new THREE.Quaternion(), fov: 48 };
  }

  /** Near and far planes of the perspective camera (tight inside the aircraft cabin, wide outdoors). */
  setClip(near = 0.3, far = 9000): void {
    if (this.persp.near === near && this.persp.far === far) return;
    this.persp.near = near;
    this.persp.far = far;
    this.persp.updateProjectionMatrix();
  }

  setAspect(aspect: number): void {
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
  }

  get isOrtho(): boolean {
    return this.active === this.ortho;
  }

  /** Cut instantly to a pose (perspective). */
  cut(pos: THREE.Vector3, target: THREE.Vector3, fov = this.pose.fov): void {
    this.track = null;
    this.follow = null;
    this.active = this.persp;
    this.pose.pos.copy(pos);
    lookQuat(pos, target, this.pose.quat);
    this.pose.fov = fov;
    this.apply();
  }

  cutPose(p: Pose): void {
    this.track = null;
    this.follow = null;
    this.active = this.persp;
    this.pose.pos.copy(p.pos);
    this.pose.quat.copy(p.quat);
    this.pose.fov = p.fov;
    this.apply();
  }

  /** Move to a pose over `dur` seconds (eased); `done` runs when it settles. */
  moveTo(pos: THREE.Vector3, target: THREE.Vector3, dur: number, fov = this.pose.fov, ease: Ease = easeInOut, done?: () => void): void {
    this.moveToPose({ pos: pos.clone(), quat: lookQuat(pos, target), fov }, dur, ease, done);
  }

  moveToPose(to: Pose, dur: number, ease: Ease = easeInOut, done?: () => void): void {
    if (this.isOrtho) this.leaveOrtho();
    this.follow = null;
    const from: Pose = { pos: this.pose.pos.clone(), quat: this.pose.quat.clone(), fov: this.pose.fov };
    this.track = { from, to: { pos: to.pos.clone(), quat: to.quat.clone(), fov: to.fov }, t: 0, dur: Math.max(0.0001, dur), ease, done };
    if (dur <= 0) this.finishTrack();
  }

  /** Continuous follow: fn returns the desired pose each frame; the rig damps towards it. */
  setFollow(fn: ((dt: number) => Pose) | null, damp = 6): void {
    if (fn && this.isOrtho) this.leaveOrtho();
    this.track = null;
    this.follow = fn;
    this.followDamp = damp;
  }

  /** Snap any running move to its end (Skip). */
  settle(): void {
    if (this.track) this.finishTrack();
  }

  cancel(): void {
    this.track = null;
    this.follow = null;
  }

  addShake(amount: number): void {
    this.shake = Math.max(this.shake, amount);
  }

  private finishTrack(): void {
    const tr = this.track;
    if (!tr) return;
    this.track = null;
    this.pose.pos.copy(tr.to.pos);
    this.pose.quat.copy(tr.to.quat);
    this.pose.fov = tr.to.fov;
    this.apply();
    tr.done?.();
  }

  update(dt: number, reducedMotion: boolean): void {
    if (this.isOrtho) return;
    if (this.track) {
      const tr = this.track;
      tr.t += dt;
      const u = Math.min(1, tr.t / tr.dur);
      const e = tr.ease(u);
      this.pose.pos.lerpVectors(tr.from.pos, tr.to.pos, e);
      this.pose.quat.slerpQuaternions(tr.from.quat, tr.to.quat, e);
      this.pose.fov = tr.from.fov + (tr.to.fov - tr.from.fov) * e;
      if (u >= 1) this.finishTrack();
    } else if (this.follow) {
      const want = this.follow(dt);
      const k = 1 - Math.exp(-this.followDamp * dt);
      this.pose.pos.lerp(want.pos, k);
      this.pose.quat.slerp(want.quat, k);
      this.pose.fov += (want.fov - this.pose.fov) * k;
    }
    this.shake = reducedMotion ? 0 : Math.max(0, this.shake - dt * 2.5);
    this.apply();
  }

  private apply(): void {
    const c = this.persp;
    c.position.copy(this.pose.pos);
    c.quaternion.copy(this.pose.quat);
    if (this.shake > 0) {
      const s = this.shake * 0.05;
      c.position.x += (Math.random() - 0.5) * s;
      c.position.y += (Math.random() - 0.5) * s;
    }
    if (Math.abs(c.fov - this.pose.fov) > 1e-4) {
      c.fov = this.pose.fov;
      c.updateProjectionMatrix();
    }
  }

  // ------------------------------------------------------------------ chart view
  /**
   * Orthographic frustum that maps the route exactly onto the chart's screen rectangle (north up, uniform scale).
   * rect is the chart host's viewport rectangle; mapping comes from the SVG chart.
   */
  orthoFor(route: Route, rect: { left: number; top: number }, m: ChartMapping, viewW: number, viewH: number): { left: number; right: number; top: number; bottom: number } {
    const s = m.scale; // px per rope unit
    const A = rect.left + m.ox + (route.centre[0] - m.minX) * s;
    const B = rect.top + m.oy + (m.maxY - route.centre[1]) * s;
    const left = (-A * 10) / s;
    const right = left + (10 * viewW) / s;
    const top = (10 * B) / s;
    const bottom = top - (10 * viewH) / s;
    return { left, right, top, bottom };
  }

  /** The perspective pose that frames the same water-plane rectangle as an ortho frustum. */
  matchingPose(f: { left: number; right: number; top: number; bottom: number }): Pose {
    const fov = 40;
    const halfH = (f.top - f.bottom) / 2;
    const h = halfH / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const cx = (f.left + f.right) / 2;
    const cz = -(f.top + f.bottom) / 2;
    return { pos: new THREE.Vector3(cx, h, cz), quat: DOWN_QUAT.clone(), fov };
  }

  /** Ease down to the matching overhead pose, then swap to the orthographic camera. */
  toChart(f: { left: number; right: number; top: number; bottom: number }, dur: number, done?: () => void): void {
    const pose = this.matchingPose(f);
    const swap = () => {
      this.setOrtho(f);
      done?.();
    };
    if (this.isOrtho || dur <= 0) { swap(); return; }
    this.moveToPose(pose, dur, easeInOut, swap);
  }

  setOrtho(f: { left: number; right: number; top: number; bottom: number }): void {
    this.track = null;
    this.follow = null;
    const o = this.ortho;
    o.left = f.left; o.right = f.right; o.top = f.top; o.bottom = f.bottom;
    o.position.set(0, 600, 0);
    o.quaternion.copy(DOWN_QUAT);
    o.near = 1; o.far = 2000;
    o.updateProjectionMatrix();
    const pose = this.matchingPose(f);
    this.pose.pos.copy(pose.pos);
    this.pose.quat.copy(pose.quat);
    this.pose.fov = pose.fov;
    this.persp.position.copy(pose.pos);
    this.persp.quaternion.copy(pose.quat);
    this.persp.fov = pose.fov;
    this.persp.updateProjectionMatrix();
    this.active = this.ortho;
  }

  /** Swap back to perspective at the matching pose (the reverse hand-off). */
  leaveOrtho(): void {
    if (!this.isOrtho) return;
    this.active = this.persp;
  }
}
