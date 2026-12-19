// The crew as comic 3D-render sprites in the 3D world. Frames come from Figma AI sprite sheets, packed per
// character by tools/sprites/build_atlas.py. Each person is a camera-facing card that picks a side, front or back
// view from where the camera is, mirrors to face the way they move, animates by frame and casts a sun-facing
// shadow. The parts that touch the world stay 3D: the pulley trolley on the cable, its straps to the hands and the
// canopy. The public API matches the 3D Person it replaces, so the world drives both the same way.

import * as THREE from 'three';
import atlasData from '../data/crew-atlas.json';
import type { CrewLook } from '../game/crew';
import { Canopy } from './canopy';
import { HANG_H } from './layout';

export type ActionName =
  | 'idle' | 'wave' | 'waveBig' | 'signal' | 'aim' | 'fire' | 'clip' | 'hang' | 'brake' | 'land' | 'stepOff'
  | 'greet' | 'cheer' | 'walk' | 'skydive' | 'canopy' | 'flare' | 'touchdown' | 'crouchExit' | 'hangUp'
  // Comic reactions (one shot, then the pose holds until the next action).
  | 'oops' | 'facepalm' | 'shrug' | 'nervous' | 'surprised' | 'dizzy' | 'frantic' | 'thumbsUp' | 'laugh' | 'slump'
  | 'point' | 'victory';

/** The comic reactions, for feedback on a wrong answer, a near miss or a win. */
export const REACTIONS = ['oops', 'facepalm', 'shrug', 'nervous', 'surprised', 'dizzy', 'frantic', 'thumbsUp', 'laugh', 'slump', 'point', 'victory'] as const;

type P2 = [number, number];
interface Frame { x: number; y: number; w: number; h: number; feet: P2; head: P2; shoulder: P2; hands?: [P2, P2]; grip?: P2; muzzle?: P2 }
interface CharAtlas { size: [number, number]; file: string; ppm?: number; frames: Record<string, Frame> }
const ATLAS = atlasData as unknown as { ppm: number; fallback: string; chars: Record<string, CharAtlas> };

type View = 'side' | 'front' | 'back';
/** Frame lists per view (side frames face screen-right). A "*" suffix mirrors that frame. jump = one hop of that
 * height (m) as the clip starts; shake = a roll wobble (rad) while a one-shot clip plays. */
interface Clip {
  side: string[]; front?: string[]; back?: string[]; fps?: number; bob?: number; hop?: number; breathe?: boolean;
  jump?: number; shake?: number; shakeHz?: number;
}

const CLIPS: Record<ActionName, Clip> = {
  idle: { side: ['idle'], front: ['f_idle'], back: ['b_idle'], breathe: true },
  wave: { side: ['wave', 'idle'], front: ['f_wave', 'f_idle'], back: ['b_idle'], fps: 3 },
  waveBig: { side: ['cheer', 'wave'], front: ['f_cheer', 'f_wave'], back: ['b_idle'], fps: 3.2, hop: 0.05 },
  signal: { side: ['signal'], front: ['f_wave'], breathe: true },
  aim: { side: ['aim'], breathe: true },
  fire: { side: ['fire', 'fire', 'aim', 'aim', 'aim', 'aim'], fps: 10 },
  clip: { side: ['reach'], front: ['f_hang'], back: ['b_hang'] },
  hang: { side: ['hang'], front: ['f_hang'], back: ['b_hang'] },
  brake: { side: ['brake'], front: ['f_hang'], back: ['b_hang'] },
  land: { side: ['reach'], front: ['f_hang'], back: ['b_hang'] },
  stepOff: { side: ['stepOff'], front: ['f_hang'], back: ['b_hang'] },
  greet: { side: ['greet'], front: ['f_wave'], breathe: true },
  cheer: { side: ['cheer'], front: ['f_cheer'], back: ['b_idle'], hop: 0.07 },
  walk: { side: ['walk1', 'walk2', 'walk3', 'walk2'], front: ['f_idle'], back: ['b_walk', 'b_walk*'], fps: 7, bob: 0.035 },
  skydive: { side: ['skydive'] },
  canopy: { side: ['canopy'], back: ['b_canopy'] },
  flare: { side: ['flare'], back: ['b_canopy'] },
  touchdown: { side: ['land'] },
  crouchExit: { side: ['crouch'], breathe: true },
  hangUp: { side: ['hangUp'], front: ['f_hang'], back: ['b_hang'] },
  oops: { side: ['oops'], jump: 0.12, breathe: true },
  facepalm: { side: ['facepalm'], breathe: true },
  shrug: { side: ['shrug'], jump: 0.04, breathe: true },
  nervous: { side: ['nervous'], shake: 0.035, shakeHz: 7, breathe: true },
  surprised: { side: ['surprised'], jump: 0.35 },
  dizzy: { side: ['dizzy'], shake: 0.13, shakeHz: 1.6 },
  frantic: { side: ['frantic'], hop: 0.06, shake: 0.06, shakeHz: 6 },
  thumbsUp: { side: ['thumbsUp'], jump: 0.08, breathe: true },
  laugh: { side: ['laugh'], shake: 0.045, shakeHz: 8, breathe: true },
  slump: { side: ['slump'], breathe: true },
  point: { side: ['point'], breathe: true },
  victory: { side: ['victory'], jump: 0.45 },
};

