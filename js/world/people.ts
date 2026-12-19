// Procedural, original 3D people: the lead rescuer and the survey divers. One articulated rig per person
// (pelvis -> spine -> chest -> neck -> head; shoulders -> upper arm -> forearm -> gloved hand; hips -> thigh ->
// shin -> boot), dressed in a navy wetsuit with lighter seams, burnt-orange flotation vest with two reflective strips,
// ivory water helmet with the person's marking, half gloves, deck shoes, radio, pack and an always-visible zipline
// waist harness. Poses are procedural clips cross-faded over time, with idle life (breathing, blinks, glances and
// weight shifts) layered on top so nobody ever stands frozen. Everything is time-based.

import * as THREE from 'three';
import type { CrewLook } from '../game/crew';
import { Canopy } from './canopy';
import { HANG_H } from './layout';

export type ActionName =
  | 'idle' | 'wave' | 'waveBig' | 'signal' | 'aim' | 'fire' | 'clip' | 'hang' | 'brake' | 'land' | 'stepOff'
  | 'greet' | 'cheer' | 'walk' | 'skydive' | 'canopy' | 'flare' | 'touchdown' | 'crouchExit' | 'hangUp';

// ------------------------------------------------------------------ shared kit
export class PeopleKit {
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private geos = new Map<string, THREE.BufferGeometry>();
  private tex: THREE.Texture[] = [];
  readonly suit: THREE.MeshStandardMaterial;

  constructor() {
    let map: THREE.Texture | null = null;
    if (typeof document !== 'undefined') {
      // Navy wetsuit with two broad, lighter side seams (capsule UVs wrap around the limb).
      const c = document.createElement('canvas');
      c.width = 64; c.height = 16;
      const g = c.getContext('2d');
      if (g) {
        g.fillStyle = '#1f2e52'; g.fillRect(0, 0, 64, 16);
        g.fillStyle = '#3b5788'; g.fillRect(13, 0, 5, 16); g.fillRect(45, 0, 5, 16);
        const t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = THREE.RepeatWrapping;
        this.tex.push(t);
        map = t;
      }
    }
    this.suit = new THREE.MeshStandardMaterial({ color: map ? '#ffffff' : '#1f2e52', map, roughness: 0.62, metalness: 0 });
  }

