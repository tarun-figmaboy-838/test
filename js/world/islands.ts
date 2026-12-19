// Per-mission islands. Every post stands near the inner shore of its own island: a large, irregular landmass that
// grows outward from the route (away from the reef) and along the coast, as far as it can while keeping a clear
// channel of at least 10 m to every other island and open water under every rope span. Divers' islands are Maldives-
// style coral islands: very low and flat, white coral-sand beaches all round (wider on the lagoon side) and a dense
// core of coconut palms and scrub; they flood in stages. Relays sit on tiny sand-and-rock reef islets. Base is the one
// high, stable rocky headland, with the lighthouse. Every rope joint is natural rock, nothing built: each post stands
// on a steep karst pinnacle (a sea stack on the relays) whose flat summit ledge is at DECK_H over the standing area,
// with strata, rain streaks, moss at the foot and a path of cut steps spiralling down the side away from the ropes.
// Behind the ring a rock horn rises from the rim and curls over the ledge; a bolted steel plate under its tip holds
// the anchor ring exactly at the post's ring point, where the rope shoots to and latches. When an island floods, the
// sand and palms go under and the rock stays. Everything sits on a shallow reef platform (pale sand flats, turquoise
// lagoon, a line of breakers at the reef edge, then deep ocean). Procedural only: no texture files, no network.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Route } from '../game/route';
import { spanSag } from '../game/rope';
import { CABLE_H, DECK_H, DECK_HALF, HANG_H, STOP_BEFORE_RING, WIND, cablePoint, landingSpots, outwardWorld, postWorld, ringWorld } from './layout';

export type Theme = 'palm' | 'kite' | 'twin';

export interface IslandWorld {
  readonly group: THREE.Group;
  readonly shoreMap: THREE.CanvasTexture;
  readonly shoreRect: { x0: number; z0: number; size: number };
  /** World box (x, z) round all dry land, for framing a view of every island. */
  readonly landRect: { minX: number; maxX: number; minZ: number; maxZ: number };
  setFlood(perPickup: number[], tideLevel: number): void;
  setGateShut(f: number): void;
  setBeacons(f: number): void;
  update(dt: number, time: number, day: number): void;
  terraceSpots(): THREE.Vector3[];
  hookWorld(out: THREE.Vector3): THREE.Vector3;
  sandLanding(pickup: number): THREE.Vector3;
  sandbarWorld(out: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}

/** Per-island size report, stored on `group.userData.footprints` for previews and tests. */
export interface Footprint {
  vertex: number;
  kind: string;
  /** Extent along the post's outward direction (m). */
  along: number;
  /** Extent across it (m). */
  across: number;
  /** Dry land at mean tide (m²). */
  area: number;
  /** Narrowest water channel to any other island (m). */
  channel: number;
}

// ------------------------------------------------------------------ noise + random
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function vnoise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number, oct = 3): number {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += vnoise(x * f, z * f) * amp; f *= 2.03; amp *= 0.5; }
  return s;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

type Seg = [number, number, number, number];
function segDist(x: number, z: number, s: Seg): number {
  const abx = s[2] - s[0], abz = s[3] - s[1];
  const l2 = abx * abx + abz * abz;
  const t = l2 > 0 ? clamp01(((x - s[0]) * abx + (z - s[1]) * abz) / l2) : 0;
  return Math.hypot(x - (s[0] + abx * t), z - (s[1] + abz * t));
}

/** Approximate signed distance to an ellipse with semi-axes a, b (negative inside). */
function sdEllipse(u: number, v: number, a: number, b: number): number {
  const k0 = Math.hypot(u / a, v / b);
  const k1 = Math.hypot(u / (a * a), v / (b * b));
  return k1 < 1e-9 ? -Math.min(a, b) : (k0 * (k0 - 1)) / k1;
}

/** Squared Euclidean distance (in cells) from every cell to the nearest set cell (Felzenszwalb & Huttenlocher). */
function distanceTransform(mask: Uint8Array, n: number): Float32Array {
  const INF = 1e12;
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const pass = () => {
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const dq = q - v[k]; d[q] = dq * dq + f[v[k]]; }
  };
  const tmp = new Float64Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) f[x] = mask[y * n + x] ? 0 : INF;
    pass();
    for (let x = 0; x < n; x++) tmp[y * n + x] = d[x];
  }
  const out = new Float32Array(n * n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) f[y] = tmp[y * n + x];
    pass();
    for (let y = 0; y < n; y++) out[y * n + x] = d[y];
  }
  return out;
}

// ------------------------------------------------------------------ palettes
interface Palette {
  rockA: string; rockB: string; rockWet: string; grass: string; grassB: string; sand: string; sandWet: string; seabed: string;
  trunk: string; frond: string; frondB: string; scrub: string[]; drift: string; palms: number;
}

const PALETTES: Record<Theme, Palette> = {
  palm: {
    rockA: '#b5a78d', rockB: '#8f826b', rockWet: '#5a5348', grass: '#3d6a2a', grassB: '#668f3c', sand: '#f5f0e1', sandWet: '#d9cfb3',
    seabed: '#a9cdbd', trunk: '#8a7258', frond: '#4f8a35', frondB: '#77a845', scrub: ['#6f8f45', '#8aa257', '#a7a868', '#5d7c3e', '#b5a46e'],
    drift: '#bcb1a1', palms: 1,
  },
  kite: {
    rockA: '#a8674a', rockB: '#86503a', rockWet: '#4e3226', grass: '#3f6b2c', grassB: '#6c913f', sand: '#f4eee0', sandWet: '#d8ccb1',
    seabed: '#b1c7b1', trunk: '#86694f', frond: '#52853a', frondB: '#7aa046', scrub: ['#7d8a47', '#9a9a58', '#b3a165', '#687a3f', '#8f7a4f'],
    drift: '#b8a995', palms: 0.85,
  },
  twin: {
    rockA: '#7d776c', rockB: '#5f5a52', rockWet: '#3a3732', grass: '#3c6829', grassB: '#638c3b', sand: '#f2ede0', sandWet: '#d6cbb1',
    seabed: '#86a199', trunk: '#7d6650', frond: '#4c7f36', frondB: '#6e9a44', scrub: ['#5b6e3c', '#75824b', '#8d8a5c', '#4d603a', '#7b7350'],
    drift: '#a49a8c', palms: 0.75,
  },
};

// ------------------------------------------------------------------ shared wind uniforms
interface WindUniforms {
  uTime: { value: number };
  uWind: { value: THREE.Vector2 };
}