const ONE_SHOT: Partial<Record<ActionName, number>> = {
  fire: 0.6, clip: 0.28, land: 0.5, stepOff: 1.0, touchdown: 0.8, greet: 1.4, hangUp: 1.3,
  oops: 1.3, facepalm: 1.6, shrug: 1.4, nervous: 1.6, surprised: 1.2, dizzy: 1.8, frantic: 1.6, thumbsUp: 1.4,
  laugh: 1.6, slump: 1.8, point: 1.4, victory: 1.4,
};
/** How long a clip's starting jump takes, s. */
const JUMP_T = 0.45;
/** Hands under the pulley: just below its carabiner, so the fists visibly hold the trolley's straps. */
const GRIP_DROP = 0.24;
const AFTER: Partial<Record<ActionName, ActionName>> = { fire: 'aim', touchdown: 'idle', stepOff: 'idle', greet: 'idle', hangUp: 'idle' };
const BUILD_HEIGHT: Record<string, number> = { a: 1.05, b: 1, c: 0.93 };

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

declare global {
  interface Window { LLR_SPRITES?: Record<string, string> }
}

/** Opened from disk, image files cannot be uploaded to WebGL, so the atlases come from a data-URI script. */
function loadSpriteScript(): Promise<void> {
  if (location.protocol !== 'file:' || window.LLR_SPRITES) return Promise.resolve();
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'js/data/crew-sprites.js';
    s.onload = () => resolve();
    s.onerror = () => resolve();
    document.head.appendChild(s);
  });
}

// ------------------------------------------------------------------ shared kit
export class SpriteKit {
  /** The camera the cards face this frame (set by the world before people update). */
  camera: THREE.Camera | null = null;
  /** Scene light on the unlit sprites: white at midday, warm and dimmer towards sunset. */
  readonly light = new THREE.Color(1, 1, 1);
  /** Direction towards the sun (shadow cards turn to face it). */
  readonly sunDir = new THREE.Vector3(0.4, 0.8, 0.3);
  private textures = new Map<string, THREE.Texture>();
  private loader = new THREE.TextureLoader();
  readonly pulleyGeo: { plate: THREE.BufferGeometry; wheel: THREE.BufferGeometry; biner: THREE.BufferGeometry };
  readonly pulleyMat: { steel: THREE.MeshStandardMaterial; dark: THREE.MeshStandardMaterial };
  readonly strapMat = new THREE.MeshStandardMaterial({ color: '#1d2126', roughness: 0.75 });
  /** A unit strap along +y (0..1), scaled to length and turned to its two ends. */
  readonly strapGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

  constructor(private maxAnisotropy = 4) {
    this.pulleyGeo = {
      plate: new THREE.BoxGeometry(0.05, 0.16, 0.22),
      wheel: new THREE.CylinderGeometry(0.045, 0.045, 0.03, 14).rotateZ(Math.PI / 2),
      biner: new THREE.TorusGeometry(0.045, 0.009, 6, 14),
    };
    this.pulleyMat = {
      steel: new THREE.MeshStandardMaterial({ color: '#c9ced3', metalness: 0.85, roughness: 0.32 }),
      dark: new THREE.MeshStandardMaterial({ color: '#2b2f35', metalness: 0.4, roughness: 0.5 }),
    };
  }