  mat(color: string, rough = 0.7, metal = 0, emissive?: string, emissiveIntensity = 0): THREE.MeshStandardMaterial {
    const key = `${color}|${rough}|${metal}|${emissive ?? ''}|${emissiveIntensity}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
      if (emissive) { m.emissive = new THREE.Color(emissive); m.emissiveIntensity = emissiveIntensity; }
      this.mats.set(key, m);
    }
    return m;
  }

  geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geos.get(key);
    if (!g) { g = make(); this.geos.set(key, g); }
    return g;
  }

  dispose(): void {
    for (const m of this.mats.values()) m.dispose();
    for (const g of this.geos.values()) g.dispose();
    for (const t of this.tex) t.dispose();
    this.suit.dispose();
    this.mats.clear();
    this.geos.clear();
  }
}

// ------------------------------------------------------------------ pose channels
const P = {
  py: 0, pz: 1, pitch: 2, roll: 3, yaw: 4, spine: 5, chest: 6, neck: 7, hYaw: 8, hPitch: 9, hRoll: 10,
  laF: 11, laA: 12, laT: 13, laE: 14, raF: 15, raA: 16, raT: 17, raE: 18,
  lhF: 19, lhA: 20, lk: 21, lan: 22, rhF: 23, rhA: 24, rk: 25, ran: 26, ground: 27, life: 28, x: 29,
} as const;
const N = 30;
type Pose = Float32Array;

const BUILDS = {
  a: { h: 1.84, w: 0.92, g: 0.94 },
  b: { h: 1.76, w: 1.0, g: 1.0 },
  c: { h: 1.68, w: 1.1, g: 1.12 },
} as const;

const ONE_SHOT: Partial<Record<ActionName, number>> = { fire: 0.6, clip: 0.28, land: 0.5, stepOff: 1.0, touchdown: 0.8, greet: 1.4, hangUp: 1.3 };
const AFTER: Partial<Record<ActionName, ActionName>> = { fire: 'aim', touchdown: 'idle', stepOff: 'idle', greet: 'idle', hangUp: 'idle' };

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const sm = (u: number) => u * u * (3 - 2 * u);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

/** Smooth wandering value in about [-1, 1]. */
function wander(t: number, seed: number): number {
  return (Math.sin(t * 0.73 + seed * 11.1) * 0.55 + Math.sin(t * 1.31 + seed * 5.3) * 0.3 + Math.sin(t * 0.27 + seed * 2.7) * 0.25) / 1.1;
}

// ------------------------------------------------------------------ person
export class Person {
  readonly id: string;
  readonly root = new THREE.Group();
  readonly wheelRadius = 0.045;

  private readonly kit: PeopleKit;
  private readonly look: CrewLook;
  private readonly k: number;
  private readonly w: number;
  private readonly g: number;
  private readonly pelvisH: number;
  private readonly thighL: number;
  private readonly shinL: number;
  private readonly ankleH: number;

  private body = new THREE.Group();
  private pelvis = new THREE.Group();
  private spine = new THREE.Group();
  private chest = new THREE.Group();
  private neck = new THREE.Group();
  private head = new THREE.Group();
  private shoulder: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private elbow: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private wrist: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private hip: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private knee: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private ankle: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private grip: [THREE.Object3D, THREE.Object3D] = [new THREE.Object3D(), new THREE.Object3D()];
  private eyes!: THREE.Mesh;

  private pulley = new THREE.Group();
  private wheelAxle = new THREE.Object3D();
  private wheels: THREE.Mesh[] = [];
  private pulleyBottom = new THREE.Object3D();
  private harnessL = new THREE.Object3D();
  private harnessR = new THREE.Object3D();
  private risers: THREE.Mesh[] = [];
  private handles: THREE.Mesh[] = [];
  private launcher = new THREE.Group();
  private spool = new THREE.Group();
  private muzzle = new THREE.Object3D();
  private canopy: Canopy | null = null;

  private clipped = false;
  private suspended = false;
  private cur: ActionName = 'idle';
  private prev: ActionName = 'idle';
  private tCur = 0;
  private tPrev = 0;
  private fade = 0;
  private fadeDur = 0.2;
  private time = 0;
  private readonly phase: number;
  private nextBlink = 1;
  private blinkT = -1;
  private poseA: Pose = new Float32Array(N);
  private poseB: Pose = new Float32Array(N);
  private pose: Pose = new Float32Array(N);
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly q1 = new THREE.Quaternion();
  private static readonly UP = new THREE.Vector3(0, 1, 0);

  constructor(look: CrewLook, kit: PeopleKit) {
    this.id = look.id;
    this.look = look;
    this.kit = kit;
    const b = BUILDS[look.build] ?? BUILDS.b;
    this.k = b.h / 1.76;
    this.w = b.w;
    this.g = b.g;
    this.ankleH = 0.09 * this.k;
    this.shinL = 0.43 * this.k;
    this.thighL = 0.44 * this.k;
    this.pelvisH = this.ankleH + this.shinL + this.thighL + 0.03 * this.k;
    this.phase = hash(look.id) * 100;
    this.nextBlink = 1 + hash(look.id + 'b') * 3;
    this.root.name = `Person:${look.id}`;
    this.root.rotation.order = 'YXZ';
    this.build();
    this.setAction('idle', 0);
    this.update(0, 0);
  }

  // ---------------------------------------------------------------- construction
  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  }

  private capsule(r: number, len: number): THREE.BufferGeometry {
    const key = `cap:${r.toFixed(3)}:${len.toFixed(3)}`;
    return this.kit.geo(key, () => new THREE.CapsuleGeometry(r, Math.max(0.001, len), 4, 10));
  }

  private build(): void {
    const { k, w, g, kit, look } = this;
    const skin = kit.mat(look.skin, 0.58);
    const hair = kit.mat(look.hair, 0.8);
    const vest = kit.mat('#e2611f', 0.66);
    const strip = kit.mat('#e8ecef', 0.35, 0.2, '#9aa3ab', 0.45);
    const dark = kit.mat('#23272c', 0.75);
    const webbing = kit.mat('#2b3036', 0.8);
    const glove = kit.mat('#151719', 0.7);
    const shoe = kit.mat('#1c2a4a', 0.7);
    const sole = kit.mat('#c9ced3', 0.85);
    const helmetMat = kit.mat(look.helmet, 0.42);
    const marking = kit.mat(look.id === 'op' ? '#ff7a1a' : look.marking, 0.5);
    const accent = kit.mat(look.accent, 0.6);
    const pack = kit.mat(look.pack, 0.78);
    const eyeMat = kit.mat('#17110d', 0.3);
    const lip = kit.mat('#7b3a2c', 0.6);

    this.root.add(this.body);
    this.body.position.y = this.pelvisH;
    this.body.add(this.pelvis);
    this.pelvis.position.y = 0;

    // Pelvis + waist harness (always visible, the load-bearing strap reaches the pelvis).
    const pelvisGeo = this.kit.geo(`pelvis:${w}:${g}`, () => new THREE.CapsuleGeometry(0.115 * g, 0.15 * w, 4, 10).rotateZ(Math.PI / 2).scale(1, 1, 0.78));
    this.mesh(pelvisGeo, kit.suit, this.pelvis, 0, 0.0, 0);
    const beltGeo = this.kit.geo(`belt:${w}:${g}`, () => new THREE.TorusGeometry(0.17 * Math.max(w, g), 0.024, 6, 20).rotateX(Math.PI / 2).scale(1, 1, 0.72));
    this.mesh(beltGeo, webbing, this.pelvis, 0, 0.05 * k, 0);
    const loopGeo = this.kit.geo('belay', () => new THREE.TorusGeometry(0.03, 0.009, 6, 12));
    this.mesh(loopGeo, accent, this.pelvis, 0, 0.0, 0.13 * g);
    this.harnessL.name = 'HarnessL';
    this.harnessR.name = 'HarnessR';
    this.harnessL.position.set(0.06 * w, 0.03 * k, 0.12 * g);
    this.harnessR.position.set(-0.06 * w, 0.03 * k, 0.12 * g);
    this.pelvis.add(this.harnessL, this.harnessR);

    // Spine, chest, vest, pack, radio.
    this.pelvis.add(this.spine);
    this.spine.position.y = 0.06 * k;
    const abd = this.kit.geo(`abd:${w}:${g}`, () => new THREE.CapsuleGeometry(0.12 * g, 0.12 * w, 4, 10).rotateZ(Math.PI / 2).scale(1, 1.1, 0.72));
    this.mesh(abd, kit.suit, this.spine, 0, 0.1 * k, 0);
    this.spine.add(this.chest);
    this.chest.position.y = 0.18 * k;
    const torso = this.kit.geo(`torso:${w}:${g}:${k}`, () => new THREE.CapsuleGeometry(0.14 * g, 0.17 * w, 4, 12).rotateZ(Math.PI / 2).scale(1, 1.55 * k, 0.74));
    this.mesh(torso, kit.suit, this.chest, 0, 0.1 * k, 0);
    const vestGeo = this.kit.geo(`vest:${w}:${g}:${k}`, () => new THREE.CylinderGeometry(0.205 * w * 1.02, 0.19 * Math.max(w, g), 0.3 * k, 18, 1, false).scale(1, 1, 0.72 * g / Math.max(w, g) + 0.04));
    this.mesh(vestGeo, vest, this.chest, 0, 0.08 * k, 0.005);
    const stripGeo = this.kit.geo(`strip:${w}:${g}:${k}`, () => new THREE.CylinderGeometry(0.21 * w, 0.205 * w, 0.028, 18, 1, true).scale(1, 1, 0.72 * g / Math.max(w, g) + 0.06));
    this.mesh(stripGeo, strip, this.chest, 0, 0.02 * k, 0.005);
    this.mesh(stripGeo, strip, this.chest, 0, 0.13 * k, 0.005);
    const collar = this.kit.geo(`collar:${w}`, () => new THREE.TorusGeometry(0.1 * w, 0.035, 6, 14).rotateX(Math.PI / 2).scale(1, 1, 0.8));
    this.mesh(collar, vest, this.chest, 0, 0.24 * k, 0);
    const packGeo = this.kit.geo(`pack:${w}`, () => new THREE.BoxGeometry(0.27 * w, 0.36, 0.13, 1, 1, 1));
    this.mesh(packGeo, pack, this.chest, 0, 0.1 * k, -0.17 * g);
    const strapGeo = this.kit.geo(`straps:${w}:${g}`, () => {
      const a = new THREE.BoxGeometry(0.035, 0.3, 0.02).translate(0.09 * w, 0, 0.155 * g);
      const b2 = new THREE.BoxGeometry(0.035, 0.3, 0.02).translate(-0.09 * w, 0, 0.155 * g);
      return mergeBoxes([a, b2]);
    });
    this.mesh(strapGeo, accent, this.chest, 0, 0.11 * k, 0);
    const radio = this.kit.geo('radio', () => mergeBoxes([new THREE.BoxGeometry(0.05, 0.085, 0.03), new THREE.CylinderGeometry(0.004, 0.004, 0.07, 5).translate(0.015, 0.075, 0)]));
    this.mesh(radio, dark, this.chest, 0.085 * w, 0.17 * k, 0.16 * g);

    // Neck + head + face + helmet + hair.
    this.chest.add(this.neck);
    this.neck.position.y = 0.27 * k;
    this.mesh(this.capsule(0.045, 0.05), skin, this.neck, 0, 0.04, 0);
    this.neck.add(this.head);
    this.head.position.y = 0.13 * k;
    const hr = 0.113 * k;
    const headGeo = this.kit.geo(`head:${hr.toFixed(3)}`, () => new THREE.SphereGeometry(hr, 20, 14).scale(0.9, 1.06, 0.98));
    this.mesh(headGeo, skin, this.head);
    const faceGeo = this.kit.geo(`face:${hr.toFixed(3)}`, () => mergeBoxes([
      new THREE.SphereGeometry(0.016, 8, 6).translate(0, -0.008, hr * 0.99),
      new THREE.SphereGeometry(0.022, 8, 6).scale(0.6, 1, 0.8).translate(hr * 0.9, 0, 0),
      new THREE.SphereGeometry(0.022, 8, 6).scale(0.6, 1, 0.8).translate(-hr * 0.9, 0, 0),
    ]));
    this.mesh(faceGeo, skin, this.head);
    const eyeGeo = this.kit.geo(`eyes:${hr.toFixed(3)}`, () => mergeBoxes([
      new THREE.SphereGeometry(0.0125, 8, 6).translate(0.034, 0.018, hr * 0.9),
      new THREE.SphereGeometry(0.0125, 8, 6).translate(-0.034, 0.018, hr * 0.9),
    ]));
    this.eyes = this.mesh(eyeGeo, eyeMat, this.head);
    this.eyes.castShadow = false;
    const browGeo = this.kit.geo(`brows:${hr.toFixed(3)}`, () => mergeBoxes([
      new THREE.BoxGeometry(0.032, 0.008, 0.01).rotateZ(-0.12).translate(0.035, 0.043, hr * 0.93),
      new THREE.BoxGeometry(0.032, 0.008, 0.01).rotateZ(0.12).translate(-0.035, 0.043, hr * 0.93),
    ]));
    this.mesh(browGeo, hair, this.head).castShadow = false;
    const mouthGeo = this.kit.geo(`mouth:${hr.toFixed(3)}`, () => new THREE.CapsuleGeometry(0.005, 0.022, 2, 6).rotateZ(Math.PI / 2).translate(0, -0.047, hr * 0.92));
    this.mesh(mouthGeo, lip, this.head).castShadow = false;
    // Hair shows below and behind the helmet.
    const hairGeo = this.kit.geo(`hair:${hr.toFixed(3)}:${look.hairStyle}`, () => {
      const parts: THREE.BufferGeometry[] = [new THREE.SphereGeometry(hr * 1.03, 16, 12).scale(0.85, 0.95, 1).translate(0, -0.012, look.hairStyle === 'crop' ? -0.022 : -0.03)];
      if (look.hairStyle === 'bun') parts.push(new THREE.SphereGeometry(0.045, 10, 8).translate(0, -0.03, -hr - 0.03));
      if (look.hairStyle === 'tied') parts.push(new THREE.CapsuleGeometry(0.024, 0.12, 3, 8).rotateX(0.35).translate(0, -0.1, -hr - 0.02));
      return mergeBoxes(parts);
    });
    this.mesh(hairGeo, hair, this.head);
    const helmetGeo = this.kit.geo(`helmet:${hr.toFixed(3)}`, () => mergeBoxes([
      new THREE.SphereGeometry(hr * 1.2, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.52).scale(0.94, 0.98, 1.02),
      new THREE.CylinderGeometry(hr * 1.25, hr * 1.25, 0.012, 22, 1, false, -Math.PI / 2.4, Math.PI / 1.2).translate(0, -hr * 0.04, 0.012),
    ]));
    this.mesh(helmetGeo, helmetMat, this.head, 0, hr * 0.32, -0.006);
    const markGeo = this.kit.geo(`mark:${hr.toFixed(3)}:${look.pattern}`, () => {
      const R = hr * 1.2;
      switch (look.pattern) {
        case 'band': return new THREE.TorusGeometry(R * 0.985, 0.012, 6, 32).rotateX(Math.PI / 2).scale(0.94, 1, 1.02).translate(0, R * 0.2, 0);
        case 'dots': return mergeBoxes([0.35, 0, -0.35].map((z) => new THREE.SphereGeometry(0.016, 8, 6).translate(0, R * Math.cos(z) * 0.985, R * Math.sin(z) * 0.985)));
        case 'chevron': return mergeBoxes([
          new THREE.BoxGeometry(0.06, 0.016, 0.012).rotateZ(0.6).translate(0.024, R * 0.62, R * 0.8),
          new THREE.BoxGeometry(0.06, 0.016, 0.012).rotateZ(-0.6).translate(-0.024, R * 0.62, R * 0.8),
        ]);
        default: return new THREE.TorusGeometry(R * 0.995, 0.015, 6, 24, Math.PI).rotateY(Math.PI / 2).scale(0.94, 0.98, 1.02);
      }
    });
    this.mesh(markGeo, marking, this.head, 0, hr * 0.32, -0.006);
    if (look.id === 'op' && look.pattern !== 'stripe') {
      const opStripe = this.kit.geo(`mark:${hr.toFixed(3)}:stripe`, () => new THREE.TorusGeometry(hr * 1.2 * 0.995, 0.015, 6, 24, Math.PI).rotateY(Math.PI / 2).scale(0.94, 0.98, 1.02));
      this.mesh(opStripe, kit.mat('#ff7a1a', 0.5), this.head, 0, hr * 0.32, -0.006);
    }

    // Arms.
    const U = 0.29 * k, F = 0.26 * k;
    for (const s of [0, 1] as const) {
      const sign = s === 0 ? 1 : -1; // 0 = left (+x when facing +z)
      const sh = this.shoulder[s];
      sh.rotation.order = 'ZXY';
      sh.position.set(sign * 0.2 * w, 0.21 * k, 0);
      this.chest.add(sh);
      this.mesh(this.capsule(0.064 * g, 0.04), vest, sh, 0, -0.01, 0);
      this.mesh(this.capsule(0.057 * g, U - 0.07), kit.suit, sh, 0, -U / 2, 0);
      const el = this.elbow[s];
      el.position.y = -U;
      sh.add(el);
      this.mesh(this.capsule(0.048 * g, F - 0.06), kit.suit, el, 0, -F / 2, 0);
      const wr = this.wrist[s];
      wr.position.y = -F;
      el.add(wr);
      const gloveGeo = this.kit.geo('glove', () => new THREE.CapsuleGeometry(0.036, 0.045, 3, 8).scale(1, 1, 0.7));
      this.mesh(gloveGeo, glove, wr, 0, -0.045, 0);
      const fingerGeo = this.kit.geo('fingers', () => new THREE.CapsuleGeometry(0.03, 0.02, 3, 8).scale(1, 1, 0.65));
      this.mesh(fingerGeo, skin, wr, 0, -0.095, 0.004);
      this.grip[s].position.set(0, -0.08, 0);
      wr.add(this.grip[s]);
    }

    // Legs + leg loops + deck shoes.
    for (const s of [0, 1] as const) {
      const sign = s === 0 ? 1 : -1;
      const hp = this.hip[s];
      hp.rotation.order = 'ZXY';
      hp.position.set(sign * 0.095 * w, -0.03 * k, 0);
      this.pelvis.add(hp);
      this.mesh(this.capsule(0.084 * g, this.thighL - 0.11), kit.suit, hp, 0, -this.thighL / 2, 0);
      const legLoop = this.kit.geo(`legloop:${g}`, () => new THREE.TorusGeometry(0.092 * g, 0.016, 6, 14).rotateX(Math.PI / 2));
      this.mesh(legLoop, webbing, hp, 0, -0.1 * k, 0);
      const kn = this.knee[s];
      kn.position.y = -this.thighL;
      hp.add(kn);
      this.mesh(this.capsule(0.064 * g, this.shinL - 0.09), kit.suit, kn, 0, -this.shinL / 2, 0);
      const an = this.ankle[s];
      an.position.y = -this.shinL;
      kn.add(an);
      const shoeGeo = this.kit.geo(`shoe:${k}`, () => new THREE.CapsuleGeometry(0.048, 0.17 * k, 3, 8).rotateX(Math.PI / 2).scale(1.05, 0.85, 1));
      this.mesh(shoeGeo, shoe, an, 0, -this.ankleH + 0.045, 0.055 * k);
      const soleGeo = this.kit.geo(`sole:${k}`, () => new THREE.BoxGeometry(0.095, 0.022, 0.27 * k));
      this.mesh(soleGeo, sole, an, 0, -this.ankleH + 0.011, 0.055 * k);
    }

    // Pulley: cable contact point at the root-space height HANG_H; the wheels ride on top of the cable.
    this.pulley.position.set(0, HANG_H, 0);
    this.pulley.name = 'Pulley';
    this.root.add(this.pulley);
    const yellow = kit.mat('#ffc21a', 0.45, 0.15);
    const steel = kit.mat('#9aa4ad', 0.35, 0.8);
    this.wheelAxle.name = 'WheelAxle';
    this.wheelAxle.position.set(0, this.wheelRadius, 0);
    this.pulley.add(this.wheelAxle);
    const wheelGeo = this.kit.geo('wheel', () => mergeBoxes([
      new THREE.CylinderGeometry(this.wheelRadius, this.wheelRadius, 0.022, 16).rotateZ(Math.PI / 2),
      new THREE.BoxGeometry(0.026, 0.012, this.wheelRadius * 1.6),
    ]));
    for (const z of [0.062, -0.062]) {
      const wm = new THREE.Mesh(wheelGeo, steel);
      wm.position.set(0, 0, z);
      wm.castShadow = true;
      this.wheelAxle.add(wm);
      this.wheels.push(wm);
    }
    const plateGeo = this.kit.geo('plates', () => mergeBoxes([
      new THREE.BoxGeometry(0.014, 0.17, 0.25).translate(0.03, -0.02, 0),
      new THREE.BoxGeometry(0.014, 0.17, 0.25).translate(-0.03, -0.02, 0),
      new THREE.BoxGeometry(0.075, 0.05, 0.12).translate(0, -0.11, 0),
    ]));
    this.mesh(plateGeo, yellow, this.pulley);
    const crab = this.kit.geo('carabiner', () => new THREE.TorusGeometry(0.028, 0.006, 6, 12).scale(1, 1.5, 1));
    this.mesh(crab, steel, this.pulley, 0, -0.16, 0);
    this.pulleyBottom.position.set(0, -0.18, 0);
    this.pulley.add(this.pulleyBottom);
    const unitBox = this.kit.geo('unitStrap', () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
    for (let i = 0; i < 2; i++) {
      const r = this.mesh(unitBox, webbing, this.root);
      r.scale.set(0.035, 1, 0.008);
      this.risers.push(r);
      const hnd = this.mesh(unitBox, kit.mat(look.accent, 0.7), this.root);
      hnd.scale.set(0.028, 1, 0.008);
      this.handles.push(hnd);
    }

    // Compact line launcher, held at the chest (barrel along +z), with a turning spool.
    this.launcher.position.set(0, 0.06 * k, 0.32 * g);
    this.chest.add(this.launcher);
    const lBody = this.kit.geo('launcherBody', () => mergeBoxes([
      new THREE.BoxGeometry(0.085, 0.1, 0.28),
      new THREE.BoxGeometry(0.05, 0.12, 0.06).translate(0, -0.1, -0.04),
    ]));
    this.mesh(lBody, kit.mat('#2e3338', 0.55, 0.3), this.launcher);
    const barrel = this.kit.geo('launcherBarrel', () => new THREE.CylinderGeometry(0.024, 0.028, 0.2, 10).rotateX(Math.PI / 2));
    this.mesh(barrel, kit.mat('#ff7a1a', 0.5, 0.2), this.launcher, 0, 0.01, 0.22);
    this.muzzle.name = 'Muzzle';
    this.muzzle.position.set(0, 0.01, 0.33);
    this.launcher.add(this.muzzle);
    this.spool.position.set(0.075, 0.0, -0.03);
    this.launcher.add(this.spool);
    const spoolGeo = this.kit.geo('spool', () => mergeBoxes([
      new THREE.CylinderGeometry(0.05, 0.05, 0.05, 14).rotateZ(Math.PI / 2),
      new THREE.BoxGeometry(0.055, 0.012, 0.1),
    ]));
    this.mesh(spoolGeo, kit.mat('#f0b429', 0.6), this.spool);
    this.launcher.visible = false;
    this.setClipped(false);
  }

  // ---------------------------------------------------------------- public API
  get action(): ActionName {
    return this.cur;
  }

  /** True while placed by hangFrom (suspended under the pulley). */
  get hanging(): boolean {
    return this.suspended;
  }

  setAction(name: ActionName, fade = 0.2): void {
    if (name === this.cur && !ONE_SHOT[name]) return;
    this.prev = this.cur;
    this.tPrev = this.tCur;
    this.cur = name;
    this.tCur = 0;
    this.fadeDur = Math.max(0.0001, fade);
    this.fade = fade <= 0 ? 1 : 0;
  }

  update(dt: number, time: number): void {
    this.time = time;
    this.tCur += dt;
    this.tPrev += dt;
    this.fade = Math.min(1, this.fade + dt / this.fadeDur);
    const one = ONE_SHOT[this.cur];
    if (one && this.tCur >= one && AFTER[this.cur]) this.setAction(AFTER[this.cur] as ActionName, 0.25);

    this.clip(this.prev, this.tPrev, this.poseA);
    this.clip(this.cur, this.tCur, this.poseB);
    const u = sm(this.fade);
    for (let i = 0; i < N; i++) this.pose[i] = lerp(this.poseA[i], this.poseB[i], u);
    this.addLife(this.pose, dt);
    this.applyPose(this.pose);
    this.root.updateMatrixWorld(true);
    this.updateStraps();
    this.canopy?.update(dt, time);
  }

  hangFrom(axle: THREE.Vector3, yaw: number, swing: number, slope = 0): void {
    this.suspended = true;
    this.root.rotation.set(swing, yaw, 0, 'YXZ');
    this.q1.setFromEuler(this.root.rotation);
    this.v1.set(0, HANG_H, 0).applyQuaternion(this.q1);
    this.root.position.copy(axle).sub(this.v1);
    // The trolley stays on the cable while the body swings beneath it.
    this.pulley.rotation.set(-swing + slope, 0, 0);
    if (!this.clipped) this.setClipped(true);
  }

  standAt(feet: THREE.Vector3, yaw: number): void {
    this.suspended = false;
    this.root.position.copy(feet);
    this.root.rotation.set(0, yaw, 0, 'YXZ');
    this.pulley.rotation.set(0, 0, 0);
  }

  setClipped(on: boolean): void {
    this.clipped = on;
    this.pulley.visible = on;
    for (const r of this.risers) r.visible = on;
    for (const h of this.handles) h.visible = on;
  }

  setWheelSpin(rad: number): void {
    for (const w of this.wheels) w.rotation.x = rad;
  }

  setLauncher(on: boolean): void {
    this.launcher.visible = on;
  }

  setSpool(rad: number): void {
    this.spool.rotation.x = rad;
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    return this.muzzle.getWorldPosition(out);
  }

  setCanopy(inflation: number | null, flare = 0): void {
    if (inflation === null) {
      if (this.canopy) this.canopy.group.visible = false;
      return;
    }
    if (!this.canopy) {
      this.canopy = new Canopy();
      this.canopy.group.position.set(0, 1.5 * this.k, 0);
      this.root.add(this.canopy.group);
    }
    this.canopy.group.visible = true;
    this.canopy.setInflation(inflation);
    this.canopy.setFlare(flare);
  }

  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.canopy?.dispose();
    this.canopy = null;
  }

  // ---------------------------------------------------------------- rig application
  private applyPose(p: Pose): void {
    // Grounded clips keep the planted boot on the floor: derive pelvis height from the legs.
    let py = p[P.py];
    if (p[P.ground] > 0) {
      const ext = (hF: number, kn: number) => this.thighL * Math.cos(hF) + this.shinL * Math.cos(hF - kn) + this.ankleH;
      const need = Math.max(ext(p[P.lhF], p[P.lk]), ext(p[P.rhF], p[P.rk])) + 0.03 * this.k;
      py = lerp(py, need, p[P.ground]);
    }
    this.body.position.set(p[P.x], py, p[P.pz]);
    this.body.rotation.set(p[P.pitch], 0, 0);
    this.pelvis.rotation.set(0, p[P.yaw] * 0.4, p[P.roll]);
    this.spine.rotation.set(p[P.spine], p[P.yaw] * 0.3, -p[P.roll] * 0.5);
    this.chest.rotation.set(p[P.chest], p[P.yaw] * 0.3, -p[P.roll] * 0.4);
    this.neck.rotation.set(p[P.neck], p[P.hYaw] * 0.35, 0);
    this.head.rotation.set(p[P.hPitch], p[P.hYaw] * 0.65, p[P.hRoll]);
    this.shoulder[0].rotation.set(-p[P.laF], p[P.laT], p[P.laA]);
    this.shoulder[1].rotation.set(-p[P.raF], -p[P.raT], -p[P.raA]);
    this.elbow[0].rotation.set(-p[P.laE], 0, 0);
    this.elbow[1].rotation.set(-p[P.raE], 0, 0);
    this.hip[0].rotation.set(-p[P.lhF], 0, p[P.lhA]);
    this.hip[1].rotation.set(-p[P.rhF], 0, -p[P.rhA]);
    this.knee[0].rotation.set(p[P.lk], 0, 0);
    this.knee[1].rotation.set(p[P.rk], 0, 0);
    const flatL = (p[P.lhF] - p[P.lk]) * p[P.ground], flatR = (p[P.rhF] - p[P.rk]) * p[P.ground];
    this.ankle[0].rotation.set(flatL + p[P.lan], 0, 0);
    this.ankle[1].rotation.set(flatR + p[P.ran], 0, 0);
    this.wrist[0].rotation.set(-0.15, 0, 0);
    this.wrist[1].rotation.set(-0.15, 0, 0);
  }

  /** Risers from the pulley to the harness and handle straps from the pulley to each hand, in root space. */
  private updateStraps(): void {
    if (!this.clipped) return;
    const top = this.localOf(this.pulleyBottom, new THREE.Vector3());
    const ends = [this.localOf(this.harnessL, new THREE.Vector3()), this.localOf(this.harnessR, new THREE.Vector3())];
    const hands = [this.localOf(this.grip[0], new THREE.Vector3()), this.localOf(this.grip[1], new THREE.Vector3())];
    for (let i = 0; i < 2; i++) {
      this.strap(this.risers[i], ends[i], top, i === 0 ? 0.03 : -0.03);
      this.strap(this.handles[i], hands[i], top, i === 0 ? 0.015 : -0.015);
    }
  }

  private localOf(o: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
    out.setFromMatrixPosition(o.matrixWorld);
    return this.root.worldToLocal(out);
  }

  private strap(m: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3, dx: number): void {
    this.v2.copy(to).x += dx;
    this.v1.subVectors(this.v2, from);
    const len = Math.max(0.01, this.v1.length());
    m.position.copy(from);
    m.quaternion.setFromUnitVectors(Person.UP, this.v1.divideScalar(len));
    m.scale.y = len;
  }

  // ---------------------------------------------------------------- idle life
  private addLife(p: Pose, dt: number): void {
    const life = p[P.life];
    const t = this.time + this.phase;
    // Blinks every 2-5.5 s.
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) { this.blinkT = 0; this.nextBlink = 2 + (Math.sin(t * 3.7) * 0.5 + 0.5) * 3.5; }
    let lid = 1;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      lid = this.blinkT < 0.13 ? Math.abs(1 - (this.blinkT / 0.065)) * 0.9 + 0.1 : 1;
      if (this.blinkT >= 0.13) this.blinkT = -1;
    }
    this.eyes.scale.y = lid;
    if (life <= 0) return;
    const breath = Math.sin(t * 1.65);
    p[P.chest] += 0.022 * breath * life;
    p[P.spine] += 0.008 * breath * life;
    p[P.laF] += 0.02 * breath * life;
    p[P.raF] += 0.02 * breath * life;
    p[P.py] += 0.004 * breath * life;
    p[P.hYaw] += 0.42 * wander(t * 0.35, 1.3) * life;
    p[P.hPitch] += 0.08 * wander(t * 0.4, 4.1) * life;
    p[P.hRoll] += 0.04 * wander(t * 0.3, 7.7) * life;
    const ground = p[P.ground];
    p[P.roll] += 0.032 * Math.sin(t * 0.47) * life * ground;
    p[P.x] += 0.018 * Math.sin(t * 0.47) * life * ground;
    p[P.yaw] += 0.06 * wander(t * 0.2, 2.2) * life;
  }

  // ---------------------------------------------------------------- clips
  private base(o: Pose): void {
    o.fill(0);
    o[P.py] = this.pelvisH;
    o[P.laA] = 0.11; o[P.raA] = 0.11;
    o[P.laE] = 0.14; o[P.raE] = 0.14;
    o[P.lk] = 0.04; o[P.rk] = 0.04;
    o[P.lhF] = 0.02; o[P.rhF] = 0.02;
    o[P.lhA] = 0.03; o[P.rhA] = 0.03;
    o[P.ground] = 1;
    o[P.life] = 1;
  }

  private armsHang(o: Pose, k = 1): void {
    o[P.laF] = lerp(o[P.laF], 2.05, k); o[P.raF] = lerp(o[P.raF], 2.05, k);
    o[P.laA] = lerp(o[P.laA], 0.3, k); o[P.raA] = lerp(o[P.raA], 0.3, k);
    o[P.laE] = lerp(o[P.laE], 1.45, k); o[P.raE] = lerp(o[P.raE], 1.45, k);
    o[P.laT] = lerp(o[P.laT], -0.3, k); o[P.raT] = lerp(o[P.raT], -0.3, k);
  }

  private armsAim(o: Pose): void {
    o[P.laF] = 1.15; o[P.raF] = 1.2;
    o[P.laA] = -0.32; o[P.raA] = -0.28;
    o[P.laE] = 1.05; o[P.raE] = 1.0;
  }

  private walkLegs(o: Pose, t: number, amp = 1, f = 1.9): void {
    const w = t * Math.PI * 2 * f;
    o[P.lhF] = 0.42 * Math.sin(w) * amp;
    o[P.rhF] = -0.42 * Math.sin(w) * amp;
    o[P.lk] = (0.12 + 0.62 * Math.max(0, Math.sin(w - 1.4))) * amp + 0.05;
    o[P.rk] = (0.12 + 0.62 * Math.max(0, Math.sin(w + Math.PI - 1.4))) * amp + 0.05;
    o[P.laF] = -0.32 * Math.sin(w) * amp;
    o[P.raF] = 0.32 * Math.sin(w) * amp;
    o[P.laE] = 0.3 + 0.15 * amp; o[P.raE] = 0.3 + 0.15 * amp;
    o[P.roll] = 0.04 * Math.sin(w) * amp;
    o[P.yaw] = 0.08 * Math.sin(w) * amp;
    o[P.chest] = 0.05 * amp;
  }

  private clip(name: ActionName, t: number, o: Pose): void {
    this.base(o);
    switch (name) {
      case 'idle':
        break;
      case 'wave': {
        o[P.raA] = 2.55; o[P.raF] = 0.2; o[P.raE] = 0.35 + 0.35 * Math.sin(t * 7.5);
        o[P.raT] = 0.25 * Math.sin(t * 7.5);
        o[P.hRoll] = 0.06; o[P.roll] = -0.03;
        break;
      }
      case 'waveBig': {
        const s = Math.sin(t * 6.4);
        o[P.laA] = 2.35 + 0.35 * s; o[P.raA] = 2.35 - 0.35 * s;
        o[P.laE] = 0.3; o[P.raE] = 0.3; o[P.laF] = 0.25; o[P.raF] = 0.25;
        o[P.lk] = 0.12 + 0.08 * Math.abs(s); o[P.rk] = 0.12 + 0.08 * Math.abs(s);
        o[P.lhF] = 0.06; o[P.rhF] = 0.06;
        o[P.hPitch] = -0.15;
        break;
      }
      case 'signal':
        o[P.raF] = 1.05; o[P.raA] = 0.85; o[P.raE] = 2.25; o[P.raT] = 0.2;
        o[P.hRoll] = -0.12; o[P.hYaw] = -0.15;
        break;
      case 'aim':
        this.armsAim(o);
        o[P.lhF] = 0.18; o[P.rhF] = -0.12; o[P.lk] = 0.2; o[P.rk] = 0.12;
        o[P.chest] = 0.06; o[P.life] = 0.5;
        break;
      case 'fire': {
        this.armsAim(o);
        o[P.lhF] = 0.22; o[P.rhF] = -0.16; o[P.lk] = 0.3; o[P.rk] = 0.2;
        const brace = sm(seg(t, 0, 0.12));
        const recoil = t < 0.12 ? 0 : Math.exp(-(t - 0.12) * 9) * Math.min(1, (t - 0.12) / 0.03);
        o[P.chest] = 0.06 + 0.1 * brace - 0.2 * recoil;
        o[P.spine] = -0.06 * recoil;
        o[P.laF] += 0.25 * recoil; o[P.raF] += 0.25 * recoil;
        o[P.lk] += 0.12 * brace; o[P.rk] += 0.1 * brace;
        o[P.hPitch] = -0.05; o[P.life] = 0.3;
        break;
      }
      case 'clip': {
        const u = sm(seg(t, 0, 0.24));
        o[P.laF] = lerp(0.3, 2.75, u); o[P.raF] = lerp(0.3, 2.75, u);
        o[P.laA] = 0.12; o[P.raA] = 0.12; o[P.laE] = lerp(0.6, 0.45, u); o[P.raE] = lerp(0.6, 0.45, u);
        o[P.hPitch] = -0.35 * u;
        if (t > 0.24) { const snap = Math.exp(-(t - 0.24) * 30); o[P.chest] = 0.04 * snap; }
        o[P.life] = 0.3;
        break;
      }
      case 'hang': {
        this.armsHang(o);
        o[P.ground] = 0;
        o[P.py] = this.pelvisH;
        o[P.lhF] = 1.05 + 0.04 * Math.sin(t * 1.7); o[P.rhF] = 1.0 + 0.04 * Math.sin(t * 1.7 + 0.8);
        o[P.lk] = 1.15 + 0.05 * Math.sin(t * 1.9); o[P.rk] = 1.1 + 0.05 * Math.sin(t * 1.9 + 1);
        o[P.lan] = -0.25; o[P.ran] = -0.25;
        o[P.spine] = -0.08; o[P.chest] = -0.04; o[P.hPitch] = 0.05;
        o[P.lhA] = 0.07; o[P.rhA] = 0.07;
        o[P.life] = 0.6;
        break;
      }
      case 'brake': {
        this.armsHang(o);
        o[P.ground] = 0;
        o[P.py] = this.pelvisH;
        o[P.lhF] = 1.45; o[P.rhF] = 1.42; o[P.lk] = 1.25; o[P.rk] = 1.22;
        o[P.lan] = -0.1; o[P.ran] = -0.1;
        o[P.spine] = 0.1; o[P.chest] = 0.08; o[P.hPitch] = -0.05;
        o[P.life] = 0.4;
        break;
      }
      case 'land': {
        this.armsHang(o);
        const reach = sm(seg(t, 0, 0.15)), absorb = Math.sin(Math.PI * seg(t, 0.12, 0.5));
        o[P.ground] = reach;
        o[P.py] = this.pelvisH;
        o[P.lhF] = lerp(1.2, 0.35 * absorb + 0.05, reach); o[P.rhF] = lerp(1.15, 0.3 * absorb + 0.05, reach);
        o[P.lk] = lerp(1.2, 0.75 * absorb + 0.06, reach); o[P.rk] = lerp(1.15, 0.7 * absorb + 0.06, reach);
        o[P.spine] = 0.12 * absorb; o[P.life] = 0.3;
        break;
      }
      case 'stepOff': {
        const un = sm(seg(t, 0, 0.3));
        this.armsHang(o, 1 - un);
        o[P.hPitch] = -0.2 * (1 - un);
        if (t > 0.3) this.walkLegs(o, t - 0.3, Math.sin(Math.PI * seg(t, 0.3, 1.0)), 1.6);
        o[P.life] = 0.5;
        break;
      }
      case 'greet': {
        const u = sm(seg(t, 0, 0.35)), out = sm(seg(t, 1.1, 1.4));
        const k = u * (1 - out);
        o[P.raF] = lerp(0.05, 1.25, k); o[P.raA] = lerp(0.11, -0.15, k); o[P.raE] = lerp(0.14, 0.45, k);
        o[P.raE] += 0.15 * Math.sin(t * 14) * k * seg(t, 0.4, 0.6) * (1 - seg(t, 0.8, 1.0));
        o[P.hPitch] = 0.12 * Math.sin(Math.PI * seg(t, 0.35, 0.75));
        o[P.yaw] = 0.18 * k;
        o[P.laA] = 0.2; o[P.laF] = 0.15 * k;
        break;
      }
      case 'cheer': {
        const b = Math.abs(Math.sin(t * 4.2));
        o[P.laA] = 2.6 - 0.15 * b; o[P.raA] = 2.6 - 0.15 * b; o[P.laF] = 0.3; o[P.raF] = 0.3;
        o[P.laE] = 0.2 + 0.25 * b; o[P.raE] = 0.2 + 0.25 * b;
        o[P.lk] = 0.1 + 0.3 * (1 - b); o[P.rk] = 0.1 + 0.3 * (1 - b);
        o[P.lhF] = 0.08 + 0.18 * (1 - b); o[P.rhF] = 0.08 + 0.18 * (1 - b);
        o[P.hPitch] = -0.25;
        break;
      }
      case 'walk':
        this.walkLegs(o, t, 1);
        o[P.life] = 0.5;
        break;
      case 'skydive': {
        o[P.ground] = 0; o[P.life] = 0;
        o[P.py] = this.pelvisH;
        o[P.pitch] = Math.PI / 2;
        o[P.spine] = -0.22; o[P.chest] = -0.12; o[P.neck] = -0.25; o[P.hPitch] = -0.25;
        const flut = 0.04 * Math.sin(t * 9) + 0.02 * Math.sin(t * 13);
        o[P.laA] = 1.35 + flut; o[P.raA] = 1.35 - flut; o[P.laF] = 0.25; o[P.raF] = 0.25;
        o[P.laE] = 1.05; o[P.raE] = 1.05; o[P.laT] = 0.9; o[P.raT] = 0.9;
        o[P.lhF] = -0.28; o[P.rhF] = -0.28; o[P.lhA] = 0.28 + flut; o[P.rhA] = 0.28 - flut;
        o[P.lk] = 1.15; o[P.rk] = 1.15;
        break;
      }
      case 'crouchExit':
        o[P.lhF] = 0.95; o[P.rhF] = 0.8; o[P.lk] = 1.55; o[P.rk] = 1.4;
        o[P.spine] = 0.45; o[P.chest] = 0.15;
        o[P.laF] = 0.9; o[P.raF] = 1.1; o[P.laA] = 0.35; o[P.raA] = 0.45; o[P.laE] = 0.5; o[P.raE] = 0.6;
        o[P.hPitch] = -0.2; o[P.life] = 0.4;
        break;
      case 'canopy': {
        o[P.ground] = 0; o[P.py] = this.pelvisH;
        o[P.laF] = 2.55; o[P.raF] = 2.55; o[P.laA] = 0.32; o[P.raA] = 0.32; o[P.laE] = 0.3; o[P.raE] = 0.3;
        const sway = Math.sin(t * 1.3);
        o[P.lhF] = 0.15 + 0.05 * sway; o[P.rhF] = 0.12 - 0.05 * sway; o[P.lk] = 0.28; o[P.rk] = 0.22;
        o[P.lan] = -0.4; o[P.ran] = -0.4;
        o[P.hPitch] = 0.15; o[P.life] = 0.6;
        break;
      }
      case 'flare': {
        o[P.ground] = 0; o[P.py] = this.pelvisH;
        const u = sm(seg(t, 0, 0.4));
        o[P.laF] = lerp(2.55, 0.45, u); o[P.raF] = lerp(2.55, 0.45, u); o[P.laA] = 0.35; o[P.raA] = 0.35; o[P.laE] = 0.3; o[P.raE] = 0.3;
        o[P.lhF] = lerp(0.15, 0.7, u); o[P.rhF] = lerp(0.12, 0.65, u); o[P.lk] = lerp(0.28, 0.35, u); o[P.rk] = lerp(0.22, 0.35, u);
        o[P.lan] = -0.2; o[P.ran] = -0.2; o[P.life] = 0.3;
        break;
      }
      case 'touchdown': {
        // Toe contact -> knee compression -> recovery.
        const toe = 1 - seg(t, 0, 0.1);
        const comp = Math.sin(Math.PI * seg(t, 0.08, 0.6));
        o[P.lan] = 0.35 * toe; o[P.ran] = 0.35 * toe;
        o[P.lhF] = 0.15 + 0.85 * comp; o[P.rhF] = 0.12 + 0.8 * comp;
        o[P.lk] = 0.1 + 1.35 * comp; o[P.rk] = 0.08 + 1.3 * comp;
        o[P.spine] = 0.35 * comp; o[P.chest] = 0.1 * comp;
        o[P.laF] = 0.45 + 0.4 * comp; o[P.raF] = 0.45 + 0.4 * comp; o[P.laA] = 0.35; o[P.raA] = 0.35; o[P.laE] = 0.4; o[P.raE] = 0.4;
        o[P.life] = 0.2;
        break;
      }
      case 'hangUp': {
        const up = Math.sin(Math.PI * seg(t, 0, 1.2));
        o[P.raF] = lerp(0.05, 2.9, up); o[P.raA] = 0.15; o[P.raE] = lerp(0.14, 0.35, up);
        o[P.laF] = lerp(0.05, 1.1, up * 0.6); o[P.laE] = 0.8 * up;
        o[P.hPitch] = -0.35 * up; o[P.life] = 0.4;
        break;
      }
    }
  }
}

/** Merge simple geometries (all non-indexed or all indexed are normalised to non-indexed). */
function mergeBoxes(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  let count = 0;
  for (const p of flat) count += p.attributes.position.count;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  let o = 0;
  for (const p of flat) {
    const pa = p.attributes.position as THREE.BufferAttribute;
    const na = p.attributes.normal as THREE.BufferAttribute | undefined;
    const ua = p.attributes.uv as THREE.BufferAttribute | undefined;
    for (let i = 0; i < pa.count; i++) {
      pos[(o + i) * 3] = pa.getX(i); pos[(o + i) * 3 + 1] = pa.getY(i); pos[(o + i) * 3 + 2] = pa.getZ(i);
      if (na) { nor[(o + i) * 3] = na.getX(i); nor[(o + i) * 3 + 1] = na.getY(i); nor[(o + i) * 3 + 2] = na.getZ(i); }
      if (ua) { uv[(o + i) * 2] = ua.getX(i); uv[(o + i) * 2 + 1] = ua.getY(i); }
    }
    o += pa.count;
  }
  for (const p of parts) p.dispose();
  for (const p of flat) p.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
