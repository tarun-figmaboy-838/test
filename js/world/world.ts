// The 3D stage: one renderer and one continuous scene. Sequences here are pure presentation; every rule (what a shot
// does, who joins, when time runs) comes from the controller. Skipping a sequence lands on its exact end state.

import * as THREE from 'three';
import type { Failure, GameState } from '../game/controller';
import { planRide, riderDistance, CLEAR_S, type RidePlan } from '../game/choreo';
import { allDiverIds, crewLook, OPERATOR_ID } from '../game/crew';
import { flightSeconds, spanSag, type ShotPlan } from '../game/rope';
import { METRES_PER_UNIT, type Route } from '../game/route';
import { easeIn, easeInOut, easeOut, Seq } from '../game/sequence';
import { Timeline } from '../game/beats';
import { BRIEF_CUES, FINALE_CUES, INTRO_CUES, joinKey, transitionCues } from '../game/script';
import type { Teaching } from '../game/teaching';
import { CameraRig, lookQuat } from '../camera/rig';
import type { Chart, RiderMark } from '../ui/chart';
import { isReduced } from '../ui/motion';
import { lineSeconds } from '../ui/captions';
import { Env } from './env';
import { buildIslands, type IslandWorld } from './islands';
import { CABLE_H, DECK_H, HANG_H, STOP_BEFORE_RING, WIND, cablePoint, cableTangent, landingSpots, outwardWorld, ringWorld } from './layout';
import { SpriteKit, SpritePerson as Person, type ActionName } from './sprites';
import { Plane } from './plane';
import { createRenderer, type Tier } from './renderer';
import { Ropes } from './ropes';
import { Sea } from './sea';
import type { Stage, StageEnv, TideView } from './stage';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const yawOf = (d: THREE.Vector3) => Math.atan2(d.x, d.z);

interface Walk { from: THREE.Vector3; to: THREE.Vector3; yaw: number; t: number; dur: number; after: ActionName }
interface Swing { a: number; v: number; lastS: number; lastV: number }

export class WorldStage implements Stage {
  readonly kind = '3d' as const;
  readonly ready: Promise<void>;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  chart: Chart | null = null;
  onContext: ((lost: boolean) => void) | null = null;
  private env!: Env;
  private sea!: Sea;
  private islands: IslandWorld | null = null;
  private kit!: SpriteKit;
  private people = new Map<string, Person>();
  private plane!: Plane;
  private ropes = new Ropes();
  private route: Route | null = null;
  private index = -1;
  private time = 0;
  private mode: 'title' | 'mission' = 'title';
  private walks = new Map<string, Walk>();
  private tmpColor = new THREE.Color();
  private riding = new Set<string>();
  private swing = new Map<string, Swing>();
  private dayOverride: number | null = null;
  private floodOverride: number[] | null = null;
  private planeFly: ((dt: number) => void) | null = null;
  private targetMark: THREE.Group;
  private labels: { el: HTMLElement; at: THREE.Vector3; left: number; age?: number; pop?: boolean }[] = [];
  private dipEl: HTMLElement;
  private lost = false;
  private stageEnv: StageEnv;
  private finaleCrowd = false;