  async load(ids: string[], progress?: (f: number) => void): Promise<void> {
    await loadSpriteScript();
    const want = [...new Set(ids.map((id) => (ATLAS.chars[id] ? id : ATLAS.fallback)))];
    let done = 0;
    await Promise.all(want.map(async (id) => {
      const src = window.LLR_SPRITES?.[id] ?? ATLAS.chars[id].file;
      const tex = await this.loader.loadAsync(src);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.LinearFilter; // smooth painted art up close
      tex.minFilter = THREE.LinearMipmapLinearFilter; // no shimmer far away
      tex.anisotropy = this.maxAnisotropy;
      tex.generateMipmaps = true;
      this.textures.set(id, tex);
      progress?.(++done / want.length);
    }));
  }

  /** Atlas id for a character: its own sheet, or the lead rescuer's until its sheet exists. */
  atlasId(id: string): string {
    return ATLAS.chars[id] && this.textures.has(id) ? id : ATLAS.fallback;
  }

  texture(id: string): THREE.Texture {
    const t = this.textures.get(this.atlasId(id));
    if (!t) throw new Error('crew sprites not loaded');
    return t;
  }

  atlas(id: string): CharAtlas {
    return ATLAS.chars[this.atlasId(id)];
  }

  get ppm(): number {
    return ATLAS.ppm;
  }

  dispose(): void {
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    for (const g of Object.values(this.pulleyGeo)) g.dispose();
    for (const m of Object.values(this.pulleyMat)) m.dispose();
    this.strapMat.dispose();
    this.strapGeo.dispose();
  }
}

// ------------------------------------------------------------------ one person
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _camPos = new THREE.Vector3();
const _right = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _yAxis = new THREE.Vector3(0, 1, 0);

export class SpritePerson {
  readonly id: string;
  readonly root = new THREE.Group();
  readonly wheelRadius = 0.045;
  private kit: SpriteKit;
  private atlas: CharAtlas;
  private tex: THREE.Texture;
  private scale: number;
  private readonly phase: number;
  /** The card, pivoted at the frame's anchor (feet standing, grip hanging). */
  private card = new THREE.Group();
  private mesh: THREE.Mesh;
  private shadowCard: THREE.Mesh;
  private geo: THREE.PlaneGeometry;
  private mat: THREE.MeshBasicMaterial;
  private pulley = new THREE.Group();
  private wheels: THREE.Mesh[] = [];
  private straps: THREE.Mesh[] = [];
  /** Pixels per metre of this person's atlas. */
  private ppm: number;
  private canopy: Canopy | null = null;
  private cur: ActionName = 'idle';
  private tCur = 0;
  private yaw = 0;
  private swing = 0;
  private slope = 0;
  private suspended = false;
  private clipped = false;
  private axle = new THREE.Vector3();
  private view: View = 'side';
  private mirror = false;
  private frameKey = '';
  private frame!: Frame;
  private frameMirror = false;
  private anchorKind: 'feet' | 'grip' = 'feet';
  private launcher = false;