/** Sway in world space: displacement grows with (local height)^2 along the shared wind. */
function addSway(mat: THREE.Material, u: WindUniforms, amp: number, heightUnit: number, flutter = 0): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = u.uTime;
    shader.uniforms.uWind = u.uWind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;\nuniform vec2 uWind;`)
      .replace('#include <project_vertex>', /* glsl */ `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        vec4 swWorld = modelMatrix * mvPosition;
        float swH = clamp(position.y / ${heightUnit.toFixed(3)}, 0.0, 1.6);
        float swPh = swWorld.x * 0.05 + swWorld.z * 0.07;
        float swS = 0.55 + 0.35 * sin(uTime * 1.1 + swPh) + 0.15 * sin(uTime * 2.7 + swPh * 1.9);
        swWorld.xz += uWind * swH * swH * swS * ${amp.toFixed(3)};
        ${flutter > 0 ? `swWorld.y += sin(uTime * 6.0 + swPh * 3.0 + position.x * 9.0) * ${flutter.toFixed(3)} * swH;` : ''}
        mvPosition = viewMatrix * swWorld;
        gl_Position = projectionMatrix * mvPosition;`);
  };
}

// ------------------------------------------------------------------ small geometries
function colored(g: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const a: number[] = [];
  for (let i = 0; i < g.attributes.position.count; i++) a.push(c.r, c.g, c.b);
  g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3));
  return g;
}

/** Merge geometries that carry position + color (indexed or not); normals are recomputed by the caller. */
function mergeSimple(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  let off = 0;
  for (const g of list) {
    const p = g.attributes.position, c = g.attributes.color;
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.getX(i), c.getY(i), c.getZ(i)); }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + off);
    else for (let i = 0; i < p.count; i++) idx.push(i + off);
    off += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setIndex(idx);
  return out;
}

function palmTrunkGeometry(trunk: THREE.Color): THREE.BufferGeometry {
  const seg = 10, rad = 7;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const cx = 0.12 * t * t, r = 0.036 - 0.014 * t, ring = i % 2 === 0 ? 1 : 0.86;
    for (let j = 0; j <= rad; j++) {
      const a = (j / rad) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * r, t, Math.sin(a) * r);
      const k = ring * (0.9 + 0.1 * Math.sin(a * 3));
      col.push(trunk.r * k, trunk.g * k, trunk.b * k);
    }
  }
  for (let i = 0; i < seg; i++) for (let j = 0; j < rad; j++) {
    const a = i * (rad + 1) + j, b = a + rad + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function palmCrownGeometry(fa: THREE.Color, fb: THREE.Color, nut: THREE.Color): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const tx = 0.12, ty = 1;
  const blades = 12, steps = 7;
  const c = new THREE.Color();
  for (let k = 0; k < blades; k++) {
    const th = (k / blades) * Math.PI * 2 + (k % 2) * 0.2;
    const dx = Math.cos(th), dz = Math.sin(th), px = -dz, pz = dx;
    const len = 0.36 + (k % 3) * 0.05;
    const base = pos.length / 3;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const along = u * len;
      const y = ty + 0.16 * u - 0.36 * u * u;
      const w = 0.075 * Math.sin(Math.PI * Math.min(1, u * 1.1)) + 0.004;
      const cx = tx + dx * along, cz = dz * along;
      pos.push(cx + px * w, y - w * 0.25, cz + pz * w, cx - px * w, y - w * 0.25, cz - pz * w);
      c.copy(fa).lerp(fb, u * 0.8 + (k % 2) * 0.1);
      col.push(c.r, c.g, c.b, c.r * 0.85, c.g * 0.85, c.b * 0.85);
    }
    for (let s = 0; s < steps; s++) {
      const a = base + s * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const parts: THREE.BufferGeometry[] = [g];
  for (let i = 0; i < 3; i++) {
    const s = new THREE.SphereGeometry(0.022, 6, 4);
    s.translate(tx + Math.cos(i * 2.1) * 0.025, ty - 0.03, Math.sin(i * 2.1) * 0.025);
    parts.push(colored(s, nut));
  }
  const out = mergeSimple(parts);
  out.computeVertexNormals();
  return out;
}

/** A tuft of beach grass / low scrub, 1 unit tall; vertex colours darken toward the base. */
function scrubGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], nor: number[] = [];
  const blades = 9;
  for (let k = 0; k < blades; k++) {
    const th = (k / blades) * Math.PI * 2 + hash2(k, 3) * 0.7;
    const lean = 0.18 + hash2(k, 7) * 0.32, h = 0.55 + hash2(k, 11) * 0.45, w = 0.05 + hash2(k, 5) * 0.03;
    const dx = Math.cos(th), dz = Math.sin(th);
    const bx = dx * 0.06, bz = dz * 0.06;
    pos.push(bx - dz * w, 0, bz + dx * w, bx + dz * w, 0, bz - dx * w, dx * lean, h, dz * lean);
    col.push(0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 1.05, 1.05, 1.05);
    nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

function boulderGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.78 + 0.4 * hash2(x * 3.1 + z * 1.7, y * 2.3 - z);
    p.setXYZ(i, x * k, Math.max(-0.35, y * k), z * k);
  }
  g.computeVertexNormals();
  return g;
}

function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,245,210,1)');
  grad.addColorStop(0.25, 'rgba(255,214,140,0.6)');
  grad.addColorStop(1, 'rgba(255,190,90,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Static meshes merged per material: one draw call per material for every gantry, deck and stilt. */
class Batch {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  add(geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4): void {
    const g = geo.clone().applyMatrix4(m);
    const list = this.parts.get(mat);
    if (list) list.push(g); else this.parts.set(mat, [g]);
  }
  build(parent: THREE.Object3D, cast: (m: THREE.Material) => boolean, own: (g: THREE.BufferGeometry) => void): void {
    for (const [mat, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) continue;
      own(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast(mat);
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
    this.parts.clear();
  }
}

// ------------------------------------------------------------------ islands
type Kind = 'base' | 'diver' | 'relay' | 'bar';

interface Isle {
  kind: Kind;
  vertex: number;
  pickup: number;
  px: number; pz: number;
  ox: number; oz: number;
  cx: number; cz: number;
  A: number; B: number; bend: number; egg: number; amp: number; seed: number; H: number;
  skel: Seg;
  keep: ((x: number, z: number) => number) | null;
  shelf: Seg | null;
  lx: number; lz: number; hL: number;
  gx0: number; gz0: number; nx: number; nz: number;
  F: Float32Array; Ht: Float32Array;
  maxH: number;
  root: THREE.Group;
  flood: number;
  sink: number;
  terrainMat: THREE.MeshStandardMaterial | null;
  foamMat: THREE.ShaderMaterial | null;
  foam: THREE.Mesh | null;
  landing: THREE.Vector3 | null;
}

interface Bucket {
  palms: THREE.Matrix4[];
  scrub: THREE.Matrix4[]; scrubC: THREE.Color[];
  drift: THREE.Matrix4[];
  rocks: THREE.Matrix4[]; rocksC: THREE.Color[];
}
const newBucket = (): Bucket => ({ palms: [], scrub: [], scrubC: [], drift: [], rocks: [], rocksC: [] });

const FOAM_VERT = /* glsl */ `
  attribute float aH;
  uniform float uLevel;
  varying float vH;
  varying vec2 vXZ;
  void main() {
    vH = aH;
    vec4 wp = modelMatrix * vec4(position.x, uLevel, position.z, 1.0);
    vXZ = wp.xz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const FOAM_FRAG = /* glsl */ `
  uniform float uSink, uTide, uTime, uAmt;
  varying float vH;
  varying vec2 vXZ;
  float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    float dh = vH - uSink - uTide;
    if (dh > 0.05 || dh < -1.3) discard;
    float edge = smoothstep(-0.9, -0.02, dh);
    float n = vn(vXZ * 0.8 + vec2(uTime * 0.21, -uTime * 0.17)) * 0.7 + vn(vXZ * 2.3 - uTime * 0.3) * 0.3;
    float lap = 0.5 + 0.5 * sin(uTime * 1.4 + vXZ.x * 0.09 + vXZ.y * 0.06);
    float a = edge * smoothstep(0.3, 0.75, n + lap * 0.25) * uAmt;
    if (a < 0.01) discard;
    gl_FragColor = vec4(0.97, 0.99, 1.0, a * 0.85);
  }`;

// ------------------------------------------------------------------ build
export function buildIslands(route: Route, theme: Theme, tier: 'high' | 'low'): IslandWorld {
  const PAL = PALETTES[theme];
  const hi = tier === 'high';
  const twin = theme === 'twin';
  const group = new THREE.Group();
  group.name = `islands-${route.id}`;
  let seedN = 7;
  for (const ch of route.id) seedN = (seedN * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = rng(seedN);
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => { disposables.push(x); return x; };
  const wind: WindUniforms = { uTime: { value: 0 }, uWind: { value: new THREE.Vector2(WIND.x, WIND.z) } };
  const C = (hex: string) => new THREE.Color(hex);
  const TOP = DECK_H - 0.35;
  const CELL = hi ? 1.5 : 2.5;
  const Y = new THREE.Vector3(0, 1, 0);
  const yawQ = (yaw: number) => new THREE.Quaternion().setFromAxisAngle(Y, yaw);
  const yawOf = (d: { x: number; z: number }) => Math.atan2(-d.z, d.x);

  // ---------------------------------------------------------- posts, cables, constraints
  const posts = route.posts.map((p) => {
    const c = postWorld(route, p.index);
    const out = outwardWorld(route, p.index);
    return { post: p, c, ring: ringWorld(route, p.index), out, side: new THREE.Vector3(-out.z, 0, out.x) };
  });
  const n = posts.length;
  const neighbourDirs = (v: number) => route.edges.filter((e) => e.from === v || e.to === v)
    .map((e) => posts[e.from === v ? e.to : e.from].c.clone().sub(posts[v].c).setY(0).normalize());
  const poly = posts.map((p) => [p.c.x, p.c.z] as [number, number]);
  const polySegs: Seg[] = poly.map((a, i) => [a[0], a[1], poly[(i + 1) % n][0], poly[(i + 1) % n][1]]);
  const inPoly = (x: number, z: number) => {
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  const polyDist = (x: number, z: number) => { let d = Infinity; for (const s of polySegs) d = Math.min(d, segDist(x, z, s)); return d; };

  const cables = route.edges.map((e) => {
    const a = posts[e.from].ring, b = posts[e.to].ring;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    return { a, b, len, sag: spanSag(a.distanceTo(b)), seg: [a.x, a.z, b.x, b.z] as Seg };
  });
  const distCables = (x: number, z: number) => { let d = Infinity; for (const c of cables) d = Math.min(d, segDist(x, z, c.seg)); return d; };
  // The open-water part of every span: all of it except 12 m at each end, where the posts' own islands begin.
  // SEP: half the narrowest channel between two islands. Wide enough that nobody could wade or swim across.
  const NEAR = 12, WC = 7, SEP = 14;
  const waterParts: Seg[] = cables.filter((c) => c.len > NEAR * 2 + 2).map((c) => {
    const dx = (c.b.x - c.a.x) / c.len, dz = (c.b.z - c.a.z) / c.len;
    return [c.a.x + dx * NEAR, c.a.z + dz * NEAR, c.b.x - dx * NEAR, c.b.z - dz * NEAR];
  });
  /** Highest ground allowed at (x, z) so a hanging rider's feet clear it by at least 0.6 m (over open ground). */
  const carveCap = (x: number, z: number) => {
    let cap = Infinity;
    for (const c of cables) {
      const abx = c.b.x - c.a.x, abz = c.b.z - c.a.z;
      const u = clamp01(((x - c.a.x) * abx + (z - c.a.z) * abz) / (c.len * c.len));
      const along = u * c.len;
      if (along < 2 || c.len - along < 2) continue;
      const d = Math.hypot(x - (c.a.x + abx * u), z - (c.a.z + abz * u));
      if (d > 8) continue;
      const cy = CABLE_H - 4 * c.sag * u * (1 - u);
      cap = Math.min(cap, cy - HANG_H - 0.6 + Math.max(0, d - 1.2) * 1.5);
    }
    return cap;
  };

  // ---------------------------------------------------------- island specs
  const isles: Isle[] = [];
  const mkIsle = (o: Partial<Isle> & Pick<Isle, 'kind' | 'px' | 'pz' | 'ox' | 'oz' | 'cx' | 'cz' | 'A' | 'B' | 'H' | 'amp' | 'skel'>): Isle => ({
    vertex: -1, pickup: -1, bend: 0, egg: 0, seed: rand() * 200, keep: null, shelf: null, lx: 0, lz: 0, hL: 0,
    gx0: 0, gz0: 0, nx: 0, nz: 0, F: new Float32Array(0), Ht: new Float32Array(0), maxH: 0, root: group, flood: 0, sink: 0,
    terrainMat: null, foamMat: null, foam: null, landing: null, ...o,
  });

  for (const p of posts) {
    const kind = p.post.kind;
    const sum = neighbourDirs(p.post.index).reduce((s, d) => s.add(d), new THREE.Vector3());
    const reflex = sum.dot(p.out) > 0.05;
    const r1 = rand(), r2 = rand(), r3 = rand();
    let A: number, B: number, H: number, amp: number;
    // Real atoll scale: diver islands run 90-130 m along the rim, the Base headland is a sizeable hill, relays are islets.
    if (kind === 'base') { A = 50; B = 36; H = 15; amp = 17; }
    else if (kind === 'diver') { A = (reflex ? 52 : 45) + 13 * r1; B = A * (reflex ? 0.42 : 0.44 + 0.12 * r2); H = 1.5 + 1.1 * r3; amp = 17; }
    else { A = (reflex ? 17 : 14) + 3 * r1; B = A * 0.7; H = (twin ? 1.7 : 1.4) + 0.6 * r3; amp = 6; }
    const Dc = A - (kind === 'base' ? 6 : 5);
    const { x: px, z: pz } = p.c, { x: ox, z: oz } = p.out;
    const s = mkIsle({
      kind, vertex: p.post.index, pickup: kind === 'diver' ? (p.post.pickup as number) : -1, px, pz, ox, oz,
      cx: px + ox * Dc, cz: pz + oz * Dc, A, B, H, amp, bend: (rand() - 0.5) * 0.7, egg: (rand() - 0.3) * 0.45,
      skel: [px, pz, px + ox * (Dc + 0.6 * A), pz + oz * (Dc + 0.6 * A)],
    });
    if (kind === 'base') {
      s.shelf = [px - ox, pz - oz, px + ox * 10.5, pz + oz * 10.5];
      s.lx = px + ox * 22 + p.side.x * 2; s.lz = pz + oz * 22 + p.side.z * 2;
      const sh = s.shelf;
      s.keep = (x, z) => Math.min(segDist(x, z, sh) - 7, Math.hypot(x - s.lx, z - s.lz) - 7.5);
    } else {
      // the anchor tower always stands on dry ground
      const kx = px + ox * 1.2, kz = pz + oz * 1.2;
      s.keep = (x, z) => Math.hypot(x - kx, z - kz) - 6.3;
    }
    isles.push(s);
  }
  const routeIsles = isles.slice();

  const shapeF = (s: Isle, x: number, z: number) => {
    const dx = x - s.cx, dz = z - s.cz;
    const u = dx * s.ox + dz * s.oz;
    let v = -dx * s.oz + dz * s.ox;
    v -= s.bend * s.B * (u / s.A) * (u / s.A);
    const b = Math.max(3, s.B * (1 + s.egg * (u / s.A)));
    return sdEllipse(u, v, s.A, b)
      + (fbm(x * 0.035 + s.seed, z * 0.035 - s.seed, 3) - 0.44) * s.amp
      + (fbm(x * 0.13 + 5.2, z * 0.13 + s.seed, 2) - 0.38) * s.amp * 0.3;
  };
  /** Signed distance to the island's coast (negative on land), with every layout constraint applied. */
  const islandF = (s: Isle, x: number, z: number) => {
    let f = shapeF(s, x, z);
    if (s.vertex >= 0) {
      // open water under every span, narrowing near the posts so each island stays joined to its tower
      for (const w of waterParts) {
        const abx = w[2] - w[0], abz = w[3] - w[1], l2 = abx * abx + abz * abz;
        const t = clamp01(((x - w[0]) * abx + (z - w[1]) * abz) / l2);
        const taper = smooth(0, 10, Math.min(t, 1 - t) * Math.sqrt(l2));
        f = Math.max(f, 2.5 + (WC - 2.5 + 3 * vnoise(x * 0.06 + 1.7, z * 0.06)) * taper - segDist(x, z, w));
      }
      // a deep channel of at least 2*SEP to every other island: 1-Lipschitz bisector of the two skeletons, offset by SEP
      const di = segDist(x, z, s.skel);
      for (const o of routeIsles) if (o !== s) f = Math.max(f, SEP + 2 * vnoise(x * 0.05, z * 0.05 + 9) + (di - segDist(x, z, o.skel)) / 2);
      // islands grow away from the reef: almost no land inside the route
      if (inPoly(x, z)) f = Math.max(f, 3 - polyDist(x, z));
      if (s.keep) f = Math.min(f, s.keep(x, z));
    }
    return f;
  };

  /** Beach width: 3.5–7.5 m, wider on the lagoon side (toward the reef interior). */
  const beachW = (s: Isle, x: number, z: number) => {
    const lag = clamp01(((s.cx - x) * s.ox + (s.cz - z) * s.oz) / (s.A * 0.7));
    return 3.5 + 4 * fbm(x * 0.045 + 7.1, z * 0.045 - 2.3, 2) + 7 * lag;
  };
  const sandH = (s: Isle, x: number, z: number, din: number) => {
    const wb = beachW(s, x, z);
    const beach = 0.55 * Math.pow(smooth(0, wb, din), 0.8);
    const core = smooth(wb * 0.8, wb + 10, din) * (0.75 + 0.5 * fbm(x * 0.04 + 3.3, z * 0.04 + 1.1, 3));
    const dunes = (fbm(x * 0.16, z * 0.16, 2) - 0.38) * 0.35 * smooth(wb * 0.5, wb + 5, din);
    return Math.min(2.5, Math.max(0.04 * Math.min(1, din), beach + (s.H - 0.55) * core + dunes));
  };
  /** Relay islet: a sand apron around a low crown of reef rock. */
  const relayH = (s: Isle, x: number, z: number, din: number) => {
    const apron = 0.5 * smooth(0, 3.5, din);
    const crown = s.H * smooth(2.5, 8, din) * (0.55 + 0.9 * fbm(x * 0.09 + 2, z * 0.09, 3))
      + (fbm(x * 0.35, z * 0.35, 2) - 0.38) * 0.8 * smooth(2.5, 5, din);
    return Math.max(0.04 * Math.min(1, din), apron + crown);
  };
  const terrace = (h: number) => {
    const q = 0.75, k = h / q, fl = Math.floor(k);
    return (fl + smooth(0.78, 1, k - fl)) * q;
  };
  const heightAt = (s: Isle, x: number, z: number, F: number) => {
    if (F > 0) return s.kind === 'base' ? Math.max(-3, -1.3 * F) : Math.max(-1.8, -0.45 * F);
    const din = -F;
    let h: number;
    if (s.kind === 'bar') h = 0.38 * smooth(0, 3.5, din);
    else if (s.kind === 'diver') h = sandH(s, x, z, din);
    else if (s.kind === 'relay') h = relayH(s, x, z, din);
    else {
      // A limestone hill, not a mesa: a short sea cliff, then slopes that keep rising inland to a rounded crown.
      const top = 12.5 + 7 * fbm(x * 0.028 + 1.3, z * 0.028 + 4.1, 3);
      const cliff = 0.42 * top * (1 - Math.exp(-din / 2.2));
      const slope = 0.72 * top * smooth(3, 26 + 10 * fbm(x * 0.05 + 8, z * 0.05, 2), din);
      h = cliff + slope + (fbm(x * 0.11, z * 0.11, 2) - 0.38) * 1.6 * smooth(0.5, 4, din) + (fbm(x * 0.3 + 2, z * 0.3, 2) - 0.4) * 0.6;
      if (twin && h > 1.2) h = terrace(h);
      const w = smooth(7, 12, segDist(x, z, s.shelf as Seg));
      h = TOP + (h - TOP) * w;
      h = s.hL + (h - s.hL) * smooth(4.2, 7.5, Math.hypot(x - s.lx, z - s.lz));
    }
    return Math.min(h, carveCap(x, z));
  };

  const fillGrid = (s: Isle) => {
    const ext = Math.max(s.A, s.B * (1 + Math.abs(s.egg))) + Math.abs(s.bend) * s.B + s.amp * 0.6 + 12;
    s.gx0 = s.cx - ext; s.gz0 = s.cz - ext;
    s.nx = s.nz = Math.ceil((ext * 2) / CELL) + 1;
    s.F = new Float32Array(s.nx * s.nz);
    s.Ht = new Float32Array(s.nx * s.nz);
    if (s.kind === 'base') {
      const top = 12.5 + 7 * fbm(s.lx * 0.028 + 1.3, s.lz * 0.028 + 4.1, 3);
      s.hL = twin ? terrace(top * 0.95) : top * 0.95;
    }
    let maxH = 0;
    for (let j = 0; j < s.nz; j++) for (let i = 0; i < s.nx; i++) {
      const x = s.gx0 + i * CELL, z = s.gz0 + j * CELL, k = j * s.nx + i;
      const f = islandF(s, x, z);
      s.F[k] = f;
      const h = heightAt(s, x, z, f);
      s.Ht[k] = h;
      if (f < 0) maxH = Math.max(maxH, h);
    }
    s.maxH = maxH;
  };
  const sampleGrid = (s: Isle, arr: Float32Array, x: number, z: number, outside: number) => {
    const fx = (x - s.gx0) / CELL, fz = (z - s.gz0) / CELL;
    if (fx < 0 || fz < 0 || fx > s.nx - 1 || fz > s.nz - 1) return outside;
    const i = Math.min(s.nx - 2, Math.floor(fx)), j = Math.min(s.nz - 2, Math.floor(fz));
    const tx = fx - i, tz = fz - j, k = j * s.nx + i;
    return (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - tz) + (arr[k + s.nx] * (1 - tx) + arr[k + s.nx + 1] * tx) * tz;
  };
  const coastPoints = (s: Isle, stride = 2) => {
    const pts: [number, number][] = [];
    for (let j = 1; j < s.nz - 1; j += stride) for (let i = 1; i < s.nx - 1; i += stride) {
      const k = j * s.nx + i;
      if (s.F[k] < 0 && (s.F[k - 1] >= 0 || s.F[k + 1] >= 0 || s.F[k - s.nx] >= 0 || s.F[k + s.nx] >= 0)) pts.push([s.gx0 + i * CELL, s.gz0 + j * CELL]);
    }
    return pts;
  };

  routeIsles.forEach(fillGrid);
  const routeCoast = routeIsles.map((s) => coastPoints(s, 1));
  const allRouteCoast = routeCoast.flat();
  const nearestRouteLand = (x: number, z: number) => { let d = Infinity; for (const [a, b] of allRouteCoast) d = Math.min(d, Math.hypot(a - x, b - z)); return d; };

  // ---------------------------------------------------------- the low sandbar a wave covers (beyond pickup 0's island)
  const firstDiver = routeIsles.find((s) => s.pickup === 0) ?? routeIsles[1];
  let tip = 0;
  for (let t = 0; t < 280; t += 1) if (sampleGrid(firstDiver, firstDiver.F, firstDiver.px + firstDiver.ox * t, firstDiver.pz + firstDiver.oz * t, 9) < 0) tip = t;
  const sdx = -firstDiver.oz, sdz = firstDiver.ox;
  let barX = 0, barZ = 0;
  for (let k = 0; k < 8; k++) {
    const t = tip + 12 + k * 4, s = (rand() - 0.5) * 6;
    barX = firstDiver.px + firstDiver.ox * t + sdx * s;
    barZ = firstDiver.pz + firstDiver.oz * t + sdz * s;
    if (nearestRouteLand(barX, barZ) > 16 && distCables(barX, barZ) > 20) break;
  }
  const bar = mkIsle({
    kind: 'bar', px: barX, pz: barZ, ox: sdx, oz: sdz, cx: barX, cz: barZ, A: 5, B: 1.8, H: 0.38, amp: 1.4,
    bend: 0.3, skel: [barX, barZ, barX, barZ],
  });
  fillGrid(bar);
  isles.push(bar);

  // ---------------------------------------------------------- terrain meshes (vertex coloured)
  const Csand = C(PAL.sand), CsandWet = C(PAL.sandWet), Cseabed = C(PAL.seabed), Cgrass = C(PAL.grass), CgrassB = C(PAL.grassB);
  const CrockA = C(PAL.rockA), CrockB = C(PAL.rockB), CrockWet = C(PAL.rockWet), Clitter = C('#7d6b4a');
  const tA = new THREE.Color(), tB = new THREE.Color();
  const rockColour = (x: number, z: number, h: number, out: THREE.Color) => {
    out.copy(CrockA).lerp(CrockB, smooth(0.3, 0.65, fbm(x * 0.2, z * 0.2, 2)));
    // bedding planes: bands of lighter and darker limestone that wander a little, plus fine grain
    out.multiplyScalar(0.8 + 0.12 * Math.sin(h * 2.1 + vnoise(x * 0.12, z * 0.12) * 1.6) + 0.08 * Math.sin(h * 7.3 + vnoise(x * 0.5, z * 0.5) * 2)
      + 0.1 * (vnoise(x * 1.3, z * 1.3) - 0.5));
    if (h < 1.2) out.lerp(CrockWet, smooth(1.2, 0.0, h) * 0.8);
    return out;
  };
  const colourAt = (s: Isle, x: number, z: number, h: number, din: number, slope: number, out: THREE.Color) => {
    out.copy(Csand).multiplyScalar(0.92 + 0.12 * vnoise(x * 0.45, z * 0.45));
    if (h < 0.42) out.lerp(CsandWet, smooth(0.42, 0.06, h));
    if (h < -0.05) out.lerp(Cseabed, smooth(-0.05, -0.9, h));
    const patch = smooth(0.3, 0.55, fbm(x * 0.07 + 9, z * 0.07 - 3, 2));
    let g = 0, r = 0;
    if (s.kind === 'diver') {
      const wb = beachW(s, x, z);
      g = smooth(wb + 0.5, wb + 4, din) * (0.7 + 0.3 * patch);
      r = smooth(0.9, 1.5, slope) * 0.5;
    } else if (s.kind === 'relay') {
      r = Math.max(smooth(0.6, 1.0, h), smooth(0.6, 1.1, slope));
    } else if (s.kind === 'base') {
      g = smooth(1.0, 0.45, slope) * smooth(0.3, 2, din) * smooth(1.5, 3.5, h) * (0.75 + 0.25 * patch);
      r = Math.max(smooth(0.75, 1.2, slope), smooth(0.5, 1.6, h) * (1 - g) * 0.7);
    }
    tA.copy(Cgrass).lerp(CgrassB, vnoise(x * 0.11 + 4, z * 0.11) * 0.7 + 0.3 * patch);
    // forest floor, not lawn: sandy soil and brown palm litter show through in drifts, darker in the shade of the core
    if (s.kind === 'diver') {
      tA.lerp(Clitter, 0.5 * smooth(0.32, 0.68, fbm(x * 0.14 + 1.3, z * 0.14 + 2.1, 3)));
      tA.lerp(Csand, 0.25 * smooth(0.4, 0.75, fbm(x * 0.3 + 7, z * 0.3 - 1, 2)));
      tA.multiplyScalar(0.92 - 0.22 * smooth(4, 16, din - beachW(s, x, z)) + 0.08 * (vnoise(x * 0.9, z * 0.9) - 0.5));
    }
    out.lerp(tA, Math.min(1, g) * 0.95);
    out.lerp(rockColour(x, z, h, tB), clamp01(r));
    return out;
  };
  const terrainGeometry = (s: Isle, withFoam: boolean) => {
    const used = new Int32Array(s.nx * s.nz).fill(-1);
    const pos: number[] = [], col: number[] = [], hs: number[] = [], idx: number[] = [];
    const c = new THREE.Color();
    const vid = (i: number, j: number) => {
      const k = j * s.nx + i;
      if (used[k] < 0) {
        used[k] = pos.length / 3;
        const x = s.gx0 + i * CELL, z = s.gz0 + j * CELL, h = s.Ht[k];
        pos.push(x, h, z);
        hs.push(h);
        const i0 = Math.max(0, i - 1), i1 = Math.min(s.nx - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(s.nz - 1, j + 1);
        const gx = (s.Ht[j * s.nx + i1] - s.Ht[j * s.nx + i0]) / ((i1 - i0) * CELL);
        const gz = (s.Ht[j1 * s.nx + i] - s.Ht[j0 * s.nx + i]) / ((j1 - j0) * CELL);
        colourAt(s, x, z, h, -s.F[k], Math.hypot(gx, gz), c);
        col.push(c.r, c.g, c.b);
      }
      return used[k];
    };
    for (let j = 0; j < s.nz - 1; j++) for (let i = 0; i < s.nx - 1; i++) {
      const k = j * s.nx + i;
      if (Math.min(s.F[k], s.F[k + 1], s.F[k + s.nx], s.F[k + s.nx + 1]) > 2.5) continue;
      const a = vid(i, j), b = vid(i + 1, j), cc = vid(i, j + 1), d = vid(i + 1, j + 1);
      if ((i + j) % 2) idx.push(a, cc, b, b, cc, d);
      else idx.push(a, cc, d, a, d, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    let foam: THREE.BufferGeometry | null = null;
    if (withFoam) {
      foam = new THREE.BufferGeometry();
      const flat = pos.slice();
      for (let i = 1; i < flat.length; i += 3) flat[i] = 0;
      foam.setAttribute('position', new THREE.Float32BufferAttribute(flat, 3));
      foam.setAttribute('aH', new THREE.Float32BufferAttribute(hs, 1));
      foam.setIndex(idx.slice());
    }
    return { g, foam };
  };

  const staticTerrain: THREE.BufferGeometry[] = [];
  const terrainMatStatic = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
  const sinking: Isle[] = [];
  for (const s of isles) {
    const sinks = s.kind === 'diver' || s.kind === 'bar';
    const { g, foam } = terrainGeometry(s, s.kind === 'diver');
    if (!sinks) { staticTerrain.push(g); continue; }
    s.root = new THREE.Group();
    s.root.name = s.kind === 'bar' ? 'sandbar' : `isle-${s.vertex}`;
    group.add(s.root);
    sinking.push(s);
    const mat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 }));
    s.terrainMat = mat;
    const mesh = new THREE.Mesh(own(g), mat);
    mesh.receiveShadow = true;
    s.root.add(mesh);
    if (foam) {
      const fm = own(new THREE.ShaderMaterial({
        vertexShader: FOAM_VERT, fragmentShader: FOAM_FRAG, transparent: true, depthWrite: false,
        uniforms: { uSink: { value: 0 }, uTide: { value: 0 }, uTime: { value: 0 }, uAmt: { value: 0 }, uLevel: { value: 0.14 } },
      }));
      const fmesh = new THREE.Mesh(own(foam), fm);
      fmesh.visible = false;
      fmesh.frustumCulled = false;
      s.foam = fmesh;
      s.foamMat = fm;
      group.add(fmesh);
    }
  }
  if (staticTerrain.length) {
    const g = own(mergeSimple(staticTerrain));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, terrainMatStatic);
    mesh.receiveShadow = true;
    mesh.castShadow = hi;
    group.add(mesh);
  }

  // ---------------------------------------------------------- rock peaks: every rope joint is a natural summit
  // Each post stands on a steep pinnacle whose flat summit ledge is exactly at DECK_H over the old standing area
  // (DECK_HALF), so every standing, clipping and landing spot is unchanged. Polar heightfield round the post: a flat
  // ledge, a sheer rim, cliffs that flare into a talus apron, strata ledges, and a shelf of cut steps spiralling down
  // the side away from the ropes. Wherever a rope passes, the rock stays under the riders' feet (carveCap).
  const base = posts[0];
  const baseIsle = routeIsles[0];
  const terraceC = new THREE.Vector3(base.c.x + base.out.x * 7.2, DECK_H, base.c.z + base.out.z * 7.2);
  const hookPos = new THREE.Vector3(base.c.x + base.out.x * 10.6 + base.side.x * 2.6, DECK_H + 1.9, base.c.z + base.out.z * 10.6 + base.side.z * 2.6);
  const TAU = Math.PI * 2;
  const islandGround = (x: number, z: number) => { let h = -5; for (const s of isles) h = Math.max(h, sampleGrid(s, s.Ht, x, z, -5)); return h; };
  interface Peak {
    vi: number; kind: Kind | 'terrace';
    c: THREE.Vector3; out: THREE.Vector3; side: THREE.Vector3; back: THREE.Vector3; side2: THREE.Vector3;
    seed: number; Wb: number; cliff: number; foot: number; top: number; disc: number; anchorD: number; footR: number;
    path: { aTop: number; sign: number; span: number; yEnd: number } | null;
    crag: { th: number; d: number; h: number } | null;
    clip: ((x: number, z: number) => boolean) | null;
  }
  /** The anchor rock's foot stands this far behind the ring, on the ledge. */
  const ANCHOR_D = 0.95, ANCHOR_FOOT = 0.75;
  const SE_A = DECK_HALF.along + 0.7, SE_B = DECK_HALF.across + 0.7, SE_P = 3.6, PROF = 1.4;
  const angNoise = (pk: Peak, th: number, f: number, o = 0) => vnoise(Math.cos(th) * f + pk.seed + o, Math.sin(th) * f - pk.seed + o * 0.7);
  /** Distance from the post to the summit rim in direction th: always outside the standing area. */
  const rimAt = (pk: Peak, th: number) => {
    const dx = Math.cos(th), dz = Math.sin(th);
    let r: number, minR: number;
    if (pk.disc > 0) {
      minR = pk.disc;
      r = pk.disc + 0.4 * angNoise(pk, th, 2.5);
    } else {
      const ca = Math.abs(dx * pk.out.x + dz * pk.out.z), cb = Math.abs(dx * pk.side.x + dz * pk.side.z);
      minR = Math.min(DECK_HALF.along / Math.max(1e-6, ca), DECK_HALF.across / Math.max(1e-6, cb)) + 0.12;
      r = Math.pow(Math.pow(ca / SE_A, SE_P) + Math.pow(cb / SE_B, SE_P), -1 / SE_P) + 0.8 * angNoise(pk, th, 2.2) + 0.45 * angNoise(pk, th, 5.5, 3);
    }
    if (pk.clip) while (r > minR && pk.clip(pk.c.x + dx * r, pk.c.z + dz * r)) r -= 0.1;
    return Math.max(r, minR);
  };
  /** Cliff-to-foot width: buttresses and gullies round the peak. */
  const flankW = (pk: Peak, th: number) => pk.Wb * (0.62 + 0.75 * angNoise(pk, th, 1.3, 11) + 0.35 * (angNoise(pk, th, 6, 17) - 0.5));
  const pathY = (pk: Peak, th: number) => {
    const p = pk.path;
    if (!p) return null;
    const d = ((((th - p.aTop) * p.sign) % TAU) + TAU) % TAU;
    return d > p.span ? null : pk.top - (pk.top - p.yEnd) * (d / p.span);
  };
  const flankF = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(1 - Math.max(0, t), PROF));
  /** The smooth mountain profile: a short sheer cliff under the rim, then a slope that eases into a scree apron. */
  const profileH = (pk: Peak, th: number, rho: number, rim: number, W: number) => {
    const top = pk.top - 0.22, cd = pk.cliff * (0.6 + 0.8 * angNoise(pk, th, 3, 23));
    return top - cd * smooth(0, 1.1, rho - rim) - (top - cd - pk.foot) * flankF((rho - rim) / W);
  };
  /** Where the profile reaches height y (the path shelf follows it round). */
  const profileRho = (pk: Peak, th: number, y: number, rim: number, W: number) => {
    let lo = rim, hi2 = rim + W;
    for (let i = 0; i < 22; i++) { const m = (lo + hi2) / 2; if (profileH(pk, th, m, rim, W) > y) lo = m; else hi2 = m; }
    return (lo + hi2) / 2;
  };
  /** The standing area: kept dead flat at the summit height and never carved. */
  const onLedge = (pk: Peak, x: number, z: number) => {
    const dx = x - pk.c.x, dz = z - pk.c.z;
    if (pk.disc > 0) return Math.hypot(dx, dz) < pk.disc - 0.3;
    return Math.abs(dx * pk.out.x + dz * pk.out.z) < DECK_HALF.along + 0.15 && Math.abs(dx * pk.side.x + dz * pk.side.z) < DECK_HALF.across + 0.15;
  };
  interface PeakSample { h: number; shelf: number; t: number }
  const peakAt = (pk: Peak, rho: number, th: number, res: PeakSample = { h: 0, shelf: 0, t: -1 }): PeakSample => {
    const x = pk.c.x + Math.cos(th) * rho, z = pk.c.z + Math.sin(th) * rho;
    const rim = rimAt(pk, th);
    const flat = onLedge(pk, x, z);
    res.shelf = 0;
    if (rho <= rim) {
      res.t = -1;
      res.h = flat ? pk.top : pk.top + (vnoise(x * 0.9, z * 0.9) - 0.5) * 0.12 - 0.22 * smooth(rim - 0.6, rim, rho);
    } else {
      const W = flankW(pk, th);
      const t = (rho - rim) / W;
      let h = profileH(pk, th, rho, rim, W);
      const yp = pathY(pk, th);
      const rp = yp !== null ? profileRho(pk, th, yp, rim, W) : 0;
      const nearPath = yp !== null ? 1 - smooth(1, 2.5, Math.abs(rho - rp)) : 0;
      // buttresses and hollows, then bedding planes weathered into small ledges
      h += (fbm(x * 0.11 + pk.seed, z * 0.11 - pk.seed, 3) - 0.45) * 3.4 * smooth(0.04, 0.22, t) * (1 - smooth(0.7, 1, t)) * (1 - nearPath);
      const q = 1.25, k = (h - pk.foot) / q, fl = Math.floor(k);
      h += (pk.foot + (fl + smooth(0.6, 1, k - fl)) * q - h) * 0.4 * smooth(0.02, 0.15, t) * (1 - smooth(0.75, 1, t));
      if (yp !== null) {
        const w = 1 - smooth(0.7, 1.05, Math.abs(rho - rp));
        if (w > 0) { h += (yp - 0.2 - h) * w; res.shelf = w; }
      }
      res.t = t;
      res.h = h;
    }
    if (!flat) res.h = Math.min(res.h, carveCap(x, z));
    return res;
  };
  const inTerrace = (x: number, z: number) => Math.hypot(x - terraceC.x, z - terraceC.z) < 4.55;
  const peaks: Peak[] = posts.map(({ post, c, out, side }, vi) => {
    const dirs = neighbourDirs(post.index);
    const back = dirs.reduce((s, d) => s.sub(d), new THREE.Vector3());
    if (back.length() < 0.2) back.copy(out); else back.normalize();
    const kind = post.kind as Kind;
    return {
      vi, kind, c: c.clone().setY(0), out, side, back, side2: new THREE.Vector3(-back.z, 0, back.x),
      seed: 13 + vi * 7.31 + (seedN % 97), Wb: kind === 'base' ? 6 : kind === 'relay' ? 6.5 : 9.5, cliff: kind === 'relay' ? 3.4 : 2.8,
      foot: -2.5, top: DECK_H, disc: 0, anchorD: ANCHOR_D, footR: 0, path: null, crag: null, clip: kind === 'base' ? inTerrace : null,
    };
  });
  // The Base terrace (where the finale crowd stands) is a flat rock outcrop too, a hair lower than the joint ledge.
  peaks.push({
    vi: -1, kind: 'terrace', c: terraceC.clone().setY(0), out: base.out, side: base.side, back: base.out, side2: base.side,
    seed: 71 + (seedN % 13), Wb: 2.2, cliff: 0.8, foot: -2, top: DECK_H - 0.04, disc: 4.4, anchorD: 0, footR: 0, path: null, crag: null, clip: null,
  });
  const angTo = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  for (const pk of peaks) {
    if (pk.anchorD > 0) {
      // The anchor rock stands on the ledge right behind the ring: as far round from every rope as it can get while
      // its foot stays a stride clear of every spot where people stand, fire, clip in or land, and the walks between
      // them. pk.back/side2 become its axis.
      const post = route.posts[pk.vi];
      const spots = landingSpots(route, post.index);
      const pts: THREE.Vector3[] = spots.slice();
      const walks: Seg[] = [];
      for (const e of route.edges) {
        const A = ringWorld(route, e.from), B = ringWorld(route, e.to);
        const dir = B.clone().sub(A).setY(0).normalize(), sd = new THREE.Vector3(-dir.z, 0, dir.x);
        if (e.from === post.index) {
          const fire = A.clone().addScaledVector(dir, -1.1).addScaledVector(sd, 0.75), clip = A.clone().addScaledVector(dir, 0.9);
          pts.push(fire, clip);
          for (const q of [...spots, fire]) walks.push([q.x, q.z, clip.x, clip.z]);
        }
        if (e.to === post.index) {
          const arrive = B.clone().addScaledVector(dir, -STOP_BEFORE_RING);
          pts.push(arrive);
          for (const q of spots) walks.push([arrive.x, arrive.z, q.x, q.z]);
        }
      }
      // at Base the crowd walks on to the terrace
      if (pk.kind === 'base') walks.push([pk.c.x, pk.c.z, terraceC.x, terraceC.z]);
      const cabA = neighbourDirs(post.index).map((d) => Math.atan2(d.z, d.x));
      // standing spots are hard limits; the walks between them only a preference (the rock sits so close to the ring
      // that some walk always passes near it)
      let best = -Infinity, bestTh = Math.atan2(pk.back.z, pk.back.x), bestClr = 0;
      // the rock stands as close behind the ring as the standing spots allow (out to the ledge edge, where a short
      // steel tie runs back to the ring above head height)
      let bestD = ANCHOR_D;
      for (let i = 0; i < 144; i++) {
        const th = (i / 144) * TAU;
        const cableM = Math.min(...cabA.map((a) => angTo(th, a)));
        if (cableM < 1.25) continue;
        let clr = -Infinity, wclr = 0, D = ANCHOR_D;
        for (let r = ANCHOR_D; r <= 3.2 + 1e-6; r += 0.05) {
          const ax = pk.c.x + Math.cos(th) * r, az = pk.c.z + Math.sin(th) * r;
          let c2 = Infinity, w2 = Infinity;
          for (const q of pts) c2 = Math.min(c2, Math.hypot(q.x - ax, q.z - az));
          for (const w of walks) w2 = Math.min(w2, segDist(ax, az, w));
          c2 -= ANCHOR_FOOT + 0.3;
          w2 -= ANCHOR_FOOT + 0.3;
          if (c2 > clr) { clr = c2; wclr = w2; D = r; }
          if (c2 >= 0.05) break;
        }
        const score = Math.min(clr, 0.05) * 20 + Math.min(wclr, 0.3) * 1.5 + Math.min(cableM, 2.4) * 0.6 - D * 0.5;
        if (score > best) { best = score; bestTh = th; bestClr = clr; bestD = D; }
      }
      pk.anchorD = bestD;
      if (bestClr < 0) console.warn(`[islands] post ${pk.vi}: anchor rock only ${bestClr.toFixed(2)} m clear of the standing spots`);
      pk.back = new THREE.Vector3(Math.cos(bestTh), 0, Math.sin(bestTh));
      pk.side2 = new THREE.Vector3(-pk.back.z, 0, pk.back.x);
    }
    if (pk.kind === 'diver' || pk.kind === 'relay') {
      const thB = Math.atan2(pk.back.z, pk.back.x);
      const post = route.posts[pk.vi];
      const cableAngs = neighbourDirs(post.index).map((d) => Math.atan2(d.z, d.x));
      // The summit crag, the mountain's highest point, stands where no rope runs and no gameplay camera looks from
      // (the aim and ride cameras sit behind the outgoing rope).
      if (pk.kind === 'diver') {
        const outE = route.edges.find((e) => e.from === post.index);
        const dOut = outE ? posts[outE.to].c.clone().sub(pk.c).setY(0).normalize() : pk.out.clone().negate();
        const behindOut = Math.atan2(-dOut.z, -dOut.x);
        let best = -Infinity;
        for (let i = 0; i < 72; i++) {
          const th = (i / 72) * TAU;
          const margin = Math.min(...cableAngs.map((a) => angTo(th, a) - 1.25), angTo(th, behindOut) - 1.4, angTo(th, thB) - 0.7);
          if (margin < 0) continue;
          const d = 8.5;
          const g = islandGround(pk.c.x + Math.cos(th) * d, pk.c.z + Math.sin(th) * d);
          const score = margin + (g > 0.3 ? 0.6 : 0);
          if (score > best) { best = score; pk.crag = { th, d, h: DECK_H + 3 + 1.5 * hash2(pk.seed, 9.1) }; }
        }
      }
      // A shelf of steps winds down from beside the horn, the long way round and clear of the crag, onto the beach.
      const cragSide = pk.crag ? Math.sign(Math.sin(pk.crag.th - thB)) || 1 : 0;
      let bestG = -Infinity;
      for (const sign of pk.crag ? [-cragSide] : [1, -1]) {
        const span = pk.crag ? TAU - 0.575 - angTo(pk.crag.th, thB) - 0.85 : TAU - 1.15;
        const aEnd = thB + sign * (0.575 + span);
        const rr = rimAt(pk, aEnd) + flankW(pk, aEnd) * 0.75;
        const g = islandGround(pk.c.x + Math.cos(aEnd) * rr, pk.c.z + Math.sin(aEnd) * rr);
        if (g > bestG) { bestG = g; pk.path = { aTop: thB + sign * 0.575, sign, span, yEnd: Math.min(2.4, Math.max(0.3, g + 0.05)) }; }
      }
    }
    // the visible foot: where the slope meets the beach (deeper rock stays under the sand)
    let m = 0;
    for (let i = 0; i < 72; i++) {
      const th = (i / 72) * TAU, rim = rimAt(pk, th), W = flankW(pk, th);
      m = Math.max(m, profileRho(pk, th, 0.2, rim, W) + 1.2);
    }
    if (pk.crag) m = Math.max(m, pk.crag.d + 5);
    pk.footR = m;
  }
  const peakGround = (x: number, z: number) => {
    let h = -5;
    for (const pk of peaks) {
      const dx = x - pk.c.x, dz = z - pk.c.z, rho = Math.hypot(dx, dz);
      if (rho < pk.footR) h = Math.max(h, peakAt(pk, rho, Math.atan2(dz, dx)).h);
    }
    return h;
  };

  // ---------------------------------------------------------- twin: a hint of basalt columns on the relay islets' rock
  if (twin) {
    const spacing = 1.1;
    const items: { x: number; z: number; h: number; c: THREE.Color }[] = [];
    for (const s of routeIsles) {
      if (s.kind !== 'relay') continue;
      for (let gz = s.gz0, row = 0; gz < s.gz0 + (s.nz - 1) * CELL; gz += spacing * 0.866, row++) {
        for (let gx = s.gx0 + (row % 2 ? spacing / 2 : 0); gx < s.gx0 + (s.nx - 1) * CELL; gx += spacing) {
          const h = sampleGrid(s, s.Ht, gx, gz, 0);
          if (h < 0.7 || Math.hypot(gx - s.px, gz - s.pz) < peaks[s.vertex].footR - 1.5) continue;
          const top = Math.floor((h + 0.15 + hash2(gx, gz) * 0.4) / 0.25) * 0.25;
          items.push({ x: gx, z: gz, h: top + 1.5, c: CrockA.clone().multiplyScalar(0.75 + hash2(gz, gx) * 0.35) });
        }
      }
    }
    if (items.length) {
      const hex = own(new THREE.CylinderGeometry(spacing * 0.55, spacing * 0.58, 1, 6));
      hex.translate(0, 0.5, 0);
      const inst = new THREE.InstancedMesh(hex, own(new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.05, flatShading: true })), items.length);
      const m = new THREE.Matrix4();
      items.forEach((it, i) => {
        m.compose(new THREE.Vector3(it.x, -1.5, it.z), yawQ(hash2(it.z, it.x) * 0.3), new THREE.Vector3(1, it.h, 1));
        inst.setMatrixAt(i, m);
        inst.setColorAt(i, it.c);
      });
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.castShadow = hi;
      inst.receiveShadow = true;
      group.add(inst);
    }
  }

  // ---------------------------------------------------------- landing pads that vegetation must leave clear
  const excl: [number, number, number][] = [];
  for (const pk of peaks) if (pk.vi >= 0) excl.push([pk.c.x, pk.c.z, pk.footR + 0.5]);
  for (let t = -1; t <= 12; t += 2) excl.push([base.c.x + base.out.x * t, base.c.z + base.out.z * t, 8]);
  excl.push([baseIsle.lx, baseIsle.lz, 6.5], [hookPos.x, hookPos.z, 2.5]);
  let mast: THREE.Vector3 | null = null;
  if (theme === 'kite') {
    let tipV = 1;
    for (let v = 1; v < n; v++) {
      const ein = route.edges[(v - 1 + n) % n], eout = route.edges[v];
      const sloped = (e: typeof ein) => Math.abs(e.dir[0]) > 1e-6 && Math.abs(e.dir[1]) > 1e-6;
      if (sloped(ein) && sloped(eout)) { tipV = v; break; }
    }
    const p = posts[tipV], s = routeIsles[tipV];
    const md = Math.max(6.5, peaks[tipV].footR + 2), mx = p.c.x + p.out.x * md + p.side.x * 1.5, mz = p.c.z + p.out.z * md + p.side.z * 1.5;
    mast = new THREE.Vector3(mx, Math.max(0.2, sampleGrid(s, s.Ht, mx, mz, 0.5)) - 0.2, mz);
    excl.push([mx, mz, 3]);
  }
  const excluded = (x: number, z: number) => excl.some(([a, b, r]) => Math.hypot(x - a, z - b) < r);

  // Divers' canopy landing: open, dry beach where the sand is widest (the lagoon side), clear of the palms.
  for (const s of routeIsles) {
    if (s.kind !== 'diver') continue;
    let best = -Infinity, bx = s.px + s.ox * 16, bz = s.pz + s.oz * 16;
    for (let j = 1; j < s.nz - 1; j++) for (let i = 1; i < s.nx - 1; i++) {
      const k = j * s.nx + i;
      const x = s.gx0 + i * CELL, z = s.gz0 + j * CELL, h = s.Ht[k];
      const wb = beachW(s, x, z);
      if (s.F[k] > -2.5 || s.F[k] < -(wb - 1)) continue;
      const slope = Math.hypot(s.Ht[k + 1] - s.Ht[k - 1], s.Ht[k + s.nx] - s.Ht[k - s.nx]) / (2 * CELL);
      const dP = Math.hypot(x - s.px, z - s.pz);
      if (h < 0.3 || slope > 0.25 || dP < 14 || distCables(x, z) < 10 || excluded(x, z)) continue;
      const score = wb - 0.08 * Math.abs(dP - 28) - Math.abs(-s.F[k] - wb * 0.5) * 0.3 + hash2(x, z) * 0.5;
      if (score > best) { best = score; bx = x; bz = z; }
    }
    s.landing = new THREE.Vector3(bx, Math.max(0.2, sampleGrid(s, s.Ht, bx, bz, 0.3)), bz);
    excl.push([bx, bz, 9]);
  }

  // ---------------------------------------------------------- vegetation, driftwood and boulders
  const buckets = new Map<THREE.Object3D, Bucket>();
  const bucketOf = (s: Isle) => { let b = buckets.get(s.root); if (!b) { b = newBucket(); buckets.set(s.root, b); } return b; };
  const at = (s: Isle, x: number, z: number) => ({ F: sampleGrid(s, s.F, x, z, 9), h: sampleGrid(s, s.Ht, x, z, -2) });
  const slopeAt = (s: Isle, x: number, z: number) => Math.hypot(
    sampleGrid(s, s.Ht, x + 1, z, 0) - sampleGrid(s, s.Ht, x - 1, z, 0), sampleGrid(s, s.Ht, x, z + 1, 0) - sampleGrid(s, s.Ht, x, z - 1, 0)) / 2;
  const randIn = (s: Isle) => [s.gx0 + rand() * (s.nx - 1) * CELL, s.gz0 + rand() * (s.nz - 1) * CELL] as const;
  const palmSpots: [number, number][] = [];
  const scrubCols = PAL.scrub.map(C);
  const rockTint = (x: number, z: number) => rockColour(x, z, 2, new THREE.Color()).multiplyScalar(0.95 + hash2(x, z) * 0.15);

  const addPalm = (b: Bucket, s: Isle, x: number, z: number, h: number, ph: number, tilt: number, lean: number) => {
    // lean toward the sea (up the coast distance field), mixed with a random direction and the wind
    let lx = sampleGrid(s, s.F, x + 2, z, 9) - sampleGrid(s, s.F, x - 2, z, 9);
    let lz = sampleGrid(s, s.F, x, z + 2, 9) - sampleGrid(s, s.F, x, z - 2, 9);
    const ll = Math.hypot(lx, lz) || 1, ra = rand() * Math.PI * 2;
    lx = (lx / ll) * lean + Math.cos(ra) * (1 - lean) + WIND.x * 0.3;
    lz = (lz / ll) * lean + Math.sin(ra) * (1 - lean) + WIND.z * 0.3;
    const yaw = Math.atan2(-lz, lx);
    const reach = ph * (0.12 + Math.sin(tilt)) + 2.5;
    if (distCables(x, z) < 6.5 || distCables(x + Math.cos(yaw) * reach, z - Math.sin(yaw) * reach) < 6.5) return false;
    if (palmSpots.some(([px, pz]) => Math.hypot(px - x, pz - z) < 2.3)) return false;
    const qq = yawQ(yaw).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -tilt));
    b.palms.push(new THREE.Matrix4().compose(new THREE.Vector3(x, h - 0.25, z), qq, new THREE.Vector3(ph, ph, ph)));
    palmSpots.push([x, z]);
    return true;
  };
  const addScrub = (b: Bucket, x: number, z: number, h: number, sc: number) => {
    b.scrub.push(new THREE.Matrix4().compose(new THREE.Vector3(x, h - 0.05, z), yawQ(rand() * 6.28), new THREE.Vector3(sc * (0.9 + rand() * 0.7), sc, sc * (0.9 + rand() * 0.7))));
    b.scrubC.push(scrubCols[Math.floor(rand() * scrubCols.length)].clone().multiplyScalar(0.8 + rand() * 0.3));
  };
  const addRock = (b: Bucket, x: number, z: number, h: number, sc: number) => {
    b.rocks.push(new THREE.Matrix4().compose(new THREE.Vector3(x, h - sc * 0.15, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rand() * 0.4, rand() * 6.28, rand() * 0.4)),
      new THREE.Vector3(sc * (0.9 + rand() * 0.5), sc * (0.55 + rand() * 0.35), sc * (0.8 + rand() * 0.5))));
    b.rocksC.push(rockTint(x, z));
  };
  const density = hi ? 1 : 0.5;
  for (const s of isles) {
    if (s.kind === 'bar') continue;
    const b = bucketOf(s);
    if (s.kind === 'diver') {
      // a dense core of coconut palms, with the outer ones leaning out over the beach
      let core = 0;
      for (let k = 0; k < s.F.length; k++) if (s.F[k] < -6) core++;
      const want = Math.min(hi ? 260 : 110, Math.round((core * CELL * CELL * PAL.palms * density) / 14));
      for (let t = 0, got = 0; t < want * 8 && got < want; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        const wb = beachW(s, x, z);
        if (q.F > -(wb - 1) || q.h < 0.5 || excluded(x, z)) continue;
        const edge = smooth(-(wb + 4), -(wb - 1), q.F);
        if (addPalm(b, s, x, z, q.h, 8 + rand() * 5, 0.03 + rand() * 0.1 + edge * (0.18 + rand() * 0.22), 0.3 + edge * 0.6)) got++;
      }
      // low tropical scrub under the palms and beach vegetation at the sand's edge
      const scrubWant = Math.min(hi ? 760 : 240, Math.round((core * CELL * CELL * density) / 6));
      for (let t = 0, got = 0; t < scrubWant * 6 && got < scrubWant; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        const wb = beachW(s, x, z);
        if (q.F > -(wb - 1.5) || excluded(x, z)) continue;
        const inner = q.F < -(wb + 1);
        addScrub(b, x, z, q.h, inner ? 0.7 + rand() * 0.9 : 0.4 + rand() * 0.4);
        got++;
      }
      // driftwood and the odd coral rock on the beach
      for (let t = 0, got = 0, want = 2 + Math.floor(rand() * 2); t < 80 && got < want; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        if (q.F > -1 || q.F < -6 || q.h > 0.7 || excluded(x, z)) continue;
        const len = 1.6 + rand() * 2.6;
        const qq = yawQ(rand() * 6.28).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (rand() - 0.5) * 0.3));
        b.drift.push(new THREE.Matrix4().compose(new THREE.Vector3(x, q.h + 0.08, z), qq, new THREE.Vector3(len, 0.2 + rand() * 0.12, 0.2 + rand() * 0.12)));
        got++;
      }
      for (let t = 0, got = 0; t < 60 && got < 2; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        if (q.F > 0.8 || q.F < -1.5 || excluded(x, z)) continue;
        addRock(b, x, z, q.h, 0.3 + rand() * 0.35);
        got++;
      }
    } else if (s.kind === 'relay') {
      for (let t = 0, got = 0; t < 80 && got < 6; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        if (q.F > 0.5 || excluded(x, z)) continue;
        addRock(b, x, z, q.h, 0.35 + rand() * 0.7);
        got++;
      }
      for (let t = 0, got = 0; t < 60 && got < 8 * density; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        if (q.F > -1.5 || q.h > 0.9 || excluded(x, z)) continue;
        addScrub(b, x, z, q.h, 0.35 + rand() * 0.3);
        got++;
      }
    } else {
      // Base headland: wind-bent palm clumps and scrub on the grassy top, boulders on the cliffs
      for (let c = 0; c < (hi ? 9 : 5); c++) {
        let cx = 0, cz = 0, ok = false;
        for (let t = 0; t < 60 && !ok; t++) {
          [cx, cz] = randIn(s);
          const q = at(s, cx, cz);
          ok = q.F < -6 && q.h > 3 && slopeAt(s, cx, cz) < 0.5 && !excluded(cx, cz) && distCables(cx, cz) > 8;
        }
        if (!ok) continue;
        for (let t = 0, got = 0, want = 2 + Math.floor(rand() * 3); t < 24 && got < want; t++) {
          const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 6;
          const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
          const q = at(s, x, z);
          if (q.F > -3 || slopeAt(s, x, z) > 0.6 || excluded(x, z)) continue;
          if (addPalm(b, s, x, z, q.h, 7 + rand() * 4, 0.06 + rand() * 0.14, 0.4)) got++;
        }
      }
      for (let t = 0, got = 0, want = Math.round(420 * density); t < want * 6 && got < want; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        if (q.F > -2 || q.h < 1 || slopeAt(s, x, z) > 0.6 || excluded(x, z) || fbm(x * 0.08 + 2, z * 0.08, 2) < 0.33) continue;
        const sc = 0.45 + rand() * 0.7;
        if (q.h + sc > carveCap(x, z) - 0.2) continue;
        addScrub(b, x, z, q.h, sc);
        got++;
      }
      for (let t = 0, got = 0; t < 140 && got < 12; t++) {
        const [x, z] = randIn(s);
        const q = at(s, x, z);
        const sc = 0.4 + rand() * 1.2;
        if (q.F > 0.5 || excluded(x, z) || q.h + sc * 0.8 > carveCap(x, z) - 0.2) continue;
        addRock(b, x, z, q.h, sc);
        got++;
      }
    }
  }

  // Fallen blocks round each peak's foot (they go under with the island) and scrub clinging to its ledges (it stays).
  {
    let sb = buckets.get(group);
    if (!sb) { sb = newBucket(); buckets.set(group, sb); }
    const smp: PeakSample = { h: 0, shelf: 0, t: -1 };
    for (const pk of peaks) {
      const s = pk.vi >= 0 ? routeIsles[pk.vi] : baseIsle;
      const b = bucketOf(s);
      for (let t = 0, got = 0, want = pk.kind === 'terrace' ? 0 : hi ? 8 : 4; t < 60 && got < want; t++) {
        const th = rand() * TAU, rr = pk.footR - 0.6 - rand() * 2.6;
        const x = pk.c.x + Math.cos(th) * rr, z = pk.c.z + Math.sin(th) * rr;
        const y = Math.max(islandGround(x, z), peakAt(pk, rr, th, smp).h);
        const sc = 0.45 + rand() * 1.1;
        if (y < -0.7 || y > 3 || distCables(x, z) < 4.5 || y + sc > carveCap(x, z) - 0.3) continue;
        addRock(b, x, z, y, sc);
        got++;
      }
      for (let t = 0, got = 0, want = pk.kind === 'terrace' ? 3 : hi ? 16 : 7; t < 120 && got < want; t++) {
        const th = rand() * TAU, rim = rimAt(pk, th);
        const rr = got < 3 ? rim - 0.25 : rim + flankW(pk, th) * (0.05 + rand() * 0.8);
        const x = pk.c.x + Math.cos(th) * rr, z = pk.c.z + Math.sin(th) * rr;
        const y = peakAt(pk, rr, th, smp).h;
        if (smp.shelf > 0.2 || onLedge(pk, x, z) || distCables(x, z) < 3.5 || y < 0.8) continue;
        const dy = Math.abs(peakAt(pk, rr + 0.35, th, smp).h - peakAt(pk, rr - 0.35, th, smp).h);
        if (dy > 0.75) continue;
        addScrub(sb, x, z, y, 0.35 + rand() * 0.45);
        got++;
      }
    }
  }

  const trunkGeo = own(palmTrunkGeometry(C(PAL.trunk)));
  const crownGeo = own(palmCrownGeometry(C(PAL.frond), C(PAL.frondB), C('#6b4a2a')));
  const scrubGeo = own(scrubGeometry());
  const driftGeo = own(new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1).rotateZ(Math.PI / 2));
  const boulderGeo = own(boulderGeometry());
  const trunkMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  const crownMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }));
  const scrubMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
  const driftMat = own(new THREE.MeshStandardMaterial({ color: PAL.drift, roughness: 0.95 }));
  const boulderMat = own(new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }));
  addSway(trunkMat, wind, 0.35, 1);
  addSway(crownMat, wind, 0.5, 1, 0.04);
  addSway(scrubMat, wind, 0.09, 1);
  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, ms: THREE.Matrix4[], cs: THREE.Color[] | null, parent: THREE.Object3D, cast: boolean) => {
    if (!ms.length) return;
    const im = new THREE.InstancedMesh(geo, mat, ms.length);
    ms.forEach((m, i) => im.setMatrixAt(i, m));
    if (cs) cs.forEach((c, i) => im.setColorAt(i, c));
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = cast;
    im.receiveShadow = true;
    im.frustumCulled = false;
    parent.add(im);
  };
  for (const [parent, b] of buckets) {
    instanced(trunkGeo, trunkMat, b.palms, null, parent, hi);
    instanced(crownGeo, crownMat, b.palms, null, parent, hi);
    instanced(scrubGeo, scrubMat, b.scrub, b.scrubC, parent, false);
    instanced(driftGeo, driftMat, b.drift, null, parent, hi);
    instanced(boulderGeo, boulderMat, b.rocks, b.rocksC, parent, hi);
  }

  // ---------------------------------------------------------- rock peaks, horns, steps and anchor hardware (batched)
  const batch = new Batch();
  const darkSteel = own(new THREE.MeshStandardMaterial({ color: '#4a535a', roughness: 0.45, metalness: 0.35 }));
  const stiltMat = own(new THREE.MeshStandardMaterial({ color: '#6b4f36', roughness: 0.9 }));
  const white = own(new THREE.MeshStandardMaterial({ color: '#f4f2ea', roughness: 0.6 }));
  const stoneMat = own(new THREE.MeshStandardMaterial({ color: '#cfc6b4', roughness: 0.9 }));
  const redMat = own(new THREE.MeshStandardMaterial({ color: '#e5432c', roughness: 0.6 }));
  const darkMat = own(new THREE.MeshStandardMaterial({ color: '#25313a', roughness: 0.5 }));
  const signMat = own(new THREE.MeshStandardMaterial({ color: '#72e1cf', roughness: 0.5, emissive: '#1a4a44' }));
  const concreteMat = own(new THREE.MeshStandardMaterial({ color: '#b6b1a7', roughness: 0.95 }));
  const peakMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, flatShading: true }));
  const unitBox = own(new THREE.BoxGeometry(1, 1, 1));
  const ringGeo = own(new THREE.TorusGeometry(0.2, 0.05, 8, 20));
  const M = (pos: THREE.Vector3, q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1)) => new THREE.Matrix4().compose(pos, q, s);
  const beamM = (a: THREE.Vector3, b: THREE.Vector3, thick: number) =>
    M(a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(Y, b.clone().sub(a).normalize()), new THREE.Vector3(thick, a.distanceTo(b), thick));
  const ident = new THREE.Matrix4();
  const windYaw = yawOf(WIND);
  const Clichen = C('#d9d3b4'), tP = new THREE.Color(), tQ = new THREE.Color();

  const peakColour = (pk: Peak, x: number, y: number, z: number, th: number, smp: PeakSample, out: THREE.Color, recess = 0) => {
    rockColour(x, z, y, out);
    out.multiplyScalar(1 - 0.32 * clamp01(recess) + 0.1 * (vnoise(x * 3.1 + y, z * 3.1 - y) - 0.5));
    if (twin) out.multiplyScalar(0.84 + 0.22 * Math.abs(Math.sin(th * 30 + vnoise(x * 0.3, z * 0.3) * 2.4))); // basalt columns
    if (smp.t < 0) {
      // the summit: sun-bleached rock with lichen
      out.multiplyScalar(1.06).lerp(Clichen, 0.28 * smooth(0.45, 0.8, vnoise(x * 1.6 + 3, z * 1.6)));
    } else {
      // rain streaks down the faces, darker in the gullies
      const streak = smooth(0.55, 0.85, vnoise(Math.cos(th) * 11 + pk.seed, Math.sin(th) * 11 + y * 0.05));
      out.multiplyScalar(0.96 - 0.24 * streak + 0.06 * (vnoise(x * 2.1, y * 2.1 + z) - 0.5));
      // moss and grass take hold on the gentler apron, above the wet line
      if (y > 0.7) {
        // moss and scrub take hold wherever the slope eases: on the apron, and in patches up the strata ledges
        tP.copy(Cgrass).lerp(CgrassB, vnoise(x * 0.3, z * 0.3)).multiplyScalar(0.85);
        const patchy = smooth(0.38, 0.62, fbm(x * 0.15 + 3, z * 0.15 + y * 0.1, 2));
        out.lerp(tP, Math.max(0.65 * smooth(0.45, 0.9, smp.t), 0.45 * smooth(0.12, 0.3, smp.t) * smooth(0.55, 0.7, vnoise(x * 0.6, y * 0.9 + z * 0.6))) * patchy);
      }
      if (smp.shelf > 0.4) out.lerp(tQ.copy(Csand).multiplyScalar(0.86), 0.3); // the worn path
    }
    return out;
  };

  const peakGeometry = (pk: Peak) => {
    const segs = hi ? 84 : 44;
    const ledgeK = [0.32, 0.62, 0.84, 0.95, 1];
    const cliffS = hi ? [0.012, 0.035, 0.07, 0.11, 0.16, 0.22, 0.29, 0.37, 0.46, 0.56, 0.66, 0.76, 0.86, 0.95, 1.04, 1.15]
      : [0.02, 0.07, 0.15, 0.26, 0.4, 0.56, 0.72, 0.88, 1.02, 1.15];
    const rings = ledgeK.length + cliffS.length;
    const pos: number[] = [pk.c.x, pk.top, pk.c.z], col: number[] = [], idx: number[] = [];
    const smp: PeakSample = { h: 0, shelf: 0, t: -1 };
    const c = new THREE.Color();
    peakColour(pk, pk.c.x, pk.top, pk.c.z, 0, peakAt(pk, 0, 0, smp), c);
    col.push(c.r, c.g, c.b);
    for (let i = 0; i < segs; i++) {
      const th = (i / segs) * TAU, cx = Math.cos(th), cz = Math.sin(th);
      const rim = rimAt(pk, th), W = flankW(pk, th);
      for (let k = 0; k < rings; k++) {
        const rho = k < ledgeK.length ? rim * ledgeK[k] : rim + W * cliffS[k - ledgeK.length];
        peakAt(pk, rho, th, smp);
        let x = pk.c.x + cx * rho, z = pk.c.z + cz * rho, y = smp.h;
        let recess = 0;
        if (smp.t > 0) {
          // crags: push the faces in and out so the polar grid never shows (recesses are shaded darker)
          const n1 = vnoise(x * 0.45 + y * 0.37 + pk.seed, z * 0.45 - y * 0.41) - 0.5, n2 = vnoise(x * 1.3 - y * 0.9, z * 1.3 + y * 0.7 + pk.seed) - 0.5;
          const j = (n1 * 1.5 + n2 * 0.5) * smooth(0.02, 0.1, smp.t) * (1 - smooth(0.8, 1.05, smp.t)) * (1 - smp.shelf);
          x += cx * j; z += cz * j;
          y += n2 * 0.35 * (1 - smp.shelf) * smooth(0.02, 0.1, smp.t);
          recess = -n1 * 2.2;
        }
        pos.push(x, y, z);
        peakColour(pk, x, y, z, th, smp, c, recess);
        col.push(c.r, c.g, c.b);
      }
    }
    const vid = (i: number, k: number) => 1 + (i % segs) * rings + k;
    for (let i = 0; i < segs; i++) {
      idx.push(0, vid(i + 1, 0), vid(i, 0));
      for (let k = 0; k < rings - 1; k++) {
        const a = vid(i, k), b = vid(i + 1, k), cc = vid(i, k + 1), d = vid(i + 1, k + 1);
        idx.push(a, b, cc, b, d, cc);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };

  /** A tapering, crooked tube of rock along a curve (the horn), capped at the tip, normals outward. */
  const rockTube = (pk: Peak, curve: THREE.Curve<THREE.Vector3>, rad: (t: number) => number, segs: number, around: number, thin = 1, wide = 1.25) => {
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const T = new THREE.Vector3(), U = new THREE.Vector3(), V2 = new THREE.Vector3(), p = new THREE.Vector3(), o = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      curve.getPoint(t, p);
      curve.getTangent(t, T);
      U.crossVectors(T, pk.side2).normalize();
      V2.crossVectors(U, T).normalize();
      const r = rad(t) * (1 + 0.1 * Math.sin(t * 11 + pk.seed) + 0.08 * Math.sin(t * 23 + pk.seed * 2));
      p.addScaledVector(U, 0.22 * r * Math.sin(t * 7 + pk.seed)).addScaledVector(V2, 0.18 * r * Math.sin(t * 5.3 - pk.seed));
      for (let j = 0; j < around; j++) {
        const a = (j / around) * TAU;
        const nz = 1 + 0.55 * (vnoise(Math.cos(a) * 1.4 + t * 5 + pk.seed, Math.sin(a) * 1.4 + t * 2.3) - 0.5)
          + 0.22 * (vnoise(t * 13 + j * 1.3, j * 0.8 - pk.seed) - 0.5);
        o.copy(U).multiplyScalar(Math.cos(a) * r * nz * thin).addScaledVector(V2, Math.sin(a) * r * nz * wide);
        const x = p.x + o.x, y = p.y + o.y, z = p.z + o.z;
        pos.push(x, y, z);
        rockColour(x, z, y, c).multiplyScalar(0.92 + 0.3 * (nz - 1) + 0.1 * (vnoise(x * 3.1 + y, z * 3.1 - y) - 0.5));
        if (twin) c.multiplyScalar(0.86 + 0.18 * Math.abs(Math.sin(a * 4 + t * 2)));
        // lit, lichened top; shadowed, damp underside
        const up = o.y / Math.max(1e-6, o.length());
        c.multiplyScalar(0.9 + 0.12 * up).lerp(Clichen, 0.2 * smooth(0.3, 0.9, up) * smooth(0.4, 0.75, vnoise(x * 1.7, y * 1.7 + z)));
        col.push(c.r, c.g, c.b);
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < around; j++) {
      const a = i * around + j, b = i * around + ((j + 1) % around), cc = (i + 1) * around + j, d = (i + 1) * around + ((j + 1) % around);
      idx.push(a, cc, b, b, cc, d);
    }
    curve.getPoint(1, p);
    curve.getTangent(1, T);
    const tipI = pos.length / 3;
    const tip = p.clone().addScaledVector(T, rad(1) * 0.6);
    pos.push(tip.x, tip.y, tip.z);
    rockColour(tip.x, tip.z, tip.y, c).multiplyScalar(0.85);
    col.push(c.r, c.g, c.b);
    for (let j = 0; j < around; j++) idx.push(segs * around + j, tipI, segs * around + ((j + 1) % around));
    // make every face point away from the curve (flip once if the frame's handedness came out the other way)
    const P0 = new THREE.Vector3(pos[0], pos[1], pos[2]), P1 = new THREE.Vector3(pos[around * 3], pos[around * 3 + 1], pos[around * 3 + 2]);
    const P2 = new THREE.Vector3(pos[3], pos[4], pos[5]);
    const n = new THREE.Vector3().subVectors(P1, P0).cross(new THREE.Vector3().subVectors(P2, P0));
    curve.getPoint(0, p);
    if (n.dot(P0.clone().sub(p)) < 0) for (let k = 0; k < idx.length; k += 3) { const tmp = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = tmp; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return { g, tip };
  };

  /** Cut stone steps on the path shelf, one every 0.32 m of height. */
  const stepsGeometry = (pk: Peak) => {
    const p = pk.path;
    if (!p) return null;
    const parts: THREE.BufferGeometry[] = [];
    const rise = 0.32, drop = pk.top - p.yEnd;
    const n = Math.floor(drop / rise);
    const c = new THREE.Color();
    for (let k = 1; k < n; k++) {
      const yTop = pk.top - k * rise;
      const th = p.aTop + p.sign * ((k - 0.5) / n) * p.span;
      const rim = rimAt(pk, th), W = flankW(pk, th);
      const rp = profileRho(pk, th, yTop, rim, W);
      const x = pk.c.x + Math.cos(th) * rp, z = pk.c.z + Math.sin(th) * rp;
      if (yTop > carveCap(x, z) - 0.1) continue;
      const tread = (rp * p.span) / n;
      const g = unitBox.clone();
      g.deleteAttribute('uv');
      const radial = new THREE.Vector3(Math.cos(th), 0, Math.sin(th));
      const jit = 0.92 + 0.16 * hash2(x, z);
      g.applyMatrix4(M(new THREE.Vector3(x, yTop - 0.3, z), yawQ(yawOf(radial)).multiply(new THREE.Quaternion().setFromAxisAngle(Y, (hash2(z, x) - 0.5) * 0.12)),
        new THREE.Vector3(1.25 * jit, 0.6, tread * 1.08)));
      rockColour(x, z, yTop, c).multiplyScalar(0.92 + 0.1 * hash2(x + 1, z)).lerp(tQ.copy(Csand).multiplyScalar(0.86), 0.2);
      const cc: number[] = [];
      for (let i = 0; i < g.attributes.position.count; i++) cc.push(c.r, c.g, c.b);
      g.setAttribute('color', new THREE.Float32BufferAttribute(cc, 3));
      parts.push(g);
    }
    if (!parts.length) return null;
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return merged;
  };

  const hornTops: THREE.Vector3[] = [];
  const ringQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  for (const pk of peaks) {
    const flank = peakGeometry(pk);
    batch.add(flank, peakMat, ident);
    flank.dispose();
    const steps = stepsGeometry(pk);
    if (steps) { batch.add(steps, peakMat, ident); steps.dispose(); }
    if (pk.vi < 0) continue;
    // The anchor: a squat, weathered rock horn on the ledge just behind the ring, a little over head height, leaning
    // in over its own foot. The face toward the ropes carries a bolted steel plate and an eye bolt through the ring.
    const { back, side2 } = pk;
    const ring = ringWorld(route, pk.vi);
    const lean = (hash2(pk.seed, 3.1) - 0.5) * 0.3;
    const at = (b: number, s: number, y: number) => new THREE.Vector3(ring.x + back.x * b + side2.x * s, y, ring.z + back.z * b + side2.z * s);
    const D = pk.anchorD;
    const rad = (t: number) => 0.26 + 0.6 * Math.pow(1 - t, 1.25);
    const curve = new THREE.CubicBezierCurve3(at(D, 0, DECK_H - 0.45 - Math.max(0, D - 2.2) * 1.5), at(D - 0.04, lean * 0.4, DECK_H + 0.75),
      at(D - 0.16, lean, DECK_H + 1.5), at(D - 0.26, lean * 0.8, DECK_H + 2.0 + 0.15 * hash2(pk.seed, 5.3)));
    const { g: rockG, tip } = rockTube(pk, curve, rad, hi ? 12 : 7, hi ? 14 : 9, 0.78, 1.28);
    batch.add(rockG, peakMat, ident);
    rockG.dispose();
    let cragTip: THREE.Vector3 | null = null;
    if (pk.crag) {
      // the summit crag: a craggy knoll fused into the flank off the ledge, leaning a little out to sea
      const cr = pk.crag, dir = new THREE.Vector3(Math.cos(cr.th), 0, Math.sin(cr.th));
      const bx = pk.c.clone().addScaledVector(dir, cr.d);
      const spire = new THREE.CubicBezierCurve3(bx.clone().setY(-1.5), bx.clone().addScaledVector(dir, 0.6).setY(cr.h * 0.45),
        bx.clone().addScaledVector(dir, 1.1).setY(cr.h * 0.8), bx.clone().addScaledVector(dir, 1.9).setY(cr.h));
      const { g, tip: ct } = rockTube(pk, spire, (t) => 0.45 + 4.1 * Math.pow(1 - t, 1.35), hi ? 18 : 10, hi ? 16 : 10);
      cragTip = ct;
      batch.add(g, peakMat, ident);
      g.dispose();
      // a lower sister spire on the seaward shoulder
      // ...on whichever side keeps it furthest from the ropes
      const cablesAt = neighbourDirs(route.posts[pk.vi].index);
      const offFor = (sg: number) => new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(sg * 2.6);
      const clearOf = (sg: number) => {
        const q = dir.clone().multiplyScalar(cr.d + 2.4).add(offFor(sg)).normalize();
        return Math.min(...cablesAt.map((d) => Math.acos(THREE.MathUtils.clamp(d.dot(q), -1, 1))));
      };
      const off = offFor(clearOf(1) >= clearOf(-1) ? 1 : -1);
      const b2 = bx.clone().addScaledVector(dir, 2.4).add(off);
      const h2 = cr.h * 0.66;
      const sis = new THREE.CubicBezierCurve3(b2.clone().setY(-1.5), b2.clone().addScaledVector(dir, 0.4).setY(h2 * 0.5), b2.clone().addScaledVector(dir, 0.9).add(off.clone().multiplyScalar(0.15)).setY(h2 * 0.85), b2.clone().addScaledVector(dir, 1.3).add(off.clone().multiplyScalar(0.25)).setY(h2));
      const { g: g2 } = rockTube({ ...pk, seed: pk.seed + 5 }, sis, (t) => 0.35 + 2.9 * Math.pow(1 - t, 1.3), hi ? 14 : 8, hi ? 12 : 8);
      batch.add(g2, peakMat, ident);
      g2.dispose();
    }
    // the finale beacons burn on the summit crag where there is one, else on the anchor rock
    hornTops[pk.vi] = cragTip ? cragTip.clone().add(new THREE.Vector3(0, 0.45, 0)) : tip.clone().add(new THREE.Vector3(0, 0.3, 0));
    // Steel at the joint: a plate bolted to the rock's face at ring height, an eye bolt (or, where the rock stands
    // back at the ledge edge, a short steel tie above head height) out to the anchor ring.
    let lo = 0, hiT = 1;
    for (let i = 0; i < 24; i++) { const m = (lo + hiT) / 2; if (curve.getPoint(m).y < CABLE_H) lo = m; else hiT = m; }
    const tq = (lo + hiT) / 2, qc = curve.getPoint(tq);
    const face = qc.clone().addScaledVector(back, -rad(tq) * 0.78 * 0.88).setY(CABLE_H);
    const toRing = back.clone().negate();
    const plateQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), toRing);
    batch.add(unitBox, darkSteel, M(face, plateQ, new THREE.Vector3(0.34, 0.34, 0.1)));
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      batch.add(unitBox, darkSteel, M(face.clone().addScaledVector(toRing, 0.06).addScaledVector(side2, u * 0.12).add(new THREE.Vector3(0, v * 0.12, 0)), plateQ, new THREE.Vector3(0.06, 0.06, 0.05)));
    }
    batch.add(unitBox, darkSteel, beamM(face.clone().addScaledVector(toRing, 0.04), ring.clone().addScaledVector(back, 0.2), 0.065));
    batch.add(ringGeo, darkSteel, M(ring.clone(), ringQ));
    if (pk.kind === 'relay') {
      // the relay mark, bolted to the side of the anchor rock
      const q = curve.getPoint(0.45), r = rad(0.45) * 1.28 + 0.05;
      batch.add(own(new THREE.TorusGeometry(0.22, 0.045, 4, 4)), signMat, M(q.clone().addScaledVector(side2, r), yawQ(yawOf(side2))));
    }
  }

  // ---------------------------------------------------------- Base: lighthouse, hook, gate
  const lhC = new THREE.Vector3(baseIsle.lx, baseIsle.hL - 0.3, baseIsle.lz);
  const lhH = 15;
  {
    const prof: THREE.Vector2[] = [];
    for (let i = 0; i <= 20; i++) prof.push(new THREE.Vector2(2.35 - (i / 20) * 0.8, (i / 20) * lhH));
    const tower = own(new THREE.LatheGeometry(prof, 28));
    const p = tower.attributes.position;
    const col: number[] = [];
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      const cc = (y > 4.5 && y < 6.6) || (y > 10 && y < 12.1) ? C('#f07a24') : C('#f4f2ea');
      col.push(cc.r, cc.g, cc.b);
    }
    tower.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const t = new THREE.Mesh(tower, own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 })));
    t.position.copy(lhC);
    t.castShadow = hi;
    t.receiveShadow = true;
    group.add(t);
    batch.add(own(new THREE.CylinderGeometry(2.6, 2.9, 0.6, 28)), stoneMat, M(lhC.clone().setY(lhC.y + 0.1)));
    batch.add(own(new THREE.CylinderGeometry(2.2, 2.2, 0.3, 28)), darkSteel, M(lhC.clone().setY(lhC.y + lhH + 0.15)));
    batch.add(own(new THREE.TorusGeometry(2.15, 0.05, 6, 32)), darkSteel, M(lhC.clone().setY(lhC.y + lhH + 1.1), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)));
    const toPost = new THREE.Vector3(base.c.x - lhC.x, 0, base.c.z - lhC.z).normalize();
    const faceQ = yawQ(yawOf(toPost) + Math.PI / 2);
    batch.add(unitBox, darkMat, M(lhC.clone().addScaledVector(toPost, 2.3).setY(lhC.y + 1.05), faceQ, new THREE.Vector3(1.2, 2.1, 0.3)));
    for (const y of [4, 8.5, 13]) {
      const r = 2.35 - (y / lhH) * 0.8;
      batch.add(unitBox, darkMat, M(lhC.clone().addScaledVector(toPost, r).setY(lhC.y + y), faceQ, new THREE.Vector3(0.5, 0.75, 0.2)));
    }
  }
  const lanternY = lhC.y + lhH + 1.4;
  const lampMat = own(new THREE.MeshStandardMaterial({ color: '#fff1c2', emissive: '#ffd27a', emissiveIntensity: 0.6, roughness: 0.2, transparent: true, opacity: 0.92 }));
  const lantern = new THREE.Mesh(own(new THREE.CylinderGeometry(1.2, 1.2, 2.2, 20)), lampMat);
  lantern.position.copy(lhC).setY(lanternY);
  group.add(lantern);
  batch.add(own(new THREE.SphereGeometry(1.35, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2)), redMat, M(lhC.clone().setY(lanternY + 1.1)));
  const beamPivot = new THREE.Group();
  beamPivot.position.copy(lhC).setY(lanternY);
  // The lamp's sweep: a soft additive shaft that fades along its length and toward its edges, so it reads as light
  // in the evening air, never as a solid wedge (front faces only: a camera inside it sees nothing).
  const beamMat = own(new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color('#ffe7a8') } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vAlong = clamp(-position.y / 60.0, 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform vec3 uColor;
      varying float vAlong;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        float facing = abs(dot(normalize(vN), normalize(vView)));
        float a = uOpacity * pow(1.0 - vAlong, 1.8) * smoothstep(0.05, 0.7, facing) * smoothstep(0.0, 0.05, vAlong);
        if (a < 0.002) discard;
        gl_FragColor = vec4(uColor * a, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide, fog: false,
  }));
  const beamGeo = own(new THREE.ConeGeometry(5, 60, 24, 6, true));
  beamGeo.translate(0, -30, 0);
  for (const s of [1, -1]) {
    const b = new THREE.Mesh(beamGeo, beamMat);
    b.rotation.z = (s * Math.PI) / 2;
    b.raycast = () => {}; // light, not scenery: camera view checks look straight through it
    beamPivot.add(b);
  }
  beamPivot.visible = false;
  group.add(beamPivot);
  batch.add(unitBox, stiltMat, M(hookPos.clone().setY(DECK_H + 1.15).addScaledVector(base.out, 0.12), undefined, new THREE.Vector3(0.16, 2.3, 0.16)));
  batch.add(own(new THREE.TorusGeometry(0.1, 0.025, 6, 12, Math.PI * 1.4)), darkSteel, M(hookPos.clone(), yawQ(yawOf(base.out))));
  // Gate across the walk from the joint ledge to the terrace, behind the rescuer and off the deck, hinged on the side
  // furthest from the ropes, the firing spot and the anchor rock. It shuts when the tide takes the Base.
  let gateHinge = base.c.clone(), gateBest = -Infinity, gateSg = 1;
  for (const sg of [1, -1]) {
    const h = base.c.clone().addScaledVector(base.out, 3.3).addScaledVector(base.side, sg * 2.0);
    let d = Infinity;
    route.edges.forEach((e, ei) => { if (e.from === 0 || e.to === 0) d = Math.min(d, segDist(h.x, h.z, cables[ei].seg)); });
    const e0 = route.edges.find((e) => e.from === 0);
    if (e0) {
      const dir = posts[e0.to].c.clone().sub(base.c).setY(0).normalize();
      d = Math.min(d, base.c.clone().addScaledVector(dir, -1.1).addScaledVector(new THREE.Vector3(-dir.z, 0, dir.x), 0.75).setY(0).distanceTo(h.clone().setY(0)) + 0.5);
    }
    d = Math.min(d, Math.hypot(h.x - (base.c.x + peaks[0].back.x * peaks[0].anchorD), h.z - (base.c.z + peaks[0].back.z * peaks[0].anchorD)));
    if (d > gateBest) { gateBest = d; gateHinge = h.setY(DECK_H); gateSg = sg; }
  }
  batch.add(unitBox, white, M(gateHinge.clone().setY(DECK_H + 0.65), undefined, new THREE.Vector3(0.2, 1.3, 0.2)));
  const gateArm = new THREE.Group();
  gateArm.position.copy(gateHinge).setY(DECK_H + 1.2);
  gateArm.rotation.y = yawOf(base.side.clone().multiplyScalar(-gateSg)); // local +x points across the walk
  const armPivot = new THREE.Group();
  gateArm.add(armPivot);
  for (let i = 0; i < 6; i++) {
    const seg = new THREE.Mesh(unitBox, i % 2 ? stiltMat : darkSteel); // a plain timber boom with steel bands, no stripes
    seg.scale.set(0.55, 0.12, 0.08);
    seg.position.set(0.3 + i * 0.55, 0, 0);
    armPivot.add(seg);
  }
  group.add(gateArm);
  let gateShut = 0;
  // open, the boom lies swung back flat along the ledge edge (never stands up as a pole); shut, it bars the walk
  const gateOpenYaw = Math.atan2(Math.sin(yawOf(base.out.clone().negate()) - gateArm.rotation.y), Math.cos(yawOf(base.out.clone().negate()) - gateArm.rotation.y));
  const applyGate = () => { armPivot.rotation.y = (1 - gateShut) * gateOpenYaw; };
  applyGate();

  // ---------------------------------------------------------- beacons for the finale (a triangle of three lights)
  const glowTex = own(glowTexture());
  const beaconSprites: THREE.Sprite[] = [];
  {
    let best: [number, number] = [1, 2], bestA = -1;
    for (let i = 1; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = posts[i].c.clone().sub(base.c), b = posts[j].c.clone().sub(base.c);
      const area = Math.abs(a.x * b.z - a.z * b.x);
      if (area > bestA) { bestA = area; best = [i, j]; }
    }
    const pts = [new THREE.Vector3(lhC.x, lanternY, lhC.z), hornTops[best[0]], hornTops[best[1]]];
    const lampGeo = own(new THREE.SphereGeometry(0.22, 10, 8));
    for (let k = 0; k < 3; k++) {
      if (k > 0) {
        const lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.position.copy(pts[k]);
        group.add(lamp);
      }
      const sp = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: glowTex, color: '#ffd68a', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })));
      sp.position.copy(pts[k]);
      sp.scale.setScalar(k === 0 ? 12 : 7);
      sp.visible = false;
      // a glow, not scenery: raycasts ignore visibility, so a hidden 7 m quad would block every camera view check
      sp.raycast = () => {};
      group.add(sp);
      beaconSprites.push(sp);
    }
  }

  // ---------------------------------------------------------- kite: white weather mast at the pointed tip
  let cups: THREE.Group | null = null;
  if (mast) {
    const mb = mast;
    batch.add(own(new THREE.CylinderGeometry(0.09, 0.14, 13, 8)), white, M(mb.clone().setY(mb.y + 6.5)));
    batch.add(unitBox, concreteMat, M(mb.clone().setY(mb.y + 0.1), undefined, new THREE.Vector3(0.9, 0.5, 0.9)));
    for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
      batch.add(unitBox, darkSteel, beamM(mb.clone().setY(mb.y + 9), mb.clone().add(new THREE.Vector3(sx * 2.6, 0, sz * 2.6)), 0.02));
    }
    cups = new THREE.Group();
    cups.position.copy(mb).setY(mb.y + 13.2);
    const cupGeo = own(new THREE.SphereGeometry(0.11, 8, 6, 0, Math.PI));
    for (let k = 0; k < 3; k++) {
      const arm = new THREE.Mesh(unitBox, white);
      arm.scale.set(0.7, 0.03, 0.03);
      arm.position.x = 0.35;
      const cup = new THREE.Mesh(cupGeo, white);
      cup.position.set(0.7, 0, 0);
      cup.rotation.y = Math.PI / 2;
      const holder = new THREE.Group();
      holder.rotation.y = (k / 3) * Math.PI * 2;
      holder.add(arm, cup);
      cups.add(holder);
    }
    group.add(cups);
    batch.add(unitBox, redMat, M(mb.clone().setY(mb.y + 12.4), yawQ(windYaw), new THREE.Vector3(0.9, 0.25, 0.02)));
  }

  batch.build(group, (m) => hi && m !== stoneMat && m !== darkMat, (g) => own(g));

  // ---------------------------------------------------------- clearance check (rider feet vs ground, palms vs cables)
  const groundAt = (x: number, z: number) => Math.max(islandGround(x, z), peakGround(x, z));
  const onDeck = (p: THREE.Vector3, v: number) => {
    const { c, out, side } = posts[v];
    const dx = p.x - c.x, dz = p.z - c.z;
    return Math.abs(dx * out.x + dz * out.z) < DECK_HALF.along + 0.1 && Math.abs(dx * side.x + dz * side.z) < DECK_HALF.across + 0.1;
  };
  route.edges.forEach((e, ei) => {
    const cb = cables[ei], p = new THREE.Vector3();
    let worst = Infinity, wu = 0;
    for (let i = 1; i < 80; i++) {
      const u = i / 80;
      cablePoint(cb.a, cb.b, cb.sag, u, p);
      if (onDeck(p, e.from) || onDeck(p, e.to)) continue;
      const clear = p.y - HANG_H - groundAt(p.x, p.z);
      if (clear < worst) { worst = clear; wu = u; }
    }
    if (worst < 0.3) console.warn(`[islands] edge ${e.number}: rider clearance ${worst.toFixed(2)} m at u=${wu.toFixed(2)}`);
  });

  // ---------------------------------------------------------- footprints and channel widths
  const footprints: Footprint[] = routeIsles.map((s, i) => {
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, land = 0;
    for (let j = 0; j < s.nz; j++) for (let k = 0; k < s.nx; k++) {
      if (s.F[j * s.nx + k] >= 0) continue;
      land++;
      const dx = s.gx0 + k * CELL - s.px, dz = s.gz0 + j * CELL - s.pz;
      const u = dx * s.ox + dz * s.oz, v = -dx * s.oz + dz * s.ox;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    let channel = Infinity, isleGap = Infinity;
    const others = routeCoast.filter((_, j) => j !== i).flat(), barCoast = coastPoints(bar, 1);
    for (const [ax, az] of routeCoast[i]) {
      for (const [bx, bz] of others) isleGap = Math.min(isleGap, Math.hypot(ax - bx, az - bz));
      for (const [bx, bz] of barCoast) channel = Math.min(channel, Math.hypot(ax - bx, az - bz));
    }
    channel = Math.min(channel, isleGap);
    // (the wave-covered sandbar sits close to pickup 0's island on purpose; only island-to-island gaps must be wide)
    if (isleGap < 2 * SEP - CELL * 1.5) console.warn(`[islands] island at vertex ${s.vertex}: channel only ${isleGap.toFixed(1)} m`);
    return { vertex: s.vertex, kind: s.kind, along: Math.round(maxU - minU), across: Math.round(maxV - minV), area: Math.round(land * CELL * CELL), channel: Math.round(channel * 10) / 10 };
  });
  group.userData.footprints = footprints;
  const landRect = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const s of isles) for (let j = 0; j < s.nz; j++) for (let k = 0; k < s.nx; k++) {
    if (s.F[j * s.nx + k] >= 0) continue;
    const x = s.gx0 + k * CELL, z = s.gz0 + j * CELL;
    landRect.minX = Math.min(landRect.minX, x); landRect.maxX = Math.max(landRect.maxX, x);
    landRect.minZ = Math.min(landRect.minZ, z); landRect.maxZ = Math.max(landRect.maxZ, z);
  }

  // ---------------------------------------------------------- shore map: R = smooth proximity to land, G = reef, B = coral
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const s of isles) {
    minX = Math.min(minX, s.gx0); minZ = Math.min(minZ, s.gz0);
    maxX = Math.max(maxX, s.gx0 + (s.nx - 1) * CELL); maxZ = Math.max(maxZ, s.gz0 + (s.nz - 1) * CELL);
  }
  const margin = 150;
  const size = Math.max(maxX - minX, maxZ - minZ) + margin * 2;
  const x0 = (minX + maxX) / 2 - size / 2, z0 = (minZ + maxZ) / 2 - size / 2;
  const N = hi ? 1024 : 512;
  const px = size / N;
  const landMask = new Uint8Array(N * N);
  const cellRange = (a: number, b: number, o: number) => [Math.max(0, Math.floor((a - o) / px)), Math.min(N - 1, Math.ceil((b - o) / px))];
  for (const s of isles) {
    const [i0, i1] = cellRange(s.gx0, s.gx0 + (s.nx - 1) * CELL, x0), [j0, j1] = cellRange(s.gz0, s.gz0 + (s.nz - 1) * CELL, z0);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (sampleGrid(s, s.F, x0 + (i + 0.5) * px, z0 + (j + 0.5) * px, 9) < 0) landMask[j * N + i] = 1;
    }
  }
  // the rock peaks rise from the shallows: their feet count as land for the shallow water and the foam
  for (const pk of peaks) {
    const [i0, i1] = cellRange(pk.c.x - pk.footR, pk.c.x + pk.footR, x0), [j0, j1] = cellRange(pk.c.z - pk.footR, pk.c.z + pk.footR, z0);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = x0 + (i + 0.5) * px - pk.c.x, dz = z0 + (j + 0.5) * px - pk.c.z, rho = Math.hypot(dx, dz);
      if (rho < pk.footR && peakAt(pk, rho, Math.atan2(dz, dx)).h > 0.05) landMask[j * N + i] = 1;
    }
  }
  const d2 = distanceTransform(landMask, N);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = N;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const img = ctx.createImageData(N, N);
  // Every island keeps its own fringing reef; between islands the sea floor drops away into deep blue channels (the
  // reef never reaches within 10 m of the midline between two islands, so no shallow flat ever joins them).
  const midlineGap = (x: number, z: number) => {
    let d1 = Infinity, d2b = Infinity;
    for (const s of routeIsles) {
      const d = segDist(x, z, s.skel);
      if (d < d1) { d2b = d1; d1 = d; } else if (d < d2b) d2b = d;
    }
    return (d2b - d1) / 2;
  };
  for (let j = 0; j < N; j++) {
    const z = z0 + (j + 0.5) * px;
    for (let i = 0; i < N; i++) {
      const k = j * N + i, x = x0 + (i + 0.5) * px;
      const dm = Math.max(0, Math.sqrt(d2[k]) * px - px * 0.5);
      let r = 1, reefSd = -40;
      if (landMask[k]) reefSd = Math.min(13, midlineGap(x, z) - 10);
      else {
        if (dm < 40) {
          const fringe = 13 + (fbm(x * 0.025 + 3.7, z * 0.025, 3) - 0.44) * 14 + (vnoise(x * 0.09, z * 0.09) - 0.5) * 4;
          reefSd = Math.min(fringe - dm, midlineGap(x, z) - 10);
        }
        // the reef flat is turquoise; off it the bottom falls away: a narrow clear rim along the beach, then deep water
        const inside = 0.64 + 0.33 * Math.exp(-dm / 15);
        const rim = (0.64 + 0.33 * Math.exp(-dm / 15)) * Math.exp(-Math.max(0, dm - 2.5) / 5.5);
        const outside = 0.3 * Math.exp(-Math.max(0, -reefSd) / 6);
        r = Math.max(rim, outside + (inside - outside) * smooth(-2.5, 2.5, reefSd));
      }
      img.data[k * 4] = Math.round(r * 255);
      img.data[k * 4 + 1] = Math.round(smooth(-10, 10, reefSd) * 255);
      img.data[k * 4 + 2] = 0;
      img.data[k * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // Coral and weed patches on the seabed: soft blotches in clusters, in the lagoon and on the islands' shelves.
  ctx.globalCompositeOperation = 'lighten';
  const blotches = hi ? 320 : 170;
  for (let made = 0, t = 0; made < blotches && t < 4000; t++) {
    const x = x0 + rand() * size, z = z0 + rand() * size;
    const i = Math.floor((x - x0) / px), j = Math.floor((z - z0) / px), k = j * N + i;
    const dm = Math.sqrt(d2[k]) * px;
    if (landMask[k] || dm < 6 || img.data[k * 4 + 1] < 170) continue;
    const count = 3 + Math.floor(rand() * 6);
    for (let q = 0; q < count; q++) {
      const bx = x + (rand() - 0.5) * 18, bz = z + (rand() - 0.5) * 18;
      const r = (1.5 + rand() * 4.5) / px, v = Math.round(110 + rand() * 120);
      const cx = (bx - x0) / px, cz = (bz - z0) / px;
      const grad = ctx.createRadialGradient(cx, cz, 0, cx, cz, r);
      grad.addColorStop(0, `rgb(0,0,${v})`);
      grad.addColorStop(0.55, `rgb(0,0,${Math.round(v * 0.6)})`);
      grad.addColorStop(1, 'rgb(0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(cx - r, cz - r, r * 2, r * 2);
      made++;
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  const shoreMap = own(new THREE.CanvasTexture(canvas));
  shoreMap.flipY = false;
  shoreMap.colorSpace = THREE.NoColorSpace;
  shoreMap.wrapS = shoreMap.wrapT = THREE.ClampToEdgeWrapping;
  shoreMap.minFilter = THREE.LinearMipmapLinearFilter;
  shoreMap.generateMipmaps = true;
  const shoreRect = { x0, z0, size };

  // ---------------------------------------------------------- terrace spots (16 people)
  const tSpots: THREE.Vector3[] = [];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    tSpots.push(terraceC.clone().addScaledVector(base.out, (i - 1.5) * 1.15).addScaledVector(base.side, (j - 1.5) * 1.15).setY(DECK_H));
  }

  // ---------------------------------------------------------- live state
  let beacons = 0;
  /** How far an island has sunk: a little by 65 % (foam), more by 85 % (wet), fully under at 100 %. */
  const sinkFor = (f: number, maxH: number) => {
    const ff = clamp01(f), H = Math.max(1, maxH);
    if (ff <= 0.65) return (ff / 0.65) * 0.35 * H;
    if (ff <= 0.85) return 0.35 * H + ((ff - 0.65) / 0.2) * 0.35 * H;
    return 0.7 * H + ((ff - 0.85) / 0.15) * (0.3 * H + 0.8);
  };
  const wetTint = new THREE.Color(CsandWet.r / Csand.r, CsandWet.g / Csand.g, CsandWet.b / Csand.b);
  const white1 = new THREE.Color(1, 1, 1);

  const api: IslandWorld = {
    group, shoreMap, shoreRect, landRect,
    setFlood(per, tideLevel) {
      const f0 = per[0] ?? 0;
      for (const s of sinking) {
        if (s.kind === 'bar') {
          s.sink = 0.6 * smooth(0, 0.2, f0);
          s.root.position.y = -s.sink;
          continue;
        }
        const f = per[s.pickup] ?? 0;
        s.flood = f;
        s.sink = sinkFor(f, s.maxH);
        s.root.position.y = -s.sink;
        s.terrainMat?.color.copy(white1).lerp(wetTint, smooth(0.85, 1, f) * 0.8);
        if (s.foamMat && s.foam) {
          const amt = smooth(0.3, 0.65, f);
          s.foam.visible = amt > 0.01;
          s.foamMat.uniforms.uAmt.value = amt;
          s.foamMat.uniforms.uSink.value = s.sink;
          s.foamMat.uniforms.uTide.value = tideLevel;
          s.foamMat.uniforms.uLevel.value = tideLevel + 0.14;
        }
      }
    },
    setGateShut(f) {
      gateShut = clamp01(f);
      applyGate();
    },
    setBeacons(f) {
      beacons = clamp01(f);
    },
    update(_dt, time, day) {
      wind.uTime.value = time;
      beamPivot.rotation.y = time * 0.7;
      const evening = smooth(0.55, 1.15, day);
      beamMat.uniforms.uOpacity.value = evening * 0.16;
      beamPivot.visible = evening > 0.02;
      lampMat.emissiveIntensity = 0.6 + evening * 1.6 + beacons * 1.2;
      if (cups) cups.rotation.y = time * 5.5;
      beaconSprites.forEach((sp, k) => {
        const m = sp.material as THREE.SpriteMaterial;
        m.opacity = Math.max(k === 0 ? evening * 0.5 : 0, beacons * (0.85 + 0.15 * Math.sin(time * 3 + k)));
        sp.visible = m.opacity > 0.005;
      });
      for (const s of sinking) if (s.foamMat) s.foamMat.uniforms.uTime.value = time;
    },
    terraceSpots() {
      return tSpots.map((v) => v.clone());
    },
    hookWorld(out) {
      return out.copy(hookPos);
    },
    sandLanding(pickup) {
      const s = routeIsles.find((x) => x.pickup === pickup) ?? routeIsles.find((x) => x.kind === 'diver') ?? routeIsles[0];
      const l = s.landing ?? new THREE.Vector3(s.px + s.ox * 16, 0.5, s.pz + s.oz * 16);
      return new THREE.Vector3(l.x, l.y - s.sink, l.z);
    },
    sandbarWorld(out) {
      return out.set(bar.cx, 0.38 - bar.sink, bar.cz);
    },
    dispose() {
      group.removeFromParent();
      for (const d of disposables) d.dispose();
      group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
      group.clear();
    },
  };
  api.setFlood(route.pickups.map(() => 0), 0);
  return api;
}