  constructor(private canvas: HTMLCanvasElement, private tier: Tier, env: StageEnv, private overlay: HTMLElement, progress: (p: number) => Promise<void>) {
    this.stageEnv = env;
    this.renderer = createRenderer(canvas, tier);
    this.rig = new CameraRig(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    this.targetMark = this.makeTargetMark();
    this.dipEl = document.createElement('div');
    this.dipEl.className = 'dipcut';
    this.dipEl.setAttribute('aria-hidden', 'true');
    overlay.appendChild(this.dipEl);
    canvas.addEventListener('webglcontextlost', this.onLost, false);
    canvas.addEventListener('webglcontextrestored', this.onRestored, false);
    this.ready = this.build(progress);
  }

  setEnv(env: StageEnv): void {
    this.stageEnv = env;
  }

  private async build(progress: (p: number) => Promise<void>): Promise<void> {
    this.env = new Env(this.scene, this.tier);
    this.sea = new Sea(this.tier);
    this.scene.add(this.sea.mesh, this.ropes.group, this.targetMark);
    await progress(0.15);
    // The crew are Figma AI pixel-art sprites (HD-2D) on camera-facing cards.
    this.kit = new SpriteKit(this.renderer.capabilities.getMaxAnisotropy());
    const ids = [OPERATOR_ID, ...allDiverIds()];
    await this.kit.load(ids);
    for (const id of ids) {
      const p = new Person(crewLook(id), this.kit);
      p.setVisible(false);
      this.people.set(id, p);
      this.scene.add(p.root);
    }
    this.plane = new Plane();
    this.plane.group.visible = false;
    this.scene.add(this.plane.group);
    await progress(0.45);
    this.resize();
    await progress(0.7);
    this.warm();
    await progress(1);
  }

  /**
   * Compile every shader and upload every texture now, hidden things included (people, the aircraft, canopies,
   * the islands just built), so nothing stalls a frame the first time a camera sees it.
   */
  private warm(): void {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    try {
      this.renderer.compile(this.scene, this.rig.persp);
      const seen = new Set<THREE.Texture>();
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
          for (const v of Object.values(mat as unknown as Record<string, unknown>)) {
            if (v instanceof THREE.Texture && !seen.has(v)) { seen.add(v); this.renderer.initTexture(v); }
          }
        }
      });
    } catch { /* compile lazily */ }
    for (const o of hidden) o.visible = false;
  }

  // ------------------------------------------------------------------ mission
  setMission(route: Route, teaching: Teaching, index: number): void {
    if (index === this.index && this.islands) return;
    this.route = route;
    this.index = index;
    if (this.islands) {
      this.islands.group.removeFromParent();
      this.islands.dispose();
    }
    this.islands = buildIslands(route, teaching.theme, this.tier);
    this.scene.add(this.islands.group);
    this.sea.setShoreMap(this.islands.shoreMap, this.islands.shoreRect);
    this.ropes.clear();
    this.finaleCrowd = false;
    this.warm();
  }

  private get r(): Route {
    return this.route as Route;
  }

  private person(id: string): Person {
    return this.people.get(id) as Person;
  }

  private missionDivers(): string[] {
    return this.r.pickups.map((p) => p.name as string);
  }

  // ------------------------------------------------------------------ geometry helpers
  private legGeom(edgeIndex: number) {
    const e = this.r.edges[edgeIndex];
    const A = ringWorld(this.r, e.from), B = ringWorld(this.r, e.to);
    const span = A.distanceTo(B);
    const sag = spanSag(span);
    const dir = V().subVectors(B, A).setY(0).normalize();
    const side = V(-dir.z, 0, dir.x);
    // The axle runs from just past ring A to STOP_BEFORE_RING before ring B.
    const u0 = 0.9 / span, u1 = 1 - STOP_BEFORE_RING / span;
    return { e, A, B, span, sag, dir, side, u0, u1, yaw: yawOf(dir) };
  }

  /** Where the lead rescuer stands to fire from a post: beside the ring, facing the outgoing cable. */
  private fireStance(edgeIndex: number): { feet: THREE.Vector3; yaw: number } {
    const g = this.legGeom(edgeIndex);
    const feet = g.A.clone().addScaledVector(g.dir, -1.1).addScaledVector(g.side, 0.75).setY(DECK_H);
    return { feet, yaw: g.yaw };
  }

  private clipFeet(edgeIndex: number): THREE.Vector3 {
    const g = this.legGeom(edgeIndex);
    const axle = cablePoint(g.A, g.B, g.sag, g.u0);
    return axle.setY(axle.y - HANG_H);
  }

  private arriveFeet(edgeIndex: number): THREE.Vector3 {
    const g = this.legGeom(edgeIndex);
    const axle = cablePoint(g.A, g.B, g.sag, g.u1);
    return V(axle.x, DECK_H, axle.z);
  }

  private stand(id: string, feet: THREE.Vector3, yaw: number, action: ActionName = 'idle'): void {
    const p = this.person(id);
    p.setVisible(true);
    p.setClipped(false);
    p.setCanopy(null);
    p.root.scale.set(1, 1, 1); // a comic reaction cut short never leaves anyone squashed
    p.standAt(feet, yaw);
    p.setAction(action, 0.15);
    this.walks.delete(id);
    this.riding.delete(id);
  }

  private walkTo(id: string, to: THREE.Vector3, yaw: number, dur: number, after: ActionName = 'idle'): void {
    const p = this.person(id);
    const from = p.root.position.clone();
    if (from.distanceTo(to) < 0.05 || dur <= 0) { this.stand(id, to, yaw, after); return; }
    p.setAction('walk', 0.12);
    this.walks.set(id, { from, to: to.clone(), yaw, t: 0, dur, after });
  }

  /** Everyone in their rest places for a state (between legs, after reset or restore). */
  private placeAll(st: Readonly<GameState>): void {
    if (!this.route) return;
    for (const p of this.people.values()) p.setVisible(false);
    this.walks.clear();
    this.riding.clear();
    const r = this.r;
    const edge = Math.min(st.edgeIndex, r.edges.length - 1);
    const done = st.phase === 'success';
    const cur = done ? 0 : r.edges[edge].from;
    if (done) {
      const spots = landingSpots(r, 0);
      this.stand(OPERATOR_ID, spots[0], 0);
      st.collectedIds.forEach((id, k) => this.stand(id, spots[(k + 1) % spots.length], 0, 'cheer'));
    } else {
      const f = this.fireStance(edge);
      this.stand(OPERATOR_ID, f.feet, f.yaw, st.phase === 'target' ? 'aim' : 'idle');
      this.person(OPERATOR_ID).setLauncher(true);
      const spots = landingSpots(r, cur);
      st.collectedIds.forEach((id, k) => this.stand(id, spots[k + 1], f.yaw));
    }
    // Divers still waiting stand on their own decks, facing the way the rescuer will come.
    const nextName = r.pickups.find((p) => !st.collectedIds.includes(p.name as string))?.name ?? null;
    for (const p of r.pickups) {
      const name = p.name as string;
      if (st.collectedIds.includes(name)) continue;
      const inE = r.edges[(p.index - 1 + r.edges.length) % r.edges.length];
      const g = this.legGeom(inE.index);
      const spot = landingSpots(r, p.index)[2];
      this.stand(name, spot, g.yaw + Math.PI, name === nextName ? 'waveBig' : 'wave');
    }
    this.updateTargetMark(st);
  }

  private makeTargetMark(): THREE.Group {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.07, 8, 32), new THREE.MeshBasicMaterial({ color: 0xffbf47, transparent: true, opacity: 0.9, depthWrite: false }));
    ring.rotation.x = Math.PI / 2;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.2, 6), new THREE.MeshStandardMaterial({ color: 0x2b3a44, roughness: 0.6 }));
    pole.position.y = 1.1;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.55), new THREE.MeshStandardMaterial({ color: 0xffbf47, emissive: 0xc77a00, emissiveIntensity: 0.5, side: THREE.DoubleSide }));
    flag.position.set(0.45, 1.95, 0);
    g.add(ring, pole, flag);
    g.visible = false;
    return g;
  }

  private updateTargetMark(st: Readonly<GameState>): void {
    const show = st.phase === 'target' || st.phase === 'flight';
    this.targetMark.visible = show && !!this.route;
    if (!this.targetMark.visible) return;
    const e = this.r.edges[Math.min(st.edgeIndex, this.r.edges.length - 1)];
    const B = ringWorld(this.r, e.to);
    this.targetMark.position.copy(B).setY(CABLE_H + 0.9);
    // The target pennant holds steady against the water (it does not flap).
    const out = outwardWorld(this.r, e.to);
    this.targetMark.rotation.y = yawOf(out) - Math.PI / 2;
  }

  // ------------------------------------------------------------------ frame
  update(dt: number, st: Readonly<GameState>, tide: TideView): void {
    if (!this.env) return;
    this.time += dt;
    const reduced = isReduced();
    const day = this.dayOverride ?? (this.mode === 'title' ? 0.15 : Math.min(1, tide.day));
    this.env.setDay(day);
    const level = 0.1 + 0.9 * Math.min(1, this.mode === 'title' ? 0 : tide.day);
    this.sea.setTide(level);
    if (this.islands) {
      this.islands.setFlood(this.floodOverride ?? tide.flood, level);
      this.islands.update(dt, this.time, day);
    }
    if (this.mode === 'title') this.titleCamera(dt);
    if (this.planeFly) this.planeFly(dt);
    if (this.plane.group.visible) this.plane.update(dt);
    for (const [id, w] of this.walks) {
      w.t += dt;
      const u = Math.min(1, w.t / w.dur);
      const p = this.person(id);
      const pos = V().lerpVectors(w.from, w.to, easeInOut(u));
      const heading = V().subVectors(w.to, w.from).setY(0);
      p.standAt(pos, heading.lengthSq() > 1e-4 && u < 0.85 ? yawOf(heading) : w.yaw);
      if (u >= 1) { this.walks.delete(id); p.setAction(w.after, 0.2); }
    }
    this.rig.update(dt, reduced);
    const focus = this.route ? ringWorld(this.r, this.r.edges[Math.min(st.edgeIndex, this.r.edges.length - 1)].from) : V();
    this.env.focusShadow(this.rig.isOrtho ? V() : focus, this.rig.isOrtho ? 160 : 70);
    this.env.update(dt, this.time, this.rig.active);
    // Sprites face this frame's camera (after the rig moved) and take the sun and sky light on their cards.
    this.kit.camera = this.rig.active;
    this.kit.sunDir.copy(this.env.sunDir);
    const L = this.kit.light.copy(this.env.sun.color).multiplyScalar((0.72 * this.env.sun.intensity) / 3.1);
    L.add(this.tmpColor.copy(this.env.hemi.color).multiplyScalar((0.38 * this.env.hemi.intensity) / 1.15));
    L.setRGB(Math.min(1.04, L.r), Math.min(1.04, L.g), Math.min(1.04, L.b));
    for (const p of this.people.values()) if (p.root.visible) { p.setLight(L); p.update(dt, this.time); }
    this.sea.update(this.time, { sunDir: this.env.sunDir, skyColor: this.env.skyColor, fogColor: this.env.fogColor, day }, this.rig.active);
    this.updateLabels(dt);
    if (!this.lost) this.renderer.render(this.scene, this.rig.active);
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / Math.max(1, h));
  }

  riders(): RiderMark[] {
    if (!this.route || this.mode !== 'mission') return [];
    const out: RiderMark[] = [];
    const c = this.r.centre;
    const add = (id: string) => {
      const p = this.people.get(id);
      if (!p || !p.root.visible) return;
      const pos = p.root.position;
      out.push({ id, pos: [pos.x / 10 + c[0], -pos.z / 10 + c[1]], op: id === OPERATOR_ID });
    };
    add(OPERATOR_ID);
    for (const id of this.riding) if (id !== OPERATOR_ID) add(id);
    return out;
  }

  // ------------------------------------------------------------------ labels anchored in the world
  private label(text: string, at: THREE.Vector3, seconds = 1.8): void {
    const el = document.createElement('div');
    el.className = 'pill num world-label';
    el.textContent = text;
    this.overlay.appendChild(el);
    this.labels.push({ el, at: at.clone(), left: seconds, age: 0, pop: false });
  }

  /** A comic burst over someone's head: a glyph (?!, !!, …), never words. Pops in with overshoot and floats up. */
  private burst(glyph: string, at: THREE.Vector3, tone: 'warn' | 'good' = 'warn', seconds = 1.6): void {
    const el = document.createElement('div');
    el.className = `world-burst world-burst--${tone}`;
    el.setAttribute('aria-hidden', 'true');
    el.textContent = glyph;
    this.overlay.appendChild(el);
    this.labels.push({ el, at: at.clone(), left: seconds, age: 0, pop: true });
    this.stageEnv.sfx('pop');
  }

  private updateLabels(dt: number): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    for (let i = this.labels.length - 1; i >= 0; i--) {
      const L = this.labels[i];
      L.left -= dt;
      L.age = (L.age ?? 0) + dt;
      const p = L.at.clone().project(this.rig.active);
      const vis = p.z < 1 && L.left > 0;
      L.el.style.opacity = vis ? String(Math.min(1, L.left * 3)) : '0';
      let extra = '';
      if (L.pop) {
        // back-out overshoot in 0.3 s, a slow float and a little wobble
        const u = Math.min(1, L.age / 0.3), c = 2.2;
        const sc = isReduced() ? 1 : 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2);
        const rot = isReduced() ? 0 : Math.sin(L.age * 9) * 6 * Math.exp(-L.age * 2.5);
        extra = ` translateY(${(-L.age * 14).toFixed(1)}px) scale(${sc.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`;
      }
      L.el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px) translate(-50%, -140%)${extra}`;
      if (L.left <= 0) { L.el.remove(); this.labels.splice(i, 1); }
    }
  }

  private clearLabels(): void {
    for (const L of this.labels) L.el.remove();
    this.labels = [];
  }

  /** Drone orbit pose: around `c` at radius R and height H, at angle `ang` (radians), looking at c lifted by lookY. */
  private orbit(c: THREE.Vector3, R: number, H: number, ang: number, lookY = 0): { pos: THREE.Vector3; look: THREE.Vector3 } {
    return { pos: c.clone().add(V(Math.cos(ang) * R, H, Math.sin(ang) * R)), look: c.clone().add(V(0, lookY, 0)) };
  }

  /** The atoll's centre and size (world metres). */
  private atoll(): { c: THREE.Vector3; size: number } {
    const b = this.r.bounds;
    return { c: V(0, 0, 0), size: Math.max(b.maxX - b.minX, b.maxY - b.minY) * METRES_PER_UNIT };
  }

  /** A soft dip at a cut (opacity only): eases dark over 0.2 s up to the cut, then clears over 0.3 s. */
  private dip(q: Seq, at: number): void {
    if (isReduced()) return;
    q.span(Math.max(0, at - 0.2), at, (u) => { this.dipEl.style.opacity = String(0.8 * u); }, easeIn);
    q.span(at, at + 0.3, (u) => { this.dipEl.style.opacity = String(0.8 * (1 - u)); }, easeOut);
  }

  /**
   * A drone straight over the atoll (tilted a little so it still reads as 3D, north up) high enough that every
   * island fits the frame in any aspect; k drifts it gently in (0 = whole atoll, 1 = 5% closer, still every island).
   */
  private topView(k: number, fov = 50): { pos: THREE.Vector3; look: THREE.Vector3; fov: number } {
    // Fit the real coastline (not just the rope posts) with a margin of reef and water all round.
    const L = (this.islands as IslandWorld).landRect;
    const c = V((L.minX + L.maxX) / 2, 0, (L.minZ + L.maxZ) / 2);
    const halfW = (L.maxX - L.minX) / 2 + 60, halfD = (L.maxZ - L.minZ) / 2 + 60;
    const tan = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const h = Math.max(halfD / tan, halfW / (tan * this.rig.persp.aspect)) * 1.1 * (1 - 0.05 * k);
    return { pos: c.clone().add(V(0, h, h * 0.12)), look: c.clone(), fov };
  }

  // ------------------------------------------------------------------ title (S02)
  titleView(): void {
    this.mode = 'title';
    this.clearLabels();
    this.dayOverride = null;
    this.floodOverride = null;
    for (const p of this.people.values()) p.setVisible(false);
    this.targetMark.visible = false;
    this.ropes.clear();
    if (!this.route) return;
    this.env.setCloudLayer(false);
    this.plane.group.visible = true;
    this.plane.setDoor(0);
    let t = 0;
    this.planeFly = (dt) => {
      t = (t + dt) % 26;
      // The aircraft crosses the upper third of the frame, then loops round out of sight.
      const x = -420 + t * 34;
      this.plane.group.position.set(x, 150, -520);
      this.plane.group.rotation.set(0, Math.PI / 2, 0.04 * Math.sin(t * 0.4));
    };
    this.titleT = 0;
  }

  private titleT = 0;

  private titleCamera(dt: number): void {
    this.titleT += dt;
    // One slow, seamless lateral drift (a 48 s pendulum).
    const s = Math.sin((this.titleT / 48) * Math.PI * 2);
    const pos = V(-260 + 90 * s, 46, 520);
    const look = V(-40 + 60 * s, 18, -60);
    this.rig.cut(pos, look, 48);
  }

  // ------------------------------------------------------------------ intro S03-S05
  introSeq(): Seq {
    this.mode = 'mission';
    const q = new Seq('intro');
    const r = this.r;
    const D = V(1, 0, -0.55).normalize();
    const side = V(-D.z, 0, D.x);
    const alt = 330;
    const start = V().addScaledVector(D, -620).setY(alt);
    const speed = 62;
    const planeAt = (t: number) => start.clone().addScaledVector(D, speed * t);
    const avi = this.missionDivers()[0];
    const divers = this.missionDivers();
    const reduced = isReduced();
    for (const p of this.people.values()) p.setVisible(false);
    this.ropes.clear();
    this.targetMark.visible = false;
    // Shots on the story clock and their shortest screen time; each also stretches to fit the lines spoken in it.
    // (The spec's S03-S05 run 3.2 + 4.6 + 3.2 s; at the player's request the shots are held long enough to follow.)
    const tl = new Timeline([
      { to: 3.2, min: 6 },    // S03 drone flyover high over the atoll in clear air: the radio call
      { to: 3.4, min: 2.2 },  // S04 cabin: the team lines up
      { to: 4.9, min: 3.6 },  // door open, green light, the first diver goes
      { to: 6.6, min: 4 },    // drone alongside the door as the others exit
      { to: 7.9, min: 3 },    // chase drone on the lead diver falling towards the atoll
      { to: 9.6, min: 4.2 },  // top view: every island and the five canopies over them
      { to: 11.4, min: 3.6 }, // S05 one full landing on the beach
      { to: 12.8, min: 4.4 }, // pull out: all five down, the tide turns
    ], INTRO_CUES, lineSeconds, 0.2);
    const radio = new Set(['spkPilot', 'spkBase']);
    for (const cut of [3.2, 4.9, 6.6, 7.9, 9.6, 12.8]) this.dip(q, tl.real(cut));
    tl.speak(q, (c) => this.stageEnv.say({ speaker: c.speaker, key: c.key }), (c) => { if (c.speaker && radio.has(c.speaker)) this.stageEnv.sfx('radioChirp'); });

    tl.at(q, 0, () => {
      // Clear air for the whole jump: no cloud deck or haze between the aircraft and the islands.
      this.env.setCloudLayer(false);
      this.env.setClearAir(true);
      this.plane.group.visible = true;
      this.plane.setDoor(0);
      this.plane.setGearUp();
      this.plane.setCabinLight(false);
      this.rig.setClip();
      this.stageEnv.loop('engine', true, { gain: 0.2, rate: 1 });
      this.planeFly = null;
    });
    // S03 flyover: trailing drone move above cloud shadows.
    tl.span(q, 0, 3.2, (u) => {
      const t = u * 3.2;
      const P = planeAt(t);
      this.plane.group.position.copy(P);
      this.plane.group.lookAt(P.clone().add(D));
      this.plane.group.rotateZ(0.02 * Math.sin(t));
      const cam = P.clone().addScaledVector(D, -30 + 6 * u).addScaledVector(side, 7).add(V(0, 7 - 2 * u, 0));
      const lookAt = P.clone().addScaledVector(D, 30).add(V(0, -6, 0)).lerp(V(0, 0, 0), easeInOut(Math.max(0, (u - 0.6) / 0.4)) * 0.55);
      if (reduced) { if (u < 0.01 || u > 0.99) this.rig.cut(cam, lookAt, 48); } else this.rig.cut(cam, lookAt, 48);
      this.stageEnv.loop('engine', true, { gain: Math.min(1, 0.2 + u * 1.6) * (t > 0.9 && t < 2.8 ? 0.5 : 1) });
    });
    // S04 the jump, cut like a film: inside the cabin (team in line, door slides open, the first diver goes), an
    // exterior drone riding alongside the aircraft as the other four exit one after another, a chase drone on the
    // lead diver falling towards the atoll, then a top-view drone over every island as the five canopies open.
    // Every position is a pure function of sequence time, so playing and skipping reach the same state.
    const EXIT = [4.55, 5.15, 5.5, 5.85, 6.2];
    const SHIFT = 0.35; // a queued diver shuffles one slot towards the door
    const DRAG = 0.55, PUSH = 2.2, G = 9.8;
    const up = V(0, 1, 0);
    const off = { ready: false, door: V(), out: V(), cabin: [] as THREE.Vector3[] };
    const offsets = () => {
      if (off.ready) return off;
      const P = planeAt(3.2);
      this.plane.group.position.copy(P);
      this.plane.group.lookAt(P.clone().add(D));
      this.plane.group.updateMatrixWorld(true);
      this.plane.doorWorld(off.door).sub(P);
      this.plane.doorOutward(off.out).setY(0).normalize();
      for (let i = 0; i < divers.length; i++) off.cabin[i] = this.plane.cabinSpot(i, V()).sub(P);
      off.ready = true;
      return off;
    };
    const smooth = (u: number) => { const c = Math.min(1, Math.max(0, u)); return c * c * (3 - 2 * c); };
    /** Diver k at time t: in the cabin queue before their exit, then falling with drag behind the aircraft. */
    const diverAt = (k: number, t: number, out: THREE.Vector3): { yaw: number; act: ActionName } => {
      const o = offsets();
      if (t < EXIT[k]) {
        let slot = k;
        for (let j = 0; j < k; j++) slot -= smooth((t - EXIT[j]) / SHIFT);
        slot = Math.max(0, slot);
        const a = Math.floor(slot), b = Math.min(divers.length - 1, a + 1), f = slot - a;
        out.copy(o.cabin[a]).lerp(o.cabin[b], f).add(planeAt(t));
        const queueYaw = yawOf(V().subVectors(o.cabin[0], o.cabin[1]));
        return { yaw: slot < 0.5 ? yawOf(o.out) : queueYaw, act: 'crouchExit' };
      }
      const tau = t - EXIT[k];
      out.copy(planeAt(EXIT[k])).add(o.door)
        .addScaledVector(D, (speed * (1 - Math.exp(-DRAG * tau))) / DRAG)
        .addScaledVector(o.out, PUSH * tau)
        .addScaledVector(up, -0.5 * G * tau * tau);
      return { yaw: tau < 0.3 ? yawOf(o.out) : yawOf(D), act: tau < 0.3 ? 'crouchExit' : 'skydive' };
    };
    const place = (t: number) => {
      const pos = V();
      divers.forEach((id, k) => {
        const s = diverAt(k, t, pos);
        const p = this.person(id);
        p.setVisible(true);
        p.standAt(pos, s.yaw);
        if (p.action !== s.act) p.setAction(s.act, 0.12);
      });
    };
    const flyPlane = (t: number) => {
      const P = planeAt(t);
      this.plane.group.position.copy(P);
      this.plane.group.lookAt(P.clone().add(D));
    };

    // 3.2 - 4.9 inside the cabin.
    tl.at(q, 3.2, () => {
      offsets();
      this.plane.setCabinLight(true);
      this.rig.setClip(0.05, 4000);
      this.stageEnv.loop('engine', true, { gain: 0.75 });
    });
    tl.span(q, 3.2, 4.9, (u) => {
      const t = 3.2 + u * 1.7;
      flyPlane(t);
      this.plane.group.updateMatrixWorld(true);
      place(t);
      const pos = V(), look = V();
      this.plane.cabinCamera(pos, look);
      pos.lerp(look, 0.1 * u);
      if (!reduced) pos.y += 0.012 * Math.sin(t * 23) + 0.008 * Math.sin(t * 37); // hand-held
      this.rig.cut(pos, look, 62);
    });
    tl.at(q, 3.4, () => this.stageEnv.sfx('doorOpen'));
    tl.span(q, 3.4, 4.0, (u) => this.plane.setDoor(u), easeOut);
    tl.span(q, 3.4, 4.9, (u) => this.stageEnv.loop('wind', true, { gain: 0.25 + 0.6 * u, rate: 0.8 }));

    // 4.9 - 6.6 exterior drone alongside the door.
    tl.at(q, 4.9, () => {
      this.plane.setCabinLight(false);
      this.rig.setClip();
    });
    tl.span(q, 4.9, 6.6, (u) => {
      const t = 4.9 + u * 1.7;
      flyPlane(t);
      this.plane.group.updateMatrixWorld(true);
      place(t);
      const o = offsets();
      const base = planeAt(t).add(o.door);
      const drift = reduced ? 0.5 : u;
      // Door and fuselage stay in the upper frame while the line of divers streams out below and behind.
      const pos = base.clone().addScaledVector(o.out, 15 - 3 * drift).addScaledVector(D, -1 - 5 * drift).addScaledVector(up, -1.2 - 1.6 * drift);
      const look = base.clone().addScaledVector(D, -4.5 - 4 * drift).addScaledVector(up, -2.2 - 2.5 * drift);
      this.rig.cut(pos, look, 56);
    });
    [5.15, 5.5, 5.85, 6.2].forEach((t) => tl.at(q, t, () => this.stageEnv.sfx('harnessClick', { gain: 0.5 })));

    // 6.6 - 7.9 chase drone above the lead diver, looking down past them at the atoll.
    tl.span(q, 6.6, 7.9, (u) => {
      const t = 6.6 + u * 1.3;
      flyPlane(t);
      place(t);
      const o = offsets();
      const a = V();
      diverAt(0, t, a);
      const pos = a.clone().addScaledVector(up, 4.5 - u).addScaledVector(o.out, 3).addScaledVector(D, -5);
      const look = a.clone().addScaledVector(up, -4).addScaledVector(D, 2);
      this.rig.cut(pos, look, 55);
      this.stageEnv.loop('engine', true, { gain: Math.max(0, 0.6 - u) });
    });
    // Canopies open: the top view shows the whole atoll, each canopy drifting down over its island.
    const canopyStart: THREE.Vector3[] = [];
    const landing = (k: number) => (this.islands as IslandWorld).sandLanding(k);
    tl.at(q, 7.9, () => {
      this.stageEnv.loop('engine', false);
      this.plane.group.visible = false;
      this.stageEnv.sfx('fabricSnap');
      divers.forEach((id, k) => {
        const L = landing(k);
        const s = L.clone().addScaledVector(WIND, -55).add(V(0, 70 + k * 7, 0));
        canopyStart[k] = s;
        const p = this.person(id);
        this.stand(id, s, yawOf(WIND), 'canopy');
        p.setCanopy(1, 0);
      });
      const v = this.topView(0);
      this.rig.cut(v.pos, v.look, v.fov);
      landingCam();
    });
    tl.span(q, 7.9, 9.6, (u) => {
      const v = this.topView(isReduced() ? 0 : easeInOut(u));
      this.rig.cut(v.pos, v.look, v.fov);
      divers.forEach((id, k) => {
        const L = landing(k);
        const pos = canopyStart[k].clone().lerp(L.clone().addScaledVector(WIND, -22).add(V(0, 14, 0)), u);
        this.person(id).standAt(pos, yawOf(WIND));
      });
      this.stageEnv.loop('wind', true, { gain: 0.6 * (1 - u) + 0.2 });
    });
    // S05 landing: one complete landing, then pull out to see all five down; a wave covers the low sandbar.
    let landCam: THREE.Vector3 | null = null;
    /** Where the drone pulls back to after the landing: away from the landing along the view, and up. */
    const pullBack = (cam: THREE.Vector3) => {
      const L = landing(0);
      const away = V(cam.x - L.x, 0, cam.z - L.z).normalize();
      return cam.clone().addScaledVector(away, 45).add(V(0, 32, 0));
    };
    /**
     * A vantage beside the landing that sees the touchdown and the final approach across the whole frame, with open
     * sky over it (never inside or under rock or palms), and a clear line back along the drone's pull-out.
     */
    const landingCam = () => {
      if (landCam) return landCam;
      const L = landing(0);
      const touch = L.clone().add(V(0, 1, 0));
      const approach = L.clone().addScaledVector(WIND, -12).add(V(0, 6, 0));
      const open = (c: THREE.Vector3) => this.clearView(c.clone().add(V(0, 60, 0)), c.clone().add(V(0, -1.8, 0)));
      // Rays to points spread across the frame round each subject (about 75 degrees wide at this field of view).
      const seen = (c: THREE.Vector3, at: THREE.Vector3) => {
        const fwd = V().subVectors(at, c);
        const d = fwd.length();
        fwd.normalize();
        const right = V().crossVectors(fwd, V(0, 1, 0)).normalize();
        let n = 0;
        for (const kx of [-0.75, -0.4, 0, 0.4, 0.75]) for (const ky of [0, 0.3]) {
          if (this.clearView(c, at.clone().addScaledVector(right, kx * d).add(V(0, ky * d, 0)))) n++;
        }
        return n;
      };
      // Side-on to the wind first (the canopy reads in profile), then quartering, then from ahead of the landing.
      const across = V(-WIND.z, 0, WIND.x);
      const dirs: THREE.Vector3[] = [];
      for (const [a, s] of [[0, 1], [0, -1], [0.5, 1], [0.5, -1], [-0.5, 1], [-0.5, -1], [1, 0.4], [1, -0.4], [1, 0]] as const) {
        dirs.push(V().addScaledVector(WIND, a).addScaledVector(across, s).normalize());
      }
      let best = -1;
      for (const dir of dirs) for (const dist of [11, 15, 20]) for (const h of [3, 5, 7.5]) {
        const c = L.clone().addScaledVector(dir, dist).add(V(0, h, 0));
        if (!open(c)) continue;
        const score = seen(c, touch) + seen(c, approach) + (open(pullBack(c)) && this.clearView(pullBack(c), touch) ? 4 : 0);
        if (score > best) { best = score; landCam = c; }
        if (score >= 24) return c;
      }
      landCam ??= L.clone().addScaledVector(WIND, 14).add(V(0, 8, 0));
      return landCam;
    };
    tl.at(q, 9.6, () => {
      const L = landing(0);
      this.rig.cut(landingCam().clone(), L.clone().addScaledVector(WIND, -6).add(V(0, 4, 0)), 46);
    });
    tl.span(q, 9.6, 10.7, (u) => {
      const L = landing(0);
      const pos = L.clone().addScaledVector(WIND, -22 * (1 - u)).add(V(0, 14 * (1 - u) * (1 - u), 0));
      this.person(avi).standAt(pos, yawOf(WIND));
      this.person(avi).setCanopy(1, Math.max(0, (u - 0.45) / 0.55));
      if (u > 0.45 && this.person(avi).action !== 'flare') this.person(avi).setAction('flare', 0.2);
      this.rig.cut(landingCam().clone(), pos.clone().add(V(0, 0.8, 0)).lerp(L, 0.3), 46);
    });
    tl.at(q, 10.7, () => {
      this.person(avi).setAction('touchdown', 0.08);
      this.stageEnv.sfx('sandScuff');
      divers.slice(1).forEach((id, k) => { this.stand(id, landing(k + 1), yawOf(WIND), 'touchdown'); this.person(id).setCanopy(0.3, 1, 1); });
    });
    tl.span(q, 10.8, 11.5, (u) => {
      const L = landing(0);
      // two recovery steps forward while the canopy settles behind
      this.person(avi).standAt(L.clone().addScaledVector(WIND, 1.1 * u), yawOf(WIND));
      if (u > 0.05 && this.person(avi).action !== 'walk') this.person(avi).setAction('walk', 0.15);
      this.person(avi).setCanopy(1 - u, 1, u);
    });
    tl.at(q, 11.5, () => { this.person(avi).setAction('signal', 0.2); this.person(avi).setCanopy(null); divers.slice(1).forEach((id) => { this.person(id).setCanopy(null); this.person(id).setAction('idle'); }); });
    tl.span(q, 11.4, 12.8, (u) => {
      // the drone pulls back and up away from the landing (over open beach and water, never over the crag), then
      // swings into a slow orbit (about 150 degrees) round the whole atoll
      const L = landing(0);
      const { c, size } = this.atoll();
      const close = landingCam().clone();
      const back = pullBack(close);
      const a0 = Math.atan2(back.z - c.z, back.x - c.x);
      const k = easeInOut(Math.max(0, (u - 0.35) / 0.65));
      const o = this.orbit(c, size * 0.85, size * 0.5, a0 + (isReduced() ? 0 : 2.6) * k);
      const pos = close.lerp(back, easeInOut(Math.min(1, u / 0.4))).lerp(o.pos, k);
      const look = L.clone().add(V(0, 1, 0)).lerp(o.look, easeInOut(Math.min(1, Math.max(0, (u - 0.25) / 0.6))));
      this.rig.cut(pos, look, 46 + 6 * u);
    });
    tl.at(q, 11.8, () => {
      const sb = (this.islands as IslandWorld).sandbarWorld(V());
      this.sea.addRing(sb.x, sb.z);
      this.stageEnv.sfx('tideRush', { gain: 0.6 });
    });
    tl.span(q, 11.8, 12.7, (u) => { this.floodOverride = this.r.pickups.map(() => 0.12 * Math.sin(Math.PI * u)); });
    tl.at(q, 12.8, () => {
      this.floodOverride = null;
      this.env.setClearAir(false);
      this.stageEnv.loop('wind', false);
      // Cut to the rescuer at Base. Same initial state whether played or skipped.
      this.placeAll({ ...this.blankState(), phase: 'brief' });
      this.cutToBase();
    });
    void r;
    return q;
  }

  private blankState(): GameState {
    return { edgeIndex: 0, collectedIds: [], phase: 'plan' } as unknown as GameState;
  }

  private cutToBase(): void {
    const f = this.fireStance(0);
    const g = this.legGeom(0);
    const cam = this.aimPose(0).pos;
    this.rig.cut(cam, f.feet.clone().add(V(0, 1.3, 0)).addScaledVector(g.dir, 1.5), 46);
  }

  // ------------------------------------------------------------------ S06 brief
  briefSeq(): Seq {
    this.mode = 'mission';
    const q = new Seq('brief');
    // Held on the rescuer at Base while the lighthouse says who they are, then a slow lift to the north-up chart
    // view while it gives the goal.
    const tl = new Timeline([{ to: 1, min: 2.4 }, { to: 2, min: 3.4 }], BRIEF_CUES, lineSeconds, 0.3);
    tl.speak(q, (c) => this.stageEnv.say({ speaker: c.speaker, key: c.key }));
    const f = this.fireStance(0);
    const g = this.legGeom(0);
    // start from the clear firing vantage and push gently in on the rescuer
    let start: THREE.Vector3 | null = null;
    const basePose = (k: number) => {
      start ??= this.aimPose(0).pos;
      const chest = f.feet.clone().add(V(0, 1.3, 0));
      const cam = start.clone().lerp(chest, 0.28 * k);
      return { pos: cam, quat: lookQuat(cam, chest.clone().addScaledVector(g.dir, 1.5)), fov: 46 };
    };
    tl.at(q, 0, () => {
      this.placeAll({ ...this.blankState(), phase: 'brief' });
      const p0 = basePose(0);
      this.rig.cut(p0.pos, p0.pos.clone().add(V(0, 0, -1).applyQuaternion(p0.quat)), 46);
      const op = this.person(OPERATOR_ID);
      op.setAction('clip', 0.1);
      op.setClipped(true);
      this.stageEnv.sfx('harnessClick');
    });
    // a slow push in on the rescuer
    tl.span(q, 0, 1, (u) => { const p = basePose(u); this.rig.cut(p.pos, p.pos.clone().add(V(0, 0, -1).applyQuaternion(p.quat)), 46); });
    tl.at(q, 0.2, () => { this.person(OPERATOR_ID).setClipped(false); this.person(OPERATOR_ID).setAction('signal', 0.2); });
    tl.at(q, 0.85, () => this.person(OPERATOR_ID).setAction('idle', 0.3));
    tl.at(q, 1.0, () => {
      // Lift into a north-up view.
      const b = this.r.bounds;
      const span = Math.max(b.maxX - b.minX, b.maxY - b.minY) * METRES_PER_UNIT;
      const h = (span * 0.75) / Math.tan(THREE.MathUtils.degToRad(20));
      this.rig.moveToPose({ pos: V(0, h, 0), quat: lookQuat(V(0, h, 0), V(0, 0, 0)), fov: 40 }, isReduced() ? 0 : tl.real(2) - tl.real(1) - 0.2);
    });
    return q;
  }

  // ------------------------------------------------------------------ S17/S18 transitions
  transitionSeq(index: number, lessonKey: string | null, replay = false): Seq {
    this.mode = 'mission';
    const q = new Seq('transition');
    // The flight over the next atoll while the pilot names it, then one diver landing while the lesson is given.
    const tl = new Timeline([{ to: 1, min: 5 }, { to: 2, min: 3.6 }], transitionCues(index, lessonKey, replay), lineSeconds, 0.3);
    tl.speak(q, (c) => this.stageEnv.say({ speaker: c.speaker, key: c.key }), () => this.stageEnv.sfx('radioChirp'));
    this.dip(q, tl.real(1));
    const divers = this.missionDivers();
    const D = V(1, 0, -0.3).normalize();
    for (const p of this.people.values()) p.setVisible(false);
    this.ropes.clear();
    tl.at(q, 0, () => {
      this.plane.group.visible = true;
      this.planeFly = null;
      this.stageEnv.loop('engine', true, { gain: 0.6 });
    });
    tl.span(q, 0, 1.0, (u) => {
      const P = V().addScaledVector(D, -160 + 320 * u).add(V(0, 120, 30));
      this.plane.group.position.copy(P);
      this.plane.group.lookAt(P.clone().add(D));
      if (index === 2) {
        // Twin Steps: the drone follows two bends up the staircase, then levels off.
        const pts = [0, 1, 2, 3, 4].map((v) => ringWorld(this.r, v));
        const k = Math.min(3.999, u * 4), i = Math.floor(k);
        const at = pts[i].clone().lerp(pts[i + 1], k - i);
        this.rig.cut(at.clone().add(V(-40, 70 - 20 * u, 70)), at.clone().add(V(10, 0, -20)), 50);
      } else {
        // a slow drone orbit (about 120 degrees) over the next atoll
        const { c, size } = this.atoll();
        const o = this.orbit(c, size * 0.95, size * 0.55, 2.2 + 2.1 * easeInOut(u));
        this.rig.cut(o.pos, o.look, 50);
      }
    });
    tl.at(q, 1.0, () => {
      this.stageEnv.loop('engine', false);
      this.plane.group.visible = false;
      const L = (this.islands as IslandWorld).sandLanding(0);
      this.stand(divers[0], L.clone().addScaledVector(WIND, -5).add(V(0, 3, 0)), yawOf(WIND), 'flare');
      this.person(divers[0]).setCanopy(1, 0.8);
      this.rig.cut(L.clone().addScaledVector(V(-WIND.z, 0, WIND.x), 10).add(V(0, 2, 0)), L.clone().add(V(0, 2, 0)), 46);
    });
    tl.span(q, 1.0, 1.6, (u) => {
      const L = (this.islands as IslandWorld).sandLanding(0);
      this.person(divers[0]).standAt(L.clone().addScaledVector(WIND, -5 * (1 - u)).add(V(0, 3 * (1 - u) * (1 - u), 0)), yawOf(WIND));
    });
    tl.at(q, 1.6, () => { this.person(divers[0]).setAction('touchdown'); this.person(divers[0]).setCanopy(null); this.stageEnv.sfx('sandScuff'); });
    tl.at(q, 2.0, () => this.placeAll({ ...this.blankState(), phase: 'survey' }));
    return q;
  }

  // ------------------------------------------------------------------ S19 finale
  finaleSeq(): Seq {
    this.mode = 'mission';
    const q = new Seq('finale');
    const isl = this.islands as IslandWorld;
    // The beacons light up on the rescuer, then a long rise over the terrace as the plane banks across the sunset.
    const tl = new Timeline([{ to: 0.9, min: 2.4 }, { to: 4, min: 12 }], FINALE_CUES, lineSeconds, 0.6);
    tl.speak(q, (c) => this.stageEnv.say({ speaker: c.speaker, key: c.key }));
    tl.at(q, 0, () => {
      this.finaleCrowd = true;
      this.dayOverride = 1.35;
      this.ropes.hideGold();
      for (const p of this.people.values()) p.setVisible(false);
      const spots = isl.terraceSpots();
      const hook = isl.hookWorld(V());
      allDiverIds().forEach((id, k) => {
        const spot = spots[(k + 1) % spots.length];
        this.stand(id, spot, yawOf(V().subVectors(hook, spot).setY(0)), 'cheer');
      });
      const opSpot = hook.clone().setY(spots[0].y).add(V(0.8, 0, 0.8));
      this.stand(OPERATOR_ID, opSpot, yawOf(V().subVectors(hook, opSpot).setY(0)), 'hangUp');
      this.person(OPERATOR_ID).setClipped(true);
      this.rig.cut(opSpot.clone().add(V(4, 2.2, 5)), opSpot.clone().add(V(0, 1.6, 0)), 46);
      this.plane.group.visible = true;
    });
    tl.at(q, 0.9, () => { this.person(OPERATOR_ID).setClipped(false); this.person(OPERATOR_ID).setAction('cheer'); });
    [0.6, 1.2, 1.8].forEach((t, i) => tl.at(q, t, () => this.stageEnv.sfx('beacon', { rate: [1, 1.26, 1.5][i] })));
    tl.span(q, 0.5, 2.2, (u) => isl.setBeacons(u));
    tl.at(q, 1.6, () => this.stageEnv.sfx('resolution'));
    tl.span(q, 0.2, 4, (u) => {
      const spots = isl.terraceSpots();
      const c = spots[0];
      // from the rescuer, a slow rise into one full 360-degree drone orbit round the lighthouse terrace
      const k = easeInOut(u);
      const o = this.orbit(c, 6.4 + 70 * k, 2.2 + 46 * k, Math.atan2(5, 4) + (isReduced() ? 0 : Math.PI * 2 * k), 1.4 + 6 * k);
      this.rig.cut(o.pos, o.look, 46 + 8 * u);
      const P = c.clone().add(V(-220 + 440 * u, 90 + 10 * Math.sin(u * 3), -260));
      this.plane.group.position.copy(P);
      this.plane.group.lookAt(P.clone().add(V(1, 0, 0)));
      this.plane.group.rotateZ(-0.45); // banking across the sunset
      this.plane.update(0.016);
    });
    tl.at(q, 4, () => undefined);
    return q;
  }

  // ------------------------------------------------------------------ S08/S09 chart framing
  surveyView(rect: DOMRect | null, instant: boolean): Seq {
    this.mode = 'mission';
    const q = new Seq('survey');
    if (!rect || !this.chart || !this.route) return q;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const f = this.rig.orthoFor(this.r, rect, this.chart.mapping, W, H);
    this.targetMark.visible = false;
    this.rig.toChart(f, instant || isReduced() ? 0 : 1.4);
    return q;
  }

  // ------------------------------------------------------------------ S10 aim
  aimSeq(st: Readonly<GameState>): Seq {
    this.mode = 'mission';
    const q = new Seq('aim');
    const edge = st.edgeIndex;
    const g = this.legGeom(edge);
    const f = this.fireStance(edge);
    const op = this.person(OPERATOR_ID);
    const wasOrtho = this.rig.isOrtho;
    q.at(0, () => {
      // The lead rescuer carries the launcher to the firing spot and aligns it with the next post.
      if (op.root.visible && op.root.position.distanceTo(f.feet) < 6) this.walkTo(OPERATOR_ID, f.feet, f.yaw, 0.45, 'aim');
      else this.stand(OPERATOR_ID, f.feet, f.yaw, 'aim');
      op.setLauncher(true);
      this.updateTargetMark(st);
      const pose = this.aimPose(edge);
      if (wasOrtho) this.rig.leaveOrtho();
      this.rig.moveToPose(pose, isReduced() ? 0 : 0.9);
      this.stageEnv.sfx('spoolWind', { gain: 0.5 });
    });
    q.at(isReduced() ? 0.12 : 0.95, () => { this.rig.settle(); op.setAction('aim'); });
    void g;
    return q;
  }

  /**
   * Three-quarter side view of the rescuer firing: the people are drawn side-on, so the camera stands off to the
   * side of the line, a little behind, and looks ahead along it. The rescuer sits in one third of the frame, the line
   * runs across and away to the next anchor, which stays in the picture. Vantages are tried on both sides at a few
   * distances; the first with nothing (rock, palms, rails) between the lens and the rescuer, the line ahead and the
   * next anchor wins.
   */
  private aimPose(edge: number) {
    const g = this.legGeom(edge);
    const f = this.fireStance(edge);
    const chest = f.feet.clone().add(V(0, 1.2, 0));
    // look just ahead of the rescuer: they sit about a third in, the line leads the eye across and away
    const look = f.feet.clone().addScaledVector(g.dir, 4.5).add(V(0, 1.0, 0));
    const ahead = cablePoint(g.A, g.B, g.sag, Math.min(0.5, 14 / g.span));
    const far = g.B.clone().add(V(0, -0.5, 0));
    const tries: [number, number, number][] = [[4.5, 8, 2.6], [6, 10, 3.6], [3, 11.5, 4.4], [8, 12, 6], [2, 14, 7.5]];
    const at = (sgn: number, [back, across, up]: [number, number, number]) =>
      f.feet.clone().addScaledVector(g.dir, -back).addScaledVector(g.side, sgn * across).add(V(0, up, 0));
    // prefer the side the previous leg is not on, so the arrival line doesn't cross the frame
    const prev = this.r.edges[(edge - 1 + this.r.edges.length) % this.r.edges.length];
    const pg = this.legGeom(prev.index);
    const first = pg.dir.dot(g.side) > 0 ? 1 : -1;
    let pos: THREE.Vector3 | null = null;
    for (const t of tries) {
      for (const sgn of [first, -first]) {
        const p = at(sgn, t);
        if (this.clearView(p, chest) && this.clearView(p, ahead) && this.clearView(p, far)) { pos = p; break; }
      }
      if (pos) break;
    }
    pos ??= at(first, tries[tries.length - 1]);
    return { pos, quat: lookQuat(pos, look), fov: 52 };
  }

  private ray = new THREE.Raycaster();

  /** True when nothing of the island scenery stands between two points. */
  private clearView(a: THREE.Vector3, b: THREE.Vector3): boolean {
    if (!this.islands) return true;
    const d = V().subVectors(b, a);
    const len = d.length();
    this.ray.set(a, d.divideScalar(len));
    this.ray.far = Math.max(0, len - 0.5);
    this.ray.camera = this.rig.active; // sprites in the group need a camera to raycast
    return this.ray.intersectObject(this.islands.group, true).length === 0;
  }

  // ------------------------------------------------------------------ S11 rope flight
  flightSeq(st: Readonly<GameState>, shot: ShotPlan, latch: () => void, failed: () => void): Seq {
    const q = new Seq('flight');
    const g = this.legGeom(shot.edgeIndex);
    const op = this.person(OPERATOR_ID);
    const muzzle = V();
    const dur = Math.max(0.25, flightSeconds(g.span) * Math.max(0.25, shot.tipFraction));
    const reduced = isReduced();
    q.at(0, () => {
      op.setAction('fire', 0.06);
      op.muzzleWorld(muzzle);
      this.rig.settle();
      if (shot.outcome === 'empty') this.stageEnv.sfx('emptyTicks');
      else { this.stageEnv.sfx('airRelease'); if (!reduced) this.rig.addShake(0.35); }
    });
    if (shot.outcome === 'empty') {
      q.span(0, 0.5, (u) => op.setSpool(u * 9));
      q.at(0.7, () => failed());
      return q;
    }
    // Reel ticks spaced by line speed.
    const ticks = Math.max(4, Math.round(dur / 0.06));
    for (let i = 1; i < ticks; i++) q.at((dur * i) / ticks, () => this.stageEnv.sfx('reelTick', { gain: 0.6 }));
    const arc = Math.min(6, g.span * 0.04);
    q.span(0, dur, (u) => {
      op.muzzleWorld(muzzle);
      this.ropes.setLive(muzzle, g.A, g.B, u * shot.tipFraction, arc * (1 - u * 0.6));
      op.setSpool(u * 40);
    });
    if (shot.outcome === 'ok') {
      q.at(dur, () => {
        this.stageEnv.sfx('latchClick');
        // Seat the line in the departure anchor; the span is now pinned and taut.
        this.ropes.hideLive();
        this.ropes.pin({ a: g.A, b: g.B, sag: g.sag });
        const mid = cablePoint(g.A, g.B, g.sag, 0.5).add(V(0, 1.2, 0));
        this.label(String(g.e.length), mid, 1.8);
      });
      q.at(dur + 0.25, () => latch());
      return q;
    }
    if (shot.outcome === 'short') {
      const tip = V();
      q.at(dur, () => {
        this.stageEnv.sfx('shortStop');
        tip.copy(this.ropes.hook.position);
      });
      q.span(dur + 0.15, dur + 0.65, (u) => {
        op.muzzleWorld(muzzle);
        this.ropes.setShort(muzzle, tip, u, 0);
      }, easeOut);
      q.at(dur + 0.6, () => {
        const h = this.ropes.hook.position;
        this.sea.addRing(h.x, h.z);
        this.stageEnv.sfx('splashRing');
        // Ease back to show the gap.
        const p = this.rig.pose.pos.clone().addScaledVector(g.dir, -7).add(V(0, 4, 0));
        this.rig.moveTo(p, cablePoint(g.A, g.B, g.sag, shot.tipFraction * 0.8), reduced ? 0 : 0.9, 46);
      });
      q.at(dur + 0.7, () => failed());
      return q;
    }
    // slack
    q.at(dur, () => this.stageEnv.sfx('latchClick', { gain: 0.5 }));
    q.span(dur + 0.1, dur + 0.75, (u) => {
      op.muzzleWorld(muzzle);
      this.ropes.setSlack(muzzle, g.B, u, shot.excess * 10);
    }, easeOut);
    q.at(dur + 0.7, () => {
      const p = g.B.clone().addScaledVector(g.dir, -2.5);
      this.sea.addRing(p.x, p.z);
      this.stageEnv.sfx('slackSplash');
    });
    q.at(dur + 0.85, () => failed());
    void st;
    return q;
  }

  // ------------------------------------------------------------------ S12 rope slide
  slideSeq(st: Readonly<GameState>, shot: ShotPlan, riders: string[], joiner: string | null): Seq {
    const q = new Seq('slide');
    const g = this.legGeom(shot.edgeIndex);
    const plan: RidePlan = planRide(g.span, riders, joiner);
    const pre = 0.45;
    const reduced = isReduced();
    const arrival = landingSpots(this.r, g.e.to);
    const clipFeet = this.clipFeet(shot.edgeIndex);
    const arriveFeet = this.arriveFeet(shot.edgeIndex);
    const lead = plan.riders[0];
    const final = shot.final;
    // The waiting diver keeps the far spot clear of the landing.
    const joinerSpot = arrival[5];
    if (joiner) this.walkTo(joiner, joinerSpot, g.yaw + Math.PI, 0.3, 'waveBig');
    this.targetMark.visible = false;

    const axleAt = (slot: RidePlan['riders'][number], t: number) => {
      const d = riderDistance(plan, slot, t) / plan.span;
      return cablePoint(g.A, g.B, g.sag, g.u0 + (g.u1 - g.u0) * d);
    };

    plan.riders.forEach((slot, k) => {
      const id = slot.id;
      const p = this.person(id);
      // Walk to the clip point just before your turn (the next rider waits on the platform).
      q.at(Math.max(0, pre + slot.clip - 0.5), () => this.walkTo(id, clipFeet, g.yaw, Math.min(0.5, pre + slot.clip), 'idle'));
      q.at(pre + slot.clip, () => {
        this.stand(id, clipFeet, g.yaw, 'clip');
        p.setClipped(true);
        if (id === OPERATOR_ID) p.setLauncher(false);
        this.stageEnv.sfx('harnessClick', { gain: k === 0 ? 1 : 0.5 });
      });
      q.at(pre + slot.depart, () => {
        this.riding.add(id);
        p.setAction('hang', 0.12);
        this.swing.set(id, { a: 0, v: 0, lastS: 0, lastV: 0 });
      });
      q.span(pre + slot.depart, pre + slot.arrive, (_u, dt) => {
        const t = q.t - pre;
        const axle = axleAt(slot, t);
        const s = riderDistance(plan, slot, t);
        const sw = this.swing.get(id) as Swing;
        // Damped swing driven by acceleration: back at launch, forward when braking.
        if (dt > 0) {
          const v = (s - sw.lastS) / dt;
          const a = (v - sw.lastV) / dt;
          sw.lastS = s; sw.lastV = v;
          const target = THREE.MathUtils.clamp(Math.atan2(a, 9.81), -0.35, 0.35);
          sw.v += (-(sw.a - target) * 30 - sw.v * 5.5) * dt;
          sw.a += sw.v * dt;
        }
        const tangent = cableTangent(g.A, g.B, g.sag, 0.5);
        p.hangFrom(axle, g.yaw, reduced ? 0 : sw.a);
        p.setWheelSpin(s / p.wheelRadius);
        const frac = s / plan.span;
        if (frac > 0.8 && p.action === 'hang') { p.setAction('brake', 0.2); if (k === 0 || k === plan.riders.length - 1) this.stageEnv.sfx('brake', { gain: 0.6 }); }
        if (k === 0 || id === this.camRider) {
          const speedMs = Math.abs(sw.lastV);
          this.stageEnv.loop('pulley', true, { gain: Math.min(1, speedMs / 8), rate: Math.min(1.5, speedMs / 10) });
        }
        void tangent;
      });
      q.at(pre + slot.arrive, () => {
        this.riding.delete(id);
        this.stand(id, arriveFeet, g.yaw, 'land');
        p.setClipped(true);
        this.stageEnv.sfx('boot', { gain: k === 0 ? 1 : 0.6 });
        if (k === plan.riders.length - 1) this.stageEnv.loop('pulley', false);
      });
      q.at(pre + slot.unclipped, () => {
        p.setClipped(false);
        p.setAction('stepOff', 0.1);
      });
      // Clear the landing into a marked standing spot.
      q.at(pre + slot.unclipped + 0.05, () => this.walkTo(id, arrival[Math.min(k, 4)], g.yaw, CLEAR_S, final ? 'cheer' : 'idle'));
    });

    // Camera: three-quarter behind the lead rider, wider to reveal followers, a side-on look on long spans, then a
    // steady receiving view as boots touch. The camera never crosses the line of travel.
    this.camRider = lead.id;
    // Pick the side and height that keep the riders in clear view along the whole span (no rock, palms or rails
    // between the lens and the rider at any sampled point), then follow on that side only.
    const followers = plan.riders.length > 1;
    let sgn = 1, lift = 0;
    {
      let best = -1;
      for (const [sg, lf] of [[1, 0], [-1, 0], [1, 2.5], [-1, 2.5], [1, 5], [-1, 5]] as [number, number][]) {
        let score = 0;
        for (const fr of [0.03, 0.2, 0.4, 0.6, 0.8, 0.95]) {
          const axle = cablePoint(g.A, g.B, g.sag, g.u0 + (g.u1 - g.u0) * fr);
          const wide = followers ? THREE.MathUtils.smoothstep(fr, 0.4, 0.75) : 0;
          const cam = axle.clone().addScaledVector(g.dir, -(6.5 + 6 * wide)).addScaledVector(g.side, sg * (4 + 3.5 * wide)).add(V(0, 1 + lf + 2.2 * wide, 0));
          if (this.clearView(cam, axle.clone().add(V(0, -1.2, 0)))) score++;
        }
        if (score > best) { best = score; sgn = sg; lift = lf; }
        if (score === 6) break;
      }
    }
    const behind = (axle: THREE.Vector3, wide: number) => {
      const pos = axle.clone().addScaledVector(g.dir, -(6.5 + 6 * wide)).addScaledVector(g.side, sgn * (4 + 3.5 * wide)).add(V(0, 1 + lift + 2.2 * wide, 0));
      const look = axle.clone().addScaledVector(g.dir, 9).add(V(0, -1.6, 0));
      return { pos, quat: lookQuat(pos, look), fov: 46 + 4 * wide };
    };
    const startPose = behind(cablePoint(g.A, g.B, g.sag, g.u0), 0);
    q.at(0, () => this.rig.moveToPose(startPose, reduced ? 0 : 0.6));
    const sideOn = g.span > 120 && !reduced;
    const receiveAt = pre + lead.arrive - 0.35;
    q.at(pre + lead.depart, () => {
      this.rig.setFollow(() => {
        const t = q.t - pre;
        const axle = axleAt(lead, t);
        const frac = riderDistance(plan, lead, t) / plan.span;
        const wide = followers ? THREE.MathUtils.smoothstep(frac, 0.4, 0.75) : 0;
        return behind(axle, wide);
      }, reduced ? 50 : 4.5);
    });
    if (sideOn) {
      const t0 = pre + lead.depart + plan.rideTime * 0.32, t1 = pre + lead.depart + plan.rideTime * 0.55;
      q.at(t0, () => {
        const mid = cablePoint(g.A, g.B, g.sag, 0.5);
        const pos = mid.clone().addScaledVector(g.side, sgn * g.span * 0.62).add(V(0, 6, 0));
        this.rig.moveTo(pos, mid.clone().add(V(0, -2, 0)), 1.1, 44);
      });
      q.at(t1, () => {
        this.rig.setFollow(() => {
          const axle = axleAt(lead, q.t - pre);
          return behind(axle, followers ? 0.8 : 0);
        }, 3.5);
      });
    }
    q.at(receiveAt, () => {
      // a steady view on the arrival ledge, from whichever side is clear
      const B = g.B;
      const look = B.clone().addScaledVector(g.dir, -10).setY(DECK_H + 1.2);
      let pos = B.clone().addScaledVector(g.dir, 2.5).addScaledVector(g.side, sgn * 4.2).setY(DECK_H + 2.1);
      for (const [fw, sd, up] of [[2.5, 4.2, 2.1], [2.5, -4.2, 2.1], [4, 6, 3.5], [4, -6, 3.5], [6, 3, 5], [6, -3, 5]] as [number, number, number][]) {
        const c = B.clone().addScaledVector(g.dir, fw).addScaledVector(g.side, sgn * sd).setY(DECK_H + up);
        if (this.clearView(c, B.clone().setY(DECK_H + 1)) && this.clearView(c, look)) { pos = c; break; }
      }
      this.rig.moveTo(pos, look, reduced ? 0 : 0.8, 50);
    });
    if (joiner && plan.joinAt !== null) {
      q.at(pre + plan.joinAt, () => {
        // The waiting diver greets the team and clips in.
        const opP = this.person(OPERATOR_ID).root.position;
        this.walkTo(joiner, opP.clone().addScaledVector(g.side, 1.1), yawOf(V().subVectors(opP, joinerSpot).setY(0)), 0.4, 'greet');
        this.person(OPERATOR_ID).setAction('greet', 0.15);
        this.stageEnv.say({ speaker: null, who: joiner, key: joinKey(joiner) });
        this.burst('★', this.headOf(joiner), 'good', 1.3);
      });
      this.react(q, joiner, pre + plan.joinAt + 0.05, 'hop');
      q.at(pre + plan.total, () => {
        this.person(joiner).setAction('idle', 0.3);
        this.person(OPERATOR_ID).setAction('idle', 0.3);
      });
    }
    q.at(pre + plan.total + 0.05, () => {
      this.rig.setFollow(null);
      this.stageEnv.loop('pulley', false);
    });
    void st;
    return q;
  }

  private camRider = OPERATOR_ID;

  // ------------------------------------------------------------------ S14 and S13
  /**
   * Cartoon squash and stretch on a person (transform only, a pure function of sequence time): 'oops' is a startled
   * squash then stretch with a wobble, 'hop' a little jump, 'slump' a sag. Ends exactly at rest.
   */
  private react(q: Seq, id: string, t0: number, kind: 'oops' | 'hop' | 'slump'): void {
    if (isReduced()) return;
    const p = this.person(id);
    const base = { y: 0, set: false };
    const dur = kind === 'slump' ? 1.1 : 0.9;
    q.span(t0, t0 + dur, (u) => {
      const t = u * dur;
      if (!base.set) { base.y = p.root.position.y; base.set = true; }
      let sy = 1, sx = 1, hop = 0;
      if (kind === 'oops') {
        if (t < 0.12) { const k = t / 0.12; sy = 1 - 0.22 * k; sx = 1 + 0.16 * k; }
        else { const k = t - 0.12; const w = Math.exp(-k * 5) * Math.cos(k * 18); sy = 1 + 0.2 * w; sx = 1 - 0.12 * w; hop = Math.max(0, Math.sin(Math.min(1, k / 0.35) * Math.PI)) * 0.35; }
      } else if (kind === 'hop') {
        const k = (t % 0.45) / 0.45;
        hop = Math.sin(k * Math.PI) * 0.45 * (t < 0.9 ? 1 : 0);
        sy = 1 + 0.12 * Math.sin(k * Math.PI * 2); sx = 2 - sy;
      } else {
        const k = Math.min(1, t / 0.4);
        sy = 1 - 0.1 * Math.sin(k * Math.PI / 2) * (u < 1 ? 1 : 0); sx = 1 + 0.06 * (1 - sy) / 0.1 * (u < 1 ? 1 : 0);
      }
      if (u >= 1) { sy = 1; sx = 1; hop = 0; }
      p.root.scale.set(sx, sy, sx);
      p.root.position.y = base.y + hop;
    });
  }

  /** Above a person's head, for bursts. */
  private headOf(id: string): THREE.Vector3 {
    return this.person(id).root.position.clone().add(V(0, 2.3, 0));
  }

  shotFailSeq(st: Readonly<GameState>, shot: ShotPlan): Seq {
    const q = new Seq('shotFail');
    // Everyone stays clipped safely on the current ledge; the miss gets a comic beat before the chart explains it:
    // the rescuer startles, the waiting diver waves frantically (short) or shrugs at the slack (too long).
    const g = this.legGeom(shot.edgeIndex);
    const to = this.r.posts[g.e.to];
    const waiting = to.kind === 'diver' && to.name && !st.collectedIds.includes(to.name) ? to.name : null;
    // The rescuer's pose says what went wrong: oops (short), facepalm (slack, too much rope), shrug (empty reel).
    const opPose: ActionName = shot.outcome === 'slack' ? 'facepalm' : shot.outcome === 'empty' ? 'shrug' : 'oops';
    q.at(0, () => {
      this.stageEnv.sfx(shot.outcome === 'slack' ? 'boing' : 'wahWah');
      this.person(OPERATOR_ID).setAction(opPose, 0.08);
      this.burst(shot.outcome === 'empty' ? '…?' : '?!', this.headOf(OPERATOR_ID));
    });
    this.react(q, OPERATOR_ID, 0.02, 'oops');
    // The team clipped in behind them sag or fidget, each a beat apart.
    st.collectedIds.forEach((id, k) => {
      q.at(0.25 + k * 0.08, () => this.person(id).setAction(k % 2 ? 'nervous' : 'slump', 0.15));
      this.react(q, id, 0.25 + k * 0.08, 'slump');
    });
    if (waiting) {
      q.at(0.35, () => { this.person(waiting).setAction('frantic', 0.12); this.burst('!!', this.headOf(waiting)); });
      this.react(q, waiting, 0.35, 'hop');
    }
    q.at(1.8, () => undefined);
    return q;
  }

  tideFailSeq(st: Readonly<GameState>, failure: Failure): Seq {
    const q = new Seq('tide');
    const isl = this.islands as IslandWorld;
    const reduced = isReduced();
    if (failure.kind === 'tideBase') {
      const B = ringWorld(this.r, 0);
      q.at(0, () => {
        this.rig.cut(B.clone().add(V(14, 6, 18)), B.clone().setY(DECK_H + 1), 50);
      });
      q.span(0.2, 1.4, (u) => isl.setGateShut(u), easeOut);
      q.at(2.2, () => undefined);
      return q;
    }
    const pk = this.r.pickups.find((p) => p.name === failure.name);
    if (!pk) return q.at(0.5, () => undefined);
    const land = isl.sandLanding(pk.pickup as number);
    const post = ringWorld(this.r, pk.index);
    const start = this.r.pickups.map((p) => Math.min(1, st.elapsedActive / (p.deadline as number)));
    q.at(0, () => {
      const mid = land.clone().lerp(post, 0.5);
      const out = outwardWorld(this.r, pk.index);
      this.rig.cut(mid.clone().addScaledVector(out, 34).add(V(0, 16, 0)).addScaledVector(V(-out.z, 0, out.x), 18), mid.clone().setY(4), 50);
      // The diver stays secure in a harness on the high anchor post.
      const diver = this.person(failure.name as string);
      diver.setClipped(true);
      diver.setAction('frantic', 0.15);
      this.sea.addRing(land.x, land.z);
    });
    q.at(0.5, () => this.burst('!!', this.headOf(failure.name as string)));
    this.react(q, failure.name as string, 0.5, 'hop');
    q.span(0.2, reduced ? 0.3 : 1.8, (u) => {
      const f = start.slice();
      f[pk.pickup as number] = THREE.MathUtils.lerp(start[pk.pickup as number], 1.05, u);
      this.floodOverride = f;
    });
    q.at(2.4, () => { this.floodOverride = null; });
    return q;
  }

  // ------------------------------------------------------------------ S16 safe return
  successSeq(st: Readonly<GameState>): Seq {
    const q = new Seq('success');
    const r = this.r;
    const B = ringWorld(r, 0);
    const reduced = isReduced();
    const spans = r.edges.map((e) => {
      const a = ringWorld(r, e.from), b = ringWorld(r, e.to);
      return { a, b, sag: spanSag(a.distanceTo(b)) };
    });
    const startPos = this.rig.pose.pos.clone();
    const bb = r.bounds;
    const size = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) * METRES_PER_UNIT;
    const endPos = B.clone().multiplyScalar(0.4).add(V(0, size * 0.95, size * 0.75));
    q.at(0, () => this.stageEnv.loop('pulley', false));
    // Everyone home: the team celebrates on the terrace, each in their own way, a beat apart.
    const party: ActionName[] = ['victory', 'laugh', 'thumbsUp', 'victory', 'cheer'];
    [OPERATOR_ID, ...st.collectedIds].forEach((id, k) => {
      q.at(0.1 + k * 0.12, () => this.person(id).setAction(id === OPERATOR_ID ? 'victory' : party[k % party.length], 0.1));
      this.react(q, id, 0.1 + k * 0.12, 'hop');
    });
    // Crane up from Base into a slow half orbit round the atoll while a gold line traces the completed loop and
    // the empty islands sink at sunset; the orbit ends where the chart view takes over.
    const { c } = this.atoll();
    const a1 = Math.atan2(endPos.z - c.z, endPos.x - c.x);
    const R = Math.hypot(endPos.x - c.x, endPos.z - c.z), H = endPos.y;
    const dur = reduced ? 0.01 : 6;
    q.span(0, dur, (u) => {
      const o = this.orbit(c, R, H, a1 - Math.PI * (1 - easeInOut(u)));
      const up = easeInOut(Math.min(1, u / 0.25));
      this.rig.cut(startPos.clone().lerp(o.pos, up), B.clone().lerp(o.look, up), 50);
      this.dayOverride = 1 + 0.3 * Math.min(1, u * 3);
      this.floodOverride = r.pickups.map(() => 0.7 + 0.35 * Math.min(1, u * 3));
    });
    q.span(0, reduced ? 0.01 : 3, (u) => {
      const k = u * spans.length;
      spans.forEach((s, i) => this.ropes.goldSpan(i, s, THREE.MathUtils.clamp(k - i, 0, 1)));
    });
    q.at(dur + 0.2, () => undefined);
    return q;
  }

  // ------------------------------------------------------------------ resets
  resetAttempt(st: Readonly<GameState>): void {
    if (!this.route) return;
    this.mode = 'mission';
    this.clearLabels();
    this.ropes.clear();
    this.ropes.hideGold();
    this.dayOverride = null;
    this.floodOverride = null;
    this.planeFly = null;
    this.plane.group.visible = false;
    this.islands?.setGateShut(0);
    this.islands?.setBeacons(0);
    this.env.setCloudLayer(false);
    this.env.setClearAir(false);
    this.finaleCrowd = false;
    this.placeAll({ ...st, edgeIndex: 0, collectedIds: [], phase: st.phase } as GameState);
  }

  restoreProgress(st: Readonly<GameState>): void {
    if (!this.route) return;
    this.mode = 'mission';
    this.ropes.clear();
    for (let i = 0; i < st.edgeIndex; i++) {
      const g = this.legGeom(i);
      this.ropes.pin({ a: g.A, b: g.B, sag: g.sag });
    }
    this.placeAll(st);
  }

  // ------------------------------------------------------------------ context loss
  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
    this.onContext?.(true);
  };

  private onRestored = () => {
    this.lost = false;
    this.resize();
    this.onContext?.(false);
  };

  debugLoseContext(): void {
    this.renderer.forceContextLoss();
    setTimeout(() => this.renderer.forceContextRestore(), 800);
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.clearLabels();
    for (const p of this.people.values()) p.dispose();
    this.kit?.dispose();
    this.plane?.dispose();
    this.islands?.dispose();
    this.sea?.dispose();
    this.env?.dispose();
    this.ropes.dispose();
    this.renderer.dispose();
    void this.finaleCrowd;
  }
}