  constructor(look: CrewLook, kit: SpriteKit) {
    this.id = look.id;
    this.kit = kit;
    this.phase = hash(look.id) * 10;
    this.atlas = kit.atlas(look.id);
    this.tex = kit.texture(look.id);
    this.ppm = this.atlas.ppm ?? kit.ppm;
    // A character still on the lead rescuer's sheet takes its own height from its build.
    this.scale = kit.atlasId(look.id) === look.id ? 1 : (BUILD_HEIGHT[look.build] ?? 1);
    this.root.name = `Sprite:${look.id}`;

    this.geo = new THREE.PlaneGeometry(1, 1);
    this.mat = new THREE.MeshBasicMaterial({ map: this.tex, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, toneMapped: false });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.name = 'Card';
    this.card.add(this.mesh);
    this.root.add(this.card);

    // The shadow: the same silhouette on a card turned to the sun, drawn only into the shadow map.
    this.shadowCard = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    this.shadowCard.castShadow = true;
    this.shadowCard.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.tex, alphaTest: 0.5, side: THREE.DoubleSide });
    this.shadowCard.renderOrder = -1;
    this.root.add(this.shadowCard);

    // Pulley trolley: a side plate, two grooved wheels on the cable and a carabiner below.
    const plate = new THREE.Mesh(kit.pulleyGeo.plate, kit.pulleyMat.steel);
    plate.position.set(0.035, -0.03, 0);
    this.pulley.add(plate);
    for (const z of [-0.07, 0.07]) {
      const w = new THREE.Mesh(kit.pulleyGeo.wheel, kit.pulleyMat.dark);
      w.position.set(0, this.wheelRadius, z);
      this.wheels.push(w);
      this.pulley.add(w);
    }
    const biner = new THREE.Mesh(kit.pulleyGeo.biner, kit.pulleyMat.steel);
    biner.position.set(0, -0.13, 0);
    biner.rotation.y = Math.PI / 2;
    this.pulley.add(biner);
    this.pulley.visible = false;
    this.root.add(this.pulley);

    // Two short webbing straps from the carabiner to the fists.
    for (let i = 0; i < 2; i++) {
      const s = new THREE.Mesh(kit.strapGeo, kit.strapMat);
      s.name = 'Strap';
      s.frustumCulled = false;
      s.visible = false;
      this.straps.push(s);
      this.root.add(s);
    }

    this.setFrame('idle', false);
  }

  get action(): ActionName {
    return this.cur;
  }

  /** True while placed by hangFrom (suspended under the pulley). */
  get hanging(): boolean {
    return this.suspended;
  }

  setAction(name: ActionName, _fade = 0.2): void {
    if (name === this.cur && !ONE_SHOT[name]) return;
    this.cur = name;
    this.tCur = 0;
  }

  hangFrom(axle: THREE.Vector3, yaw: number, swing: number, slope = 0): void {
    this.suspended = true;
    this.axle.copy(axle);
    this.yaw = yaw;
    this.swing = swing;
    this.slope = slope;
    // root = the feet, HANG_H below the cable, swung about the cable like the 3D rig.
    _q.setFromEuler(new THREE.Euler(swing, yaw, 0, 'YXZ'));
    _v.set(0, HANG_H * this.scale, 0).applyQuaternion(_q);
    this.root.position.copy(axle).sub(_v);
    if (!this.clipped) this.setClipped(true);
  }

  standAt(feet: THREE.Vector3, yaw: number): void {
    this.suspended = false;
    this.swing = 0;
    this.slope = 0;
    this.yaw = yaw;
    this.root.position.copy(feet);
  }

  setClipped(on: boolean): void {
    this.clipped = on;
    this.pulley.visible = on;
    for (const s of this.straps) s.visible = on;
  }

  setWheelSpin(rad: number): void {
    for (const w of this.wheels) w.rotation.x = rad;
  }

  /** The launcher is drawn in the aim and fire frames; this only records whether it should be held. */
  setLauncher(on: boolean): void {
    this.launcher = on;
  }

  setSpool(_rad: number): void {
    /* drawn in the sprite */
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    if (this.frame.muzzle) return this.framePoint(this.frame.muzzle, out);
    // No launcher in this frame: a point at chest height in front of the body.
    return out.set(Math.sin(this.yaw) * 0.5, 1.25 * this.scale, Math.cos(this.yaw) * 0.5).add(this.root.position);
  }

  /** settle 0..1 tips a landed, deflating canopy over behind the diver onto the ground. */
  setCanopy(inflation: number | null, flare = 0, settle = 0): void {
    if (inflation === null) {
      if (this.canopy) this.canopy.group.visible = false;
      return;
    }
    if (!this.canopy) {
      this.canopy = new Canopy();
      this.root.add(this.canopy.group);
    }
    this.canopy.group.visible = true;
    this.placeCanopy();
    const k = THREE.MathUtils.clamp(settle, 0, 1);
    this.canopy.group.rotation.set(-1.5 * k * (2 - k), this.yaw, 0, 'YXZ');
    this.canopy.group.scale.set(1, 1 - 0.55 * k, 1);
    this.canopy.setInflation(inflation);
    this.canopy.setFlare(flare);
  }

  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number, time: number): void {
    this.tCur += dt;
    const one = ONE_SHOT[this.cur];
    if (one && this.tCur >= one && AFTER[this.cur]) this.setAction(AFTER[this.cur] as ActionName);
    this.chooseView();
    const clip = CLIPS[this.cur];
    const list = (this.view === 'front' && clip.front) || (this.view === 'back' && clip.back) || clip.side;
    const fps = clip.fps ?? 0;
    let i = fps > 0 ? Math.floor(this.tCur * fps) : 0;
    i = one ? Math.min(i, list.length - 1) : i % list.length;
    const key = list[i];
    const flipped = key.endsWith('*');
    const name = flipped ? key.slice(0, -1) : key;
    // Side frames face screen-right: mirror when the person faces screen-left.
    const mirror = this.view === 'side' ? this.mirror !== flipped : flipped;
    const grip = this.suspended && !!(this.atlas.frames[name] ?? this.atlas.frames.idle).grip;
    if (name !== this.frameKey || mirror !== this.frameMirror || grip !== (this.anchorKind === 'grip')) this.setFrame(name, mirror);
    this.place(time);
    if (this.canopy?.group.visible) this.placeCanopy();
    this.canopy?.update(dt, time);
  }

  /** The canopy's risers meet at the diver's shoulders in the frame on screen, so it never floats off the body. */
  private placeCanopy(): void {
    if (!this.canopy) return;
    this.frameLocal(this.frame.shoulder, this.canopy.group.position);
  }

  private chooseView(): void {
    const cam = this.kit.camera;
    if (!cam) return;
    cam.getWorldPosition(_camPos);
    this.anchorWorld(_v);
    const tx = _camPos.x - _v.x, tz = _camPos.z - _v.z, ty = _camPos.y - _v.y;
    const horiz = Math.hypot(tx, tz);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    _right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    const side = fx * _right.x + fz * _right.z;
    // Mirror with a little hysteresis so a person walking across the frame does not flicker.
    if (side < -0.06) this.mirror = true;
    else if (side > 0.06) this.mirror = false;
    if (horiz < 0.5 * Math.hypot(horiz, ty)) { this.view = 'side'; return; }
    const c = (fx * tx + fz * tz) / Math.max(1e-6, horiz);
    const enter = 0.72, stay = 0.6;
    if (this.view === 'front') this.view = c > stay ? 'front' : c < -enter ? 'back' : 'side';
    else if (this.view === 'back') this.view = c < -stay ? 'back' : c > enter ? 'front' : 'side';
    else this.view = c > enter ? 'front' : c < -enter ? 'back' : 'side';
  }

  /** World point of the card's pivot: the feet standing, the grip under the pulley hanging. */
  private anchorWorld(out: THREE.Vector3): THREE.Vector3 {
    if (this.suspended && this.anchorKind === 'grip') return out.copy(this.axle).add(_v2.set(0, -this.gripDrop(), 0));
    return out.copy(this.root.position);
  }

  /** How far below the cable the fists are: just under the pulley's carabiner, whatever the legs are doing. */
  private gripDrop(): number {
    return GRIP_DROP * this.scale;
  }

  /** The pivot hanging under the pulley: exactly between the two fists. */
  private gripPoint(f: Frame): P2 {
    if (f.hands) return [(f.hands[0][0] + f.hands[1][0]) / 2, (f.hands[0][1] + f.hands[1][1]) / 2];
    return f.grip ?? f.head;
  }

  private setFrame(name: string, mirror: boolean): void {
    const f = this.atlas.frames[name] ?? this.atlas.frames.idle;
    this.frame = f;
    this.frameKey = name;
    this.frameMirror = mirror;
    const k = this.scale / this.ppm;
    // Hanging from the pulley the card pivots at the hands (they hold the trolley); otherwise at the feet.
    this.anchorKind = this.suspended && f.grip ? 'grip' : 'feet';
    const a = this.anchorKind === 'grip' ? this.gripPoint(f) : f.feet;
    let left = -a[0] * k, right = (f.w - a[0]) * k;
    if (mirror) [left, right] = [-right, -left];
    const top = a[1] * k, bottom = -(f.h - a[1]) * k;
    const p = this.geo.attributes.position as THREE.BufferAttribute;
    p.setXYZ(0, left, top, 0); p.setXYZ(1, right, top, 0); p.setXYZ(2, left, bottom, 0); p.setXYZ(3, right, bottom, 0);
    p.needsUpdate = true;
    const [W, H] = this.atlas.size;
    let u0 = f.x / W, u1 = (f.x + f.w) / W;
    if (mirror) [u0, u1] = [u1, u0];
    const vt = 1 - f.y / H, vb = 1 - (f.y + f.h) / H;
    const uv = this.geo.attributes.uv as THREE.BufferAttribute;
    uv.setXY(0, u0, vt); uv.setXY(1, u1, vt); uv.setXY(2, u0, vb); uv.setXY(3, u1, vb);
    uv.needsUpdate = true;
    this.geo.computeBoundingSphere();
  }

  /** A frame pixel in the card's mesh space. */
  private frameMesh(px: P2, out: THREE.Vector3): THREE.Vector3 {
    const f = this.frame;
    const k = this.scale / this.ppm;
    const a = this.anchorKind === 'grip' ? this.gripPoint(f) : f.feet;
    let x = (px[0] - a[0]) * k;
    if (this.frameMirror) x = -x;
    return out.set(x, (a[1] - px[1]) * k, 0);
  }

  /** A frame pixel as a world point, through the card's current transform. */
  private framePoint(px: P2, out: THREE.Vector3): THREE.Vector3 {
    return this.mesh.localToWorld(this.frameMesh(px, out));
  }

  /** A frame pixel in root space (root never rotates), from the card's pose alone: no lag when root moves. */
  private frameLocal(px: P2, out: THREE.Vector3): THREE.Vector3 {
    return this.frameMesh(px, out).multiply(this.mesh.scale).applyQuaternion(this.card.quaternion).add(this.card.position);
  }

  private place(time: number): void {
    const cam = this.kit.camera;
    const clip = CLIPS[this.cur];
    // The card's pivot, relative to root (root has no rotation: the card turns, not the person).
    this.anchorWorld(_v);
    this.card.position.copy(_v).sub(this.root.position);
    // Life: breathing, walking bob and cheering hops, each person on their own phase.
    let lift = 0;
    if (clip.bob) lift += clip.bob * Math.abs(Math.sin((this.tCur * (clip.fps ?? 7) * Math.PI) / 2));
    const shot = ONE_SHOT[this.cur];
    const playing = !shot || this.tCur < shot;
    if (clip.hop && playing) lift += clip.hop * Math.abs(Math.sin(time * 2 * Math.PI * 1.5 + this.phase));
    if (clip.jump && this.tCur < JUMP_T) lift += clip.jump * Math.sin((Math.PI * this.tCur) / JUMP_T);
    this.card.position.y += lift;
    const breathe = clip.breathe || this.cur === 'idle' ? 1 + 0.012 * Math.sin(time * 1.7 + this.phase) : 1;
    this.mesh.scale.set(1, breathe, 1);
    if (cam) {
      // Face the camera; a hanging rider's swing shows as a roll about the grip.
      _right.set(1, 0, 0).applyQuaternion(cam.quaternion);
      const along = Math.sin(this.yaw) * _right.x + Math.cos(this.yaw) * _right.z;
      let roll = this.suspended ? -this.swing * along : 0;
      if (this.cur === 'skydive') roll += 0.05 * Math.sin(time * 3.1 + this.phase);
      if (clip.shake && playing) {
        // Settles to still as the one-shot ends.
        const fade = shot ? 1 - this.tCur / shot : 1;
        roll += clip.shake * fade * Math.sin(this.tCur * 2 * Math.PI * (clip.shakeHz ?? 4));
      }
      this.card.quaternion.copy(cam.quaternion).multiply(_q.setFromAxisAngle(_zAxis, roll));
    }
    // The shadow card turns to the sun about the vertical, standing where the body is.
    this.shadowCard.position.copy(this.card.position);
    this.shadowCard.rotation.set(0, Math.atan2(this.kit.sunDir.x, this.kit.sunDir.z), 0);
    // Pulley on the cable: at the axle hanging, at cable height above the feet when clipped on a deck.
    if (this.clipped) {
      if (this.suspended) this.pulley.position.copy(this.axle).sub(this.root.position);
      else this.pulley.position.set(0, HANG_H * this.scale, 0);
      this.pulley.rotation.set(this.slope, this.yaw, 0, 'YXZ');
      this.updateStraps();
    }
  }

  private updateStraps(): void {
    const f = this.frame;
    const hands = f.hands ?? [f.shoulder, f.shoulder];
    // Bottom of the pulley's carabiner in root space, then a strap to each fist in root space.
    _v2.set(0, -0.16, 0).applyEuler(this.pulley.rotation).add(this.pulley.position);
    for (let i = 0; i < 2; i++) {
      this.frameLocal(hands[i], _v);
      const s = this.straps[i];
      _v.sub(_v2);
      const len = Math.max(0.02, _v.length());
      s.position.copy(_v2);
      s.quaternion.setFromUnitVectors(_yAxis, _v.divideScalar(len));
      s.scale.set(0.04 * this.scale, len, 0.02 * this.scale);
    }
  }

  /** Sunlight on the unlit card, set by the world each frame. */
  setLight(c: THREE.Color): void {
    this.mat.color.copy(c);
  }

  get holdsLauncher(): boolean {
    return this.launcher;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
    (this.shadowCard.material as THREE.Material).dispose();
    this.shadowCard.customDepthMaterial?.dispose();
    this.canopy?.dispose();
    this.canopy = null;
  }
}
