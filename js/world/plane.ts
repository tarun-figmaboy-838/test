// Original high-wing twin-turboprop utility aircraft (~19.6 m span, ~15.4 m long), built procedurally and painted
// on canvas textures at start-up (no image files):
// - lofted fuselage: drooped radome, framed multi-pane windscreen, anti-glare panel, flush cabin windows, upswept
//   tail cone, gear sponsons and a roof fairing that the wing sits in;
// - tapered aerofoil wing with rounded tips, de-icing boots, flap and aileron lines, orange tips;
// - faired nacelles with intake lips, exhaust stubs and soot; twisted, tapered four-blade props with a blur disc;
// - aerofoil fin with a dorsal fillet, tailplane, rudder and elevator lines;
// - retractable gear (legs physically reach the axles; open wells and doors when down, closed doors when up);
// - nav, beacon and strobe lights that blink in time;
// - a cargo-cabin interior (ribbed lining, floor with tie-down rails, webbing benches, lamps, jump light, cargo)
//   behind a sliding door on the right side, so the jump can be filmed from inside.
// The livery is original: white, orange tail and cheat line, grey band with a lifebuoy emblem. Nose = local +z,
// up = +y, left wing = +x, so the door side (right) is -x. group.lookAt(target) aims the nose.

import * as THREE from 'three';

// ------------------------------------------------------------------ layout constants (plane space, metres)
const FLOOR_Y = -0.8;
const DOOR_Z0 = -0.4;
const DOOR_Z1 = 1.0;
const DOOR_TOP = 0.78;
const DOOR_ZC = (DOOR_Z0 + DOOR_Z1) / 2;
const CABIN_Z0 = -2.45; // aft bulkhead
const CABIN_Z1 = 4.25; // cockpit bulkhead
const DOOR_POP = 0.09;
const DOOR_SLIDE = 1.45;
const PROP_X = 3.3;
const PROP_Y = 1.08;
const PROP_Z = 4.08;
const PROP_R = 1.35;
/** Diver queue on the cabin floor: slot 0 crouched at the door, 1-4 forward along the cabin. */
const SLOTS: readonly (readonly [number, number])[] = [[-0.5, DOOR_ZC], [0.26, 1.0], [0.28, 1.75], [0.3, 2.5], [0.32, 3.25]];
// From the aft bulkhead looking forward: the queue faces the lens and the open door with its sky sits frame-left.
const CAM_POS = new THREE.Vector3(0.5, 0.72, -2.05);
const CAM_LOOK = new THREE.Vector3(-0.35, -0.12, 1.7);
/** Cabin windows sit between frames, which are 0.5 m apart. */
const WIN = { hz: 0.17, hy: 0.225, r: 0.08, yc: 0.32 };
const FRAMES = [-1.97, -1.47, -0.97, -0.47, 1.07, 1.57, 2.07, 2.57, 3.07, 3.57, 4.07];

type Knot = readonly [number, number];
type ZT = [number, number]; // (z, theta) on a body

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

// ------------------------------------------------------------------ curves
/** Monotone cubic interpolation through knots (x ascending); clamped outside the range. */
function curve(knots: readonly Knot[]): (x: number) => number {
  const n = knots.length;
  const xs = knots.map((k) => k[0]);
  const ys = knots.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array<number>(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const smooth = (u: number) => { const v = clamp(u, 0, 1); return v * v * (3 - 2 * v); };

// ------------------------------------------------------------------ lofted bodies
interface Sec { top: number; bot: number; mid: number; hw: number; nT: number; nB: number; hump: number }

interface BodyDef {
  top: readonly Knot[]; bot: readonly Knot[]; mid: readonly Knot[]; hw: readonly Knot[];
  nTop: readonly Knot[]; nBot: readonly Knot[]; hump?: readonly Knot[]; x?: number;
}

/**
 * A lofted body along z. Each station is a superellipse with separate upper/lower half-heights and squareness,
 * plus an optional roof hump. theta runs -pi/2 (belly) -> 0 (+x side) -> pi/2 (top) -> pi (-x side) -> 3pi/2.
 */
class Body {
  readonly zMin: number;
  readonly zMax: number;
  readonly x0: number;
  private readonly f: { top: (z: number) => number; bot: (z: number) => number; mid: (z: number) => number; hw: (z: number) => number; nT: (z: number) => number; nB: (z: number) => number; hump: (z: number) => number };
  private readonly s: Sec = { top: 0, bot: 0, mid: 0, hw: 0, nT: 2, nB: 2, hump: 0 };
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly dt = new THREE.Vector3();
  private readonly dz = new THREE.Vector3();

  constructor(def: BodyDef) {
    this.f = {
      top: curve(def.top), bot: curve(def.bot), mid: curve(def.mid), hw: curve(def.hw),
      nT: curve(def.nTop), nB: curve(def.nBot), hump: def.hump ? curve(def.hump) : () => 0,
    };
    this.zMin = Math.min(def.top[0][0], def.hw[0][0]);
    this.zMax = Math.max(def.top[def.top.length - 1][0], def.hw[def.hw.length - 1][0]);
    this.x0 = def.x ?? 0;
  }

  sec(z: number): Sec {
    const s = this.s, f = this.f;
    s.top = f.top(z); s.bot = f.bot(z); s.mid = f.mid(z); s.hw = Math.max(0, f.hw(z));
    s.nT = f.nT(z); s.nB = f.nB(z); s.hump = f.hump(z);
    return s;
  }

  /** Surface point. inset shrinks the section; off moves along the outward normal. */
  point(z: number, th: number, out: THREE.Vector3, inset = 0, off = 0): THREE.Vector3 {
    this.raw(z, th, inset, out);
    if (off !== 0) {
      const p = out.clone();
      this.normal(z, th, out, inset);
      out.multiplyScalar(off).add(p);
    }
    return out;
  }

  normal(z: number, th: number, out: THREE.Vector3, inset = 0): THREE.Vector3 {
    const e = 1e-3;
    this.raw(z, th + e, inset, this.a); this.raw(z, th - e, inset, this.b); this.dt.subVectors(this.a, this.b);
    this.raw(z + e, th, inset, this.a); this.raw(z - e, th, inset, this.b); this.dz.subVectors(this.a, this.b);
    out.crossVectors(this.dt, this.dz);
    const l = out.length();
    if (l < 1e-10) return out.set(0, 0, z > (this.zMin + this.zMax) / 2 ? 1 : -1);
    return out.divideScalar(l);
  }

  /** theta of the point at height y on one side (+1 = +x, -1 = -x). Ignores the roof hump. */
  theta(z: number, y: number, side: number, inset = 0): number {
    const s = this.sec(z);
    const up = y >= s.mid;
    const n = up ? s.nT : s.nB;
    const b = Math.max(1e-6, (up ? s.top - s.mid : s.mid - s.bot) - inset);
    const q = clamp((y - s.mid) / b, -1, 1);
    const t = Math.asin(Math.sign(q) * Math.pow(Math.abs(q), n / 2));
    return side > 0 ? t : Math.PI - t;
  }

  /** Half-width of the section at height y (no hump). */
  halfWidth(z: number, y: number, inset = 0): number {
    const p = this.raw(z, this.theta(z, y, 1, inset), inset, new THREE.Vector3());
    return p.x - this.x0;
  }

  uv(z: number, th: number): [number, number] {
    return [(z - this.zMin) / (this.zMax - this.zMin), (th + HALF_PI) / TAU];
  }

  private raw(z: number, th: number, inset: number, out: THREE.Vector3): THREE.Vector3 {
    const s = this.sec(z);
    const c = Math.cos(th), sn = Math.sin(th);
    const up = sn >= 0;
    const e = 2 / (up ? s.nT : s.nB);
    const px = Math.sign(c) * Math.pow(Math.abs(c), e);
    const py = Math.sign(sn) * Math.pow(Math.abs(sn), e);
    const hw = Math.max(0, s.hw - inset);
    const b = Math.max(0, (up ? s.top - s.mid : s.mid - s.bot) - inset);
    let y = s.mid + b * py;
    if (up && s.hump > 0) y += s.hump * Math.pow(Math.max(0, 1 - px * px), 1.5);
    return out.set(this.x0 + hw * px, y, z);
  }
}

/** Loft a body over a (z, theta) grid. Faces point outward unless inward is set. */
function loft(body: Body, zs: readonly number[], ths: readonly number[], o: { inset?: number; inward?: boolean; skip?: (z0: number, z1: number, t0: number, t1: number) => boolean; uv?: (z: number, th: number) => [number, number] } = {}): THREE.BufferGeometry {
  const nz = zs.length, nt = ths.length, inset = o.inset ?? 0;
  const pos = new Float32Array(nz * nt * 3), nor = new Float32Array(nz * nt * 3), uv = new Float32Array(nz * nt * 2);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < nz; i++) {
    for (let j = 0; j < nt; j++) {
      const k = i * nt + j;
      body.point(zs[i], ths[j], p, inset);
      body.normal(zs[i], ths[j], n, inset);
      if (o.inward) n.negate();
      pos.set([p.x, p.y, p.z], k * 3);
      nor.set([n.x, n.y, n.z], k * 3);
      uv.set(o.uv ? o.uv(zs[i], ths[j]) : body.uv(zs[i], ths[j]), k * 2);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < nz - 1; i++) {
    for (let j = 0; j < nt - 1; j++) {
      if (o.skip && o.skip(zs[i], zs[i + 1], ths[j], ths[j + 1])) continue;
      const a = i * nt + j, b = a + 1, c = a + nt, d = c + 1;
      if (o.inward) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * A patch of points given in (z, theta) on a body, offset along the normal. Each triangle is oriented so it faces
 * outward (or inward) whatever order the caller listed it in.
 */
function paramPatch(body: Body, pts: readonly ZT[], tris: readonly number[], off: number, o: { inset?: number; inward?: boolean; uv?: boolean } = {}): THREE.BufferGeometry {
  const inset = o.inset ?? 0;
  const pos = new Float32Array(pts.length * 3), nor = new Float32Array(pts.length * 3), uv = new Float32Array(pts.length * 2);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  pts.forEach(([z, th], k) => {
    body.point(z, th, p, inset, off);
    body.normal(z, th, n, inset);
    if (o.inward) n.negate();
    pos.set([p.x, p.y, p.z], k * 3);
    nor.set([n.x, n.y, n.z], k * 3);
    if (o.uv !== false) uv.set(body.uv(z, th), k * 2);
  });
  const idx: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    // Outward <=> (b - a) x (c - a) < 0 in (z, theta) coordinates (see loft()).
    const cr = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    const outward = cr < 0;
    if (outward !== !!o.inward) idx.push(a, b, c);
    else idx.push(a, c, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Grid patch: rows of points (each row the same length), e.g. a bilinear quad. */
function gridPts(rows: ZT[][]): { pts: ZT[]; tris: number[] } {
  const pts: ZT[] = [], tris: number[] = [];
  const nb = rows[0].length;
  rows.forEach((r) => pts.push(...r));
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < nb - 1; j++) {
      const a = i * nb + j, b = a + 1, c = a + nb, d = c + 1;
      tris.push(a, b, c, b, d, c);
    }
  }
  return { pts, tris };
}

function quadPts(c: readonly ZT[], nu: number, nv: number): ZT[][] {
  const rows: ZT[][] = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu, row: ZT[] = [];
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      row.push([
        lerp(lerp(c[0][0], c[1][0], u), lerp(c[3][0], c[2][0], u), v),
        lerp(lerp(c[0][1], c[1][1], u), lerp(c[3][1], c[2][1], u), v),
      ]);
    }
    rows.push(row);
  }
  return rows;
}

/** Centre + concentric rings of a closed outline (a rounded rectangle), for small curved patches. */
function ringPts(outline: readonly ZT[], rings = 3): { pts: ZT[]; tris: number[] } {
  let cz = 0, ct = 0;
  for (const [z, t] of outline) { cz += z; ct += t; }
  cz /= outline.length; ct /= outline.length;
  const n = outline.length;
  const pts: ZT[] = [[cz, ct]], tris: number[] = [];
  for (let r = 1; r <= rings; r++) {
    const f = r / rings;
    for (const [z, t] of outline) pts.push([cz + (z - cz) * f, ct + (t - ct) * f]);
  }
  for (let k = 0; k < n; k++) tris.push(0, 1 + k, 1 + ((k + 1) % n));
  for (let r = 1; r < rings; r++) {
    const a0 = 1 + (r - 1) * n, b0 = 1 + r * n;
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      tris.push(a0 + k, a0 + k1, b0 + k1, a0 + k, b0 + k1, b0 + k);
    }
  }
  return { pts, tris };
}

/** Rounded rectangle in (z, y), mapped to (z, theta) on one side of a body. */
function roundRect(body: Body, zc: number, yc: number, hz: number, hy: number, r: number, side: number, inset = 0, per = 4): ZT[] {
  // Corners plus subdivided straight edges, so flat triangles never dip under the curved skin.
  const zy: [number, number][] = [];
  const corners: [number, number, number][] = [[hz - r, hy - r, 0], [-(hz - r), hy - r, HALF_PI], [-(hz - r), -(hy - r), Math.PI], [hz - r, -(hy - r), Math.PI * 1.5]];
  corners.forEach(([cx, cy, a0], k) => {
    for (let i = 0; i <= per; i++) {
      const a = a0 + (i / per) * HALF_PI;
      zy.push([zc + cx + r * Math.cos(a), yc + cy + r * Math.sin(a)]);
    }
    const [nx, ny, na] = corners[(k + 1) % 4];
    const ez = zc + nx + r * Math.cos(na), ey = yc + ny + r * Math.sin(na);
    const [sz, sy] = zy[zy.length - 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(ez - sz, ey - sy) / 0.07));
    for (let i = 1; i < steps; i++) zy.push([lerp(sz, ez, i / steps), lerp(sy, ey, i / steps)]);
  });
  return zy.map(([z, y]) => [z, body.theta(z, y, side, inset)] as ZT);
}

// ------------------------------------------------------------------ lifting surfaces
interface LiftDef {
  half: number; stations: readonly number[]; mirror: boolean;
  chord: (f: number) => number; le: (f: number) => number; y: (f: number) => number; t: (f: number) => number;
  camber: number; tip: number; m?: number; u?: (f: number) => number;
}

function naca(x: number, t: number): number {
  return 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1036 * x * x * x * x);
}
function camberLine(x: number, m: number): number {
  const p = 0.4;
  return x < p ? (m / (p * p)) * (2 * p * x - x * x) : (m / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * x - x * x);
}

/** Tapered aerofoil surface, span along +x (mirrored to -x if asked), chord along -z from the leading edge. */
function liftingSurface(d: LiftDef): THREE.BufferGeometry {
  const M = d.m ?? 16;
  const L = 2 * M + 1;
  const xcs: number[] = [];
  for (let j = 0; j <= M; j++) xcs.push(0.5 * (1 - Math.cos((Math.PI * j) / M)));
  const fs: number[] = d.mirror ? [...d.stations.slice(1).map((f) => -f).reverse(), ...d.stations] : [...d.stations];
  const pos: number[] = [], uv: number[] = [];
  for (const fsgn of fs) {
    const f = Math.abs(fsgn);
    const x = fsgn * d.half;
    const k = f > d.tip ? Math.sqrt(Math.max(0, 1 - ((f - d.tip) / (1 - d.tip)) ** 2)) : 1;
    const c0 = d.chord(f), c = c0 * k;
    const le = d.le(f) - 0.3 * c0 * (1 - k);
    const yc = d.y(f), t = d.t(f);
    const u = d.u ? d.u(fsgn) : d.mirror ? (fsgn + 1) / 2 : f;
    for (let j = 0; j < L; j++) {
      const upper = j <= M;
      const xc = upper ? xcs[M - j] : xcs[j - M];
      const yy = (camberLine(xc, d.camber) + (upper ? 1 : -1) * naca(xc, t)) * c;
      pos.push(x, yc + yy, le - xc * c);
      uv.push(u, upper ? 0.5 * (1 - xc) : 0.5 + 0.5 * xc);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < fs.length - 1; i++) {
    for (let j = 0; j < L - 1; j++) {
      const a = i * L + j, b = a + 1, c = a + L, e = c + 1;
      idx.push(a, b, c, b, e, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ geometry merging
/** Merges geometries (indexed or not) into one indexed geometry with per-vertex colours. */
class Merge {
  private pos: number[] = [];
  private nor: number[] = [];
  private uvs: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];
  private n = 0;
  private readonly c = new THREE.Color();

  get count(): number { return this.n; }

  add(g: THREE.BufferGeometry, color?: THREE.ColorRepresentation, m?: THREE.Matrix4): number {
    if (m) g.applyMatrix4(m);
    if (!g.attributes.normal) g.computeVertexNormals();
    const p = g.attributes.position, nm = g.attributes.normal, t = g.attributes.uv, c = g.attributes.color;
    if (color !== undefined) this.c.set(color);
    const start = this.n;
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(nm.getX(i), nm.getY(i), nm.getZ(i));
      this.uvs.push(t ? t.getX(i) : 0, t ? t.getY(i) : 0);
      if (color !== undefined) this.col.push(this.c.r, this.c.g, this.c.b);
      else if (c) this.col.push(c.getX(i), c.getY(i), c.getZ(i));
      else this.col.push(1, 1, 1);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.idx.push(start + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(start + i);
    this.n += p.count;
    g.dispose();
    return start;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const UPV = new THREE.Vector3(0, 1, 0);

/** Cylinder from a to b (radius ra at a, rb at b). */
function rod(a: THREE.Vector3, b: THREE.Vector3, ra: number, seg = 8, rb = ra): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const g = new THREE.CylinderGeometry(rb, ra, len, seg, 1, false);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UPV, d.divideScalar(len)));
  g.translate(a.x, a.y, a.z);
  return g;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ------------------------------------------------------------------ the aircraft
interface Window { side: number; zc: number; yc: number }

export class Plane {
  readonly group = new THREE.Group();
  private props: THREE.Group[] = [];
  private blades: THREE.Mesh[] = [];
  private blurs: THREE.Mesh[] = [];
  private blurMat!: THREE.MeshBasicMaterial;
  private door = new THREE.Group();
  private doorSill = new THREE.Object3D();
  private gearDown = new THREE.Group();
  private gearClosed!: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private texs: THREE.Texture[] = [];
  private spin = 0;
  private rpm = 1;
  private time = 0;
  private doorF = 0;
  private cabinOn = false;
  private cabinLight!: THREE.PointLight;
  private glowInt!: THREE.BufferAttribute; // interior glow colours (lamps + jump light)
  private glowBase!: Float32Array;
  private lampRange: [number, number] = [0, 0];
  private jumpRed: [number, number] = [0, 0];
  private jumpGreen: [number, number] = [0, 0];
  private beaconCol!: THREE.BufferAttribute; // exterior light lenses
  private beaconBase!: Float32Array;
  private beaconRanges: [number, number][] = [];
  private glowPts!: THREE.BufferAttribute; // light glow sprites
  private readonly tmpQ = new THREE.Quaternion();

  private readonly hull: Body;
  private readonly lining: Body;
  private readonly zs: number[];
  private readonly ths: number[];
  private readonly doorT0: number; // theta of the door top edge (right side)
  private readonly doorT1: number; // theta of the sill edge

  constructor() {
    this.group.name = 'Plane';

    // ---------------------------------------------------------------- bodies
    this.hull = new Body({
      top: [[-7.8, 0.8], [-7.66, 0.9], [-7.4, 0.97], [-6.5, 1.02], [-5.0, 1.1], [-3.6, 1.16], [-2.6, 1.18], [4.95, 1.18], [5.15, 1.15], [5.5, 0.92], [5.85, 0.6], [6.3, 0.36], [6.9, 0.14], [7.3, 0.0], [7.52, -0.1], [7.6, -0.18]],
      bot: [[-7.8, 0.8], [-7.66, 0.7], [-7.4, 0.62], [-6.5, 0.32], [-5.2, -0.25], [-4.0, -0.82], [-3.2, -1.06], [-2.6, -1.12], [4.6, -1.12], [5.6, -1.06], [6.4, -0.92], [6.95, -0.72], [7.3, -0.52], [7.5, -0.34], [7.6, -0.18]],
      mid: [[-7.8, 0.8], [-7.4, 0.795], [-6.5, 0.69], [-5.2, 0.44], [-4.0, 0.17], [-3.2, 0.06], [-2.6, 0.03], [4.6, 0.03], [5.6, 0.0], [6.4, -0.1], [7.0, -0.15], [7.6, -0.18]],
      hw: [[-7.8, 0], [-7.74, 0.09], [-7.6, 0.16], [-7.2, 0.24], [-6.5, 0.36], [-5.5, 0.62], [-4.2, 0.93], [-3.2, 1.1], [-2.6, 1.15], [4.4, 1.15], [5.3, 1.12], [5.9, 1.04], [6.5, 0.84], [7.0, 0.6], [7.32, 0.38], [7.5, 0.21], [7.57, 0.1], [7.6, 0]],
      nTop: [[-7.8, 2.0], [-5.0, 2.2], [-2.6, 2.5], [4.6, 2.5], [5.6, 2.3], [7.6, 2.0]],
      nBot: [[-7.8, 2.0], [-5.0, 2.3], [-2.6, 2.6], [4.4, 2.6], [6.0, 2.3], [7.6, 2.0]],
      hump: [[-1.9, 0], [-1.2, 0.08], [-0.55, 0.165], [2.0, 0.17], [2.5, 0.09], [3.0, 0]],
    });
    // The cabin lining: a fixed section ~9 cm inside the hull and clear of the wing box above.
    this.lining = new Body({
      top: [[CABIN_Z0 - 0.2, 1.08], [CABIN_Z1 + 0.2, 1.08]], bot: [[CABIN_Z0 - 0.2, -1.03], [CABIN_Z1 + 0.2, -1.03]],
      mid: [[CABIN_Z0 - 0.2, 0.03], [CABIN_Z1 + 0.2, 0.03]], hw: [[CABIN_Z0 - 0.2, 1.06], [CABIN_Z1 + 0.2, 1.06]],
      nTop: [[0, 2.5]], nBot: [[0, 2.6]],
    });
    this.zs = stations([[-7.8, -7.3, 0.05], [-7.3, -2.6, 0.18], [-2.6, 4.4, 0.2], [4.4, 7.3, 0.1], [7.3, 7.6, 0.03]], [CABIN_Z0, CABIN_Z1, DOOR_Z0, DOOR_Z1, -1.9, -1.2, -0.55, 2.0, 2.5, 3.0, 7.6]);
    this.doorT0 = this.hull.theta(DOOR_ZC, DOOR_TOP, -1);
    this.doorT1 = this.hull.theta(DOOR_ZC, FLOOR_Y, -1);
    this.ths = thetaList(64, [this.doorT0, this.doorT1]);

    // ---------------------------------------------------------------- materials
    const env = this.envTexture();
    const windows: Window[] = [];
    for (const z of [3.32, 2.32, 1.32, 0.32, -0.72, -1.72]) windows.push({ side: 1, zc: z, yc: WIN.yc });
    for (const z of [3.32, 2.32, 1.32, -2.22]) windows.push({ side: -1, zc: z, yc: WIN.yc });
    const panes = this.cockpitPanes();

    const hullTex = this.tex(this.paintHull(windows, panes));
    hullTex.anisotropy = 8;
    const paint = this.mat(new THREE.MeshPhysicalMaterial({ map: hullTex, roughness: 0.36, metalness: 0.02, clearcoat: 0.55, clearcoatRoughness: 0.22, envMap: env, envMapIntensity: 0.55 }));
    const wingTex = this.tex(this.paintWing());
    wingTex.anisotropy = 8;
    const wingPaint = this.mat(new THREE.MeshPhysicalMaterial({ map: wingTex, roughness: 0.4, metalness: 0.02, clearcoat: 0.45, clearcoatRoughness: 0.25, envMap: env, envMapIntensity: 0.5 }));
    const finPaint = this.mat(new THREE.MeshPhysicalMaterial({ map: this.tex(this.paintFin()), roughness: 0.42, metalness: 0.02, clearcoat: 0.5, clearcoatRoughness: 0.25, envMap: env, envMapIntensity: 0.5 }));
    const nacPaint = this.mat(new THREE.MeshPhysicalMaterial({ map: this.tex(this.paintNacelle()), roughness: 0.4, metalness: 0.03, clearcoat: 0.45, clearcoatRoughness: 0.25, envMap: env, envMapIntensity: 0.5 }));
    const glass = this.mat(new THREE.MeshPhysicalMaterial({ color: '#16222d', roughness: 0.05, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.03, envMap: env, envMapIntensity: 1.25 }));
    const metal = this.mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.55, envMap: env, envMapIntensity: 0.6 }));
    const rubber = this.mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }));
    const lenses = this.mat(new THREE.MeshBasicMaterial({ vertexColors: true }));
    const interior = this.mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04, side: THREE.DoubleSide }));
    const glowMat = this.mat(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    const propMat = this.mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.35, envMap: env, envMapIntensity: 0.5 }));

    // ---------------------------------------------------------------- fuselage, sponsons, spinners
    const hull = this.hull;
    const doorSkip = (z0: number, z1: number, t0: number, t1: number) => z0 >= DOOR_Z0 - 1e-6 && z1 <= DOOR_Z1 + 1e-6 && t0 >= this.doorT0 - 1e-6 && t1 <= this.doorT1 + 1e-6;
    const fus = new Merge();
    fus.add(loft(hull, this.zs, this.ths, { skip: doorSkip }));
    const sponsons: Body[] = [];
    for (const s of [1, -1]) {
      const sp = new Body({
        x: s * 1.0,
        top: [[-2.3, -1.02], [-2.0, -0.87], [-1.6, -0.82], [0.9, -0.82], [1.35, -1.02]],
        bot: [[-2.3, -1.02], [-1.9, -1.17], [-1.2, -1.27], [0.4, -1.27], [1.0, -1.17], [1.35, -1.02]],
        mid: [[-2.3, -1.02], [1.35, -1.02]],
        hw: [[-2.3, 0], [-2.15, 0.2], [-1.6, 0.4], [-0.9, 0.46], [0.4, 0.46], [0.95, 0.38], [1.25, 0.18], [1.35, 0]],
        nTop: [[0, 2.3]], nBot: [[0, 2.4]],
      });
      sponsons.push(sp);
      // Sample the belly grey of the hull texture.
      fus.add(loft(sp, stations([[-2.3, 1.35, 0.15]], [-2.25, 1.3]), thetaList(26, []), { uv: (z) => [hull.uv(z, 0)[0], 0.006] }));
    }
    const fusMesh = this.add(new THREE.Mesh(this.geo(fus.build()), paint));
    fusMesh.name = 'Fuselage';

    // ---------------------------------------------------------------- windows and windscreen (flush glass)
    const glassM = new Merge();
    for (const w of windows) glassM.add(this.ring(hull, roundRect(hull, w.zc, w.yc, WIN.hz, WIN.hy, WIN.r, w.side), 0.004));
    for (const p of panes) { const g = gridPts(quadPts(p, 6, 6)); glassM.add(paramPatch(hull, g.pts, g.tris, 0.005, { uv: false })); }
    this.add(new THREE.Mesh(this.geo(glassM.build()), glass)).name = 'Glass';

    // ---------------------------------------------------------------- wing, tailplane, fin
    const tanD = Math.tan(THREE.MathUtils.degToRad(2.5));
    const wingChord = (f: number) => (f * 9.8 <= 3.4 ? 2.35 : lerp(2.35, 1.3, (f * 9.8 - 3.4) / 6.4));
    const wingDef: LiftDef = {
      half: 9.8, mirror: true, camber: 0.02, tip: 0.955,
      stations: [0, 0.04, 0.09, 0.14, 0.2, 0.27, 0.347, 0.42, 0.5, 0.6, 0.7, 0.8, 0.88, 0.935, 0.955, 0.968, 0.98, 0.99, 0.996, 1],
      chord: wingChord, le: (f) => -0.45 + wingChord(f), y: (f) => 1.3 + f * 9.8 * tanD, t: (f) => lerp(0.16, 0.12, f),
    };
    const tailChord = (f: number) => lerp(1.6, 1.0, f);
    const surfaces = new Merge();
    surfaces.add(liftingSurface(wingDef));
    surfaces.add(liftingSurface({
      half: 3.3, mirror: true, camber: 0, tip: 0.93,
      stations: [0, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.93, 0.955, 0.975, 0.99, 1],
      chord: tailChord, le: (f) => -5.95 - f * 0.45, y: () => 0.8, t: (f) => lerp(0.11, 0.09, f),
    }));
    this.add(new THREE.Mesh(this.geo(surfaces.build()), wingPaint)).name = 'Wing';
    const finM = new Merge();
    const finRoot = 0.8, finH = 2.65;
    const finChord = (f: number) => lerp(2.55, 1.25, f);
    const finLe = (f: number) => -5.15 - f * 1.65;
    const rotUp = new THREE.Matrix4().makeRotationZ(HALF_PI).premultiply(new THREE.Matrix4().makeTranslation(0, finRoot, 0));
    finM.add(liftingSurface({
      half: finH, mirror: false, camber: 0, tip: 0.93,
      stations: [0, 0.06, 0.15, 0.3, 0.45, 0.6, 0.75, 0.86, 0.93, 0.955, 0.975, 0.99, 1],
      chord: finChord, le: finLe, y: () => 0, t: (f) => lerp(0.13, 0.1, f),
    }), undefined, rotUp);
    // Dorsal fillet blending the fin into the spine.
    finM.add(liftingSurface({
      half: 0.55, mirror: false, camber: 0, tip: 2, stations: [0, 0.3, 0.6, 0.85, 1],
      chord: (f) => lerp(2.9, 0.4, f), le: (f) => -3.0 - f * 2.75, y: () => 0, t: () => 0.06, u: (f) => f * 0.25,
    }), undefined, new THREE.Matrix4().makeRotationZ(HALF_PI).premultiply(new THREE.Matrix4().makeTranslation(0, 1.02, 0)));
    this.add(new THREE.Mesh(this.geo(finM.build()), finPaint)).name = 'Fin';

    // ---------------------------------------------------------------- nacelles, spinners, intakes, exhausts
    const nacM = new Merge();
    const darkM = new Merge();
    const nacStations = stations([[-1.9, -1.5, 0.05], [-1.5, 3.6, 0.2], [3.6, 4.05, 0.07]], [4.05]);
    for (const s of [1, -1]) {
      const nb = new Body({
        x: s * PROP_X,
        top: [[-1.9, 1.3], [-1.6, 1.38], [-1.0, 1.44], [0.5, 1.49], [2.2, 1.5], [3.3, 1.46], [3.8, 1.4], [4.05, 1.37]],
        bot: [[-1.9, 1.3], [-1.6, 1.16], [-1.0, 0.95], [0.0, 0.76], [1.5, 0.68], [3.0, 0.71], [3.8, 0.77], [4.05, 0.79]],
        mid: [[-1.9, 1.3], [-1.0, 1.2], [0.5, 1.1], [4.05, 1.08]],
        hw: [[-1.9, 0], [-1.82, 0.07], [-1.5, 0.18], [-0.8, 0.3], [0.5, 0.4], [2.2, 0.43], [3.3, 0.41], [3.8, 0.35], [4.05, 0.3]],
        nTop: [[0, 2.2]], nBot: [[0, 2.3]],
      });
      nacM.add(loft(nb, nacStations, thetaList(30, []), { uv: (z, th) => [(z + 1.9) / 5.95, ((s > 0 ? th : Math.PI - th) + HALF_PI) / TAU] }));
      // Spinner (static: it is round, so it reads as turning with the blades).
      const prof: THREE.Vector2[] = [];
      for (let i = 0; i <= 14; i++) { const t = i / 14; prof.push(new THREE.Vector2(Math.max(0.001, 0.25 * Math.pow(1 - Math.pow(t, 2.2), 0.62)), t * 0.62)); }
      const spin = new THREE.LatheGeometry(prof, 28).rotateX(HALF_PI).translate(s * PROP_X, PROP_Y, 4.0);
      const sp = spin.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < sp.count; i++) sp.setXY(i, 0.995, 0.5);
      nacM.add(spin);
      // Intake lip, recessed intake face, exhaust stubs.
      // The lip's outer equator matches the cowl's front ring, so it continues the skin.
      darkM.add(new THREE.TorusGeometry(0.265, 0.038, 10, 36).translate(s * PROP_X, PROP_Y, 4.05), '#c3c9cf');
      darkM.add(new THREE.CircleGeometry(0.27, 32).translate(s * PROP_X, PROP_Y, 3.97), '#0d0f11');
      for (const side of [1, -1]) {
        const base = V(s * PROP_X + side * 0.3, 1.13, 3.1);
        const dir = V(side * 0.55, -0.12, -0.83).normalize();
        darkM.add(rod(base, base.clone().addScaledVector(dir, 0.45), 0.07, 12, 0.08), '#4a403a');
        darkM.add(new THREE.CircleGeometry(0.066, 12).lookAt(dir).translate(base.x + dir.x * 0.451, base.y + dir.y * 0.451, base.z + dir.z * 0.451), '#0b0b0c');
      }
    }
    this.add(new THREE.Mesh(this.geo(nacM.build()), nacPaint)).name = 'Nacelles';

    // ---------------------------------------------------------------- props
    const bladeGeo = this.geo(this.propBlades());
    const blurTex = this.tex(this.paintBlur());
    this.blurMat = this.mat(new THREE.MeshBasicMaterial({ map: blurTex, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }));
    const blurGeo = this.geo(new THREE.CircleGeometry(PROP_R + 0.02, 48));
    for (const s of [1, -1]) {
      const prop = new THREE.Group();
      prop.name = s > 0 ? 'PropL' : 'PropR';
      prop.position.set(s * PROP_X, PROP_Y, PROP_Z);
      this.group.add(prop);
      const bl = new THREE.Mesh(bladeGeo, propMat);
      if (s < 0) bl.scale.x = -1; // opposite hand
      prop.add(bl);
      this.blades.push(bl);
      const blur = new THREE.Mesh(blurGeo, this.blurMat);
      blur.renderOrder = 2;
      prop.add(blur);
      this.blurs.push(blur);
      this.props.push(prop);
    }

    // ---------------------------------------------------------------- antennas, pitots, rails, wire
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0); finShape.lineTo(0.22, 0); finShape.lineTo(0.06, 0.2); finShape.lineTo(-0.02, 0.2); finShape.closePath();
    const blade = () => new THREE.ExtrudeGeometry(finShape, { depth: 0.018, bevelEnabled: false }).translate(0, 0, -0.009).rotateY(-HALF_PI);
    hull.point(-1.4, HALF_PI, p);
    darkM.add(blade().translate(0, p.y - 0.03, -1.4 - 0.11), '#2f3439');
    hull.point(2.6, -HALF_PI, p);
    darkM.add(blade().rotateZ(Math.PI).translate(0, p.y + 0.03, 2.6 - 0.11), '#2f3439');
    hull.point(-1.9, -HALF_PI, p);
    darkM.add(blade().scale(0.8, 0.8, 0.8).rotateZ(Math.PI).translate(0, p.y + 0.03, -1.9 - 0.09), '#2f3439');
    // HF wire from the fin to the roof.
    darkM.add(rod(V(0, 1.2, -1.95), V(0, 2.6, -6.3), 0.007, 5), '#2b2f33');
    // Pitot tubes on both sides of the nose.
    for (const s of [1, -1]) {
      const th = hull.theta(6.45, -0.05, s);
      hull.point(6.45, th, p, 0, -0.02);
      hull.normal(6.45, th, n);
      const tip = p.clone().addScaledVector(n, 0.15);
      darkM.add(rod(p, tip, 0.016, 8, 0.011), '#aeb5bc');
      darkM.add(rod(tip, tip.clone().add(V(0, 0, 0.2)), 0.011, 8, 0.008), '#aeb5bc');
    }
    // Door rails (the door rollers ride in them once it slides aft).
    for (const y of [0.86, -0.86]) darkM.add(this.band(hull, stations([[-1.95, 1.05, 0.15]], []), hull.theta(DOOR_ZC, y, -1), 0.018, 0.014), '#8a9299');
    this.add(new THREE.Mesh(this.geo(darkM.build()), metal)).name = 'Details';

    // ---------------------------------------------------------------- door
    this.door.name = 'Door';
    this.group.add(this.door);
    const dz = stationsIn(this.zs, DOOR_Z0, DOOR_Z1);
    const dt = this.ths.filter((t) => t >= this.doorT0 - 1e-6 && t <= this.doorT1 + 1e-6);
    // Shrink by 4 mm so the closed panel sits inside the frame with a hairline seam.
    const ez = 0.004, et = 0.0036;
    const pz = dz.map((z, i) => (i === 0 ? z + ez : i === dz.length - 1 ? z - ez : z));
    const pt = dt.map((t, i) => (i === 0 ? t + et : i === dt.length - 1 ? t - et : t));
    const rowsOut = pz.map((z) => pt.map((t) => [z, t] as ZT));
    const gOut = gridPts(rowsOut);
    this.door.add(new THREE.Mesh(this.geo(paramPatch(hull, gOut.pts, gOut.tris, 0.003)), paint));
    const doorIn = new Merge();
    doorIn.add(paramPatch(hull, gOut.pts, gOut.tris, -0.05, { inward: true, uv: false }), '#a9aca4');
    doorIn.add(this.rim(hull, pz, pt, 0.003, -0.05), '#7d838a');
    // Inner handle bar and four rollers that reach the rails when the door is open.
    hull.point(DOOR_Z1 - 0.25, hull.theta(DOOR_ZC, 0.0, -1), p, 0, -0.05);
    doorIn.add(rod(p.clone().add(V(0.05, 0.18, 0)), p.clone().add(V(0.05, -0.18, 0)), 0.014, 6), '#30353a');
    doorIn.add(box(0.05, 0.02, 0.02, p.x + 0.025, p.y + 0.18, p.z), '#30353a');
    doorIn.add(box(0.05, 0.02, 0.02, p.x + 0.025, p.y - 0.18, p.z), '#30353a');
    // Closed, they sit inside the hull; open (popped out DOOR_POP), their inner ends rest on the rails.
    for (const y of [0.86, -0.86]) {
      for (const z of [DOOR_Z0 + 0.15, DOOR_Z1 - 0.15]) {
        hull.point(z, hull.theta(DOOR_ZC, y, -1), p);
        doorIn.add(box(0.05, 0.085, 0.07, p.x + 0.053, y > 0 ? 0.835 : -0.835, z), '#596169');
      }
    }
    this.door.add(new THREE.Mesh(this.geo(doorIn.build()), interior));
    hull.point(DOOR_ZC, this.doorT1, p);
    this.doorSill.position.copy(p);
    this.doorSill.name = 'DoorSill';
    this.group.add(this.doorSill);

    // ---------------------------------------------------------------- gear
    this.buildGear(sponsons, metal, rubber);

    // ---------------------------------------------------------------- exterior lights
    this.buildLights(lenses, wingDef);

    // ---------------------------------------------------------------- cabin
    this.buildCabin(windows, interior, glowMat);

    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const inside = m.material === interior || m.material === glowMat || m.material === this.blurMat || m.material === lenses;
      m.castShadow = !inside;
      m.receiveShadow = m.material === interior;
    });
    this.setDoor(0);
    this.setCabinLight(false);
  }

  // ================================================================ public API
  /** Propeller speed (1 = cruise). */
  setRpm(r: number): void {
    this.rpm = r;
  }

  update(dt: number): void {
    this.time += dt;
    this.spin += dt * 38 * this.rpm;
    for (let i = 0; i < this.props.length; i++) this.props[i].rotation.z = (i ? -1 : 1) * this.spin;
    const blur = smooth((this.rpm - 0.35) / 0.5);
    this.blurMat.opacity = 0.5 * blur;
    for (const b of this.blurs) b.visible = blur > 0.01;
    for (const b of this.blades) b.visible = this.rpm < 0.8;
    // Beacons (red, top and belly alternate once a second) and wing-tip strobes (white double flash).
    const t = this.time;
    const beacon = (ph: number) => { const u = (t + ph) % 1; return u < 0.12 ? 1 - u / 0.12 * 0.3 : 0; };
    const strobe = () => { const u = t % 1.3; return u < 0.05 || (u > 0.16 && u < 0.21) ? 1 : 0; };
    const lv = [beacon(0), beacon(0.5), strobe(), strobe()];
    const col = this.beaconCol.array as Float32Array;
    this.beaconRanges.forEach(([a, b], i) => {
      const k = i < 2 ? 0.25 + 0.75 * lv[i] : 0.35 + 0.65 * lv[i];
      for (let v = a; v < b; v++) for (let c = 0; c < 3; c++) col[v * 3 + c] = this.beaconBase[v * 3 + c] * k;
    });
    this.beaconCol.needsUpdate = true;
    const gp = this.glowPts.array as Float32Array;
    // 0 nav L, 1 nav R, 2 tail, 3 beacon top, 4 beacon belly, 5 strobe L, 6 strobe R
    gp.set([0.9 * lv[0], 0.05 * lv[0], 0.03 * lv[0]], 9);
    gp.set([0.9 * lv[1], 0.05 * lv[1], 0.03 * lv[1]], 12);
    gp.set([lv[2], lv[2], lv[2]], 15);
    gp.set([lv[3], lv[3], lv[3]], 18);
    this.glowPts.needsUpdate = true;
  }

  setDoor(f: number): void {
    const u = clamp(f, 0, 1);
    this.doorF = u;
    // Pops out onto its rails, then slides aft along the fuselage.
    this.door.position.x = -DOOR_POP * smooth(u * 4);
    this.door.position.z = -DOOR_SLIDE * smooth((u - 0.25) / 0.75);
    this.refreshCabinGlow();
  }

  /** The door sill (exit point on the hull at floor level), in world space. */
  doorWorld(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.doorSill.getWorldPosition(out);
  }

  /** Unit vector pointing out through the door opening, in world space. */
  doorOutward(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    this.group.getWorldQuaternion(this.tmpQ);
    return out.set(-1, 0, 0).applyQuaternion(this.tmpQ).normalize();
  }

  /**
   * Feet position on the cabin floor for diver slot i, in world space. Slot 0 is crouched at the door sill, ready
   * to exit; slots 1-4 queue forward along the cabin about 0.8 m apart. All are on the floor at sill height.
   */
  cabinSpot(i: number, out: THREE.Vector3): THREE.Vector3 {
    const k = clamp(Math.round(i), 0, SLOTS.length - 1);
    this.group.updateMatrixWorld(true);
    return this.group.localToWorld(out.set(SLOTS[k][0], FLOOR_Y, SLOTS[k][1]));
  }

  /** A head-height camera at the aft bulkhead looking forward at the queue and the open door, in world space. */
  cabinCamera(pos: THREE.Vector3, look: THREE.Vector3): void {
    this.group.updateMatrixWorld(true);
    this.group.localToWorld(pos.copy(CAM_POS));
    this.group.localToWorld(look.copy(CAM_LOOK));
  }

  /** Warm interior light so people inside are lit; the lamps and the jump light glow with it. */
  setCabinLight(on: boolean): void {
    this.cabinOn = on;
    // The light always stays in the scene (intensity 0 when off) so toggling never recompiles shaders.
    this.cabinLight.intensity = on ? 7 : 0;
    this.refreshCabinGlow();
  }

  setGearUp(): void {
    this.gearDown.visible = false;
    this.gearClosed.visible = true;
  }

  setGearDown(): void {
    this.gearDown.visible = true;
    this.gearClosed.visible = false;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const t of this.texs) t.dispose();
  }

  // ================================================================ construction helpers
  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geos.push(g);
    return g;
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.mats.push(m);
    return m;
  }

  private tex<T extends THREE.Texture>(t: T): T {
    this.texs.push(t);
    return t;
  }

  private add(m: THREE.Mesh): THREE.Mesh {
    this.group.add(m);
    return m;
  }

  private ring(body: Body, outline: ZT[], off: number, o: { inset?: number; inward?: boolean; uv?: boolean } = {}, rings = 4): THREE.BufferGeometry {
    const r = ringPts(outline, rings);
    return paramPatch(body, r.pts, r.tris, off, o);
  }

  /** A raised strip (top + sides) on a body along z at a fixed theta. */
  private band(body: Body, zs: number[], th: number, halfT: number, h: number): THREE.BufferGeometry {
    const m = new Merge();
    const ths = [th - halfT, th + halfT];
    const top = gridPts(zs.map((z) => ths.map((t) => [z, t] as ZT)));
    m.add(paramPatch(body, top.pts, top.tris, h, { uv: false }));
    m.add(this.rim(body, zs, ths, h, -0.004));
    return m.build();
  }

  /** Side walls around a (z, theta) rectangle, between two normal offsets. */
  private rim(body: Body, zs: number[], ths: number[], offA: number, offB: number): THREE.BufferGeometry {
    const loop: ZT[] = [];
    for (const z of zs) loop.push([z, ths[0]]);
    for (const t of ths.slice(1)) loop.push([zs[zs.length - 1], t]);
    for (const z of zs.slice(0, -1).reverse()) loop.push([z, ths[ths.length - 1]]);
    for (const t of ths.slice(1, -1).reverse()) loop.push([zs[0], t]);
    const pos: number[] = [], idx: number[] = [];
    const p = new THREE.Vector3();
    loop.forEach(([z, t]) => {
      body.point(z, t, p, 0, offA); pos.push(p.x, p.y, p.z);
      body.point(z, t, p, 0, offB); pos.push(p.x, p.y, p.z);
    });
    for (let k = 0; k < loop.length; k++) {
      const a = k * 2, b = ((k + 1) % loop.length) * 2;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  /** Windscreen and cockpit side windows as (z, theta) quads. */
  private cockpitPanes(): ZT[][] {
    const H = HALF_PI;
    return [
      [[5.3, H - 0.56], [5.84, H - 0.56], [5.84, H - 0.035], [5.3, H - 0.035]],
      [[5.3, H + 0.035], [5.84, H + 0.035], [5.84, H + 0.56], [5.3, H + 0.56]],
      [[4.6, 0.4], [5.38, 0.4], [5.22, 0.93], [4.6, 0.93]],
      [[4.6, Math.PI - 0.4], [5.38, Math.PI - 0.4], [5.22, Math.PI - 0.93], [4.6, Math.PI - 0.93]],
    ];
  }

  private propBlades(): THREE.BufferGeometry {
    const chord = curve([[0.18, 0.11], [0.3, 0.2], [0.55, 0.25], [0.9, 0.21], [1.2, 0.15], [1.3, 0.11], [1.335, 0.06], [PROP_R, 0.0]]);
    const thick = curve([[0.18, 0.5], [0.3, 0.2], [0.6, 0.1], [PROP_R, 0.06]]);
    const pitch = curve([[0.18, 1.0], [0.5, 0.62], [1.0, 0.35], [PROP_R, 0.25]]);
    const rs = [0.18, 0.24, 0.3, 0.4, 0.55, 0.7, 0.85, 1.0, 1.12, 1.22, 1.27, 1.3, 1.32, 1.335, 1.345, PROP_R];
    const LP = 14;
    const m = new Merge();
    for (let b = 0; b < 4; b++) {
      const pos: number[] = [], col: number[] = [];
      const black = new THREE.Color('#1c1e21'), yellow = new THREE.Color('#f2c230');
      for (const r of rs) {
        const c = chord(r), t = thick(r) * c, be = pitch(r);
        const cd = V(Math.cos(be), 0, Math.sin(be)), nd = V(-Math.sin(be), 0, Math.cos(be));
        const tip = r > 1.24 ? yellow : black;
        for (let k = 0; k < LP; k++) {
          const a = (k / LP) * TAU;
          const xc = 0.5 * c * Math.cos(a) + 0.08 * c, yt = 0.5 * t * Math.sin(a) * (1 + 0.25 * Math.cos(a));
          pos.push(cd.x * xc + nd.x * yt, r, cd.z * xc + nd.z * yt);
          col.push(tip.r, tip.g, tip.b);
        }
      }
      const idx: number[] = [];
      for (let i = 0; i < rs.length - 1; i++) {
        for (let k = 0; k < LP; k++) {
          const a = i * LP + k, bb = i * LP + ((k + 1) % LP), c = a + LP, d = bb + LP;
          idx.push(a, c, bb, bb, c, d);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      g.rotateZ((b * Math.PI) / 2);
      m.add(g);
    }
    return m.build();
  }

  private buildGear(sponsons: Body[], metal: THREE.Material, rubber: THREE.Material): void {
    const hull = this.hull;
    const gm = new Merge(), gr = new Merge(), closed = new Merge();
    const p = new THREE.Vector3();
    const GROUND = -2.08;
    const tyre = (R: number, w: number) => new THREE.TorusGeometry(R * 0.78, R * 0.22, 12, 32).scale(1, 1, w / (R * 0.44)).rotateY(HALF_PI);
    const wellT = 0.5; // half-angle of the well across the belly
    sponsons.forEach((sp, i) => {
      const s = i === 0 ? 1 : -1;
      const zc = -0.4, lx = s * 1.08, wx = s * 1.36, ay = GROUND + 0.34;
      // Open well under the leg, and the closed doors shown when the gear is up.
      const wz = stations([[-1.0, 0.2, 0.2]], []);
      const wt = [-HALF_PI - wellT, -HALF_PI - wellT / 2, -HALF_PI, -HALF_PI + wellT / 2, -HALF_PI + wellT];
      const wg = gridPts(wz.map((z) => wt.map((t) => [z, t] as ZT)));
      gr.add(paramPatch(sp, wg.pts, wg.tris, 0.003, { uv: false }), '#121417');
      closed.add(paramPatch(sp, wg.pts, wg.tris, 0.004, { uv: false }), '#bcc3ca');
      // Doors hinged on the well edges, hanging open and splayed a little.
      for (const t of [-HALF_PI - wellT, -HALF_PI + wellT]) {
        sp.point(zc, t, p);
        const e = Math.sign(p.x - sp.x0);
        gm.add(box(0.016, 0.27, 1.06, 0, -0.135, 0).rotateZ(e * 0.24).translate(p.x, p.y + 0.012, -0.4), '#e2e6e9');
      }
      // Leg: oleo cylinder from inside the sponson, chrome piston, torque links, axle stub, wheel.
      gm.add(rod(V(lx, -1.0, zc), V(lx, -1.52, zc), 0.075, 12), '#8d969f');
      gm.add(rod(V(lx, -1.52, zc), V(lx, ay, zc), 0.052, 12), '#d4dade');
      gm.add(rod(V(lx, -1.48, zc + 0.08), V(lx, -1.62, zc + 0.2), 0.016, 6), '#6f7880');
      gm.add(rod(V(lx, -1.62, zc + 0.2), V(lx, ay + 0.04, zc + 0.07), 0.016, 6), '#6f7880');
      gm.add(rod(V(lx - s * 0.04, ay, zc), V(wx + s * 0.13, ay, zc), 0.04, 10), '#8d969f');
      gr.add(tyre(0.34, 0.22).translate(wx, ay, zc), '#1a1b1d');
      gm.add(new THREE.CylinderGeometry(0.19, 0.19, 0.2, 20).rotateZ(HALF_PI).translate(wx, ay, zc), '#aab2b9');
      gm.add(new THREE.CylinderGeometry(0.07, 0.09, 0.05, 14).rotateZ(-s * HALF_PI).translate(wx + s * 0.12, ay, zc), '#c7cdd2');
    });
    // Nose gear: leg from inside the nose, fork, axle, wheel; doors either side of the well.
    const nz = 5.65, nay = GROUND + 0.24;
    const nwz = stations([[5.25, 6.05, 0.2]], []);
    const nwt = [-HALF_PI - 0.2, -HALF_PI - 0.1, -HALF_PI, -HALF_PI + 0.1, -HALF_PI + 0.2];
    const nw = gridPts(nwz.map((z) => nwt.map((t) => [z, t] as ZT)));
    gr.add(paramPatch(hull, nw.pts, nw.tris, 0.003, { uv: false }), '#121417');
    closed.add(paramPatch(hull, nw.pts, nw.tris, 0.004, { uv: false }), '#bcc3ca');
    for (const t of [-HALF_PI - 0.2, -HALF_PI + 0.2]) {
      hull.point(nz, t, p);
      gm.add(box(0.014, 0.24, 0.74, 0, -0.12, 0).rotateZ(Math.sign(p.x) * 0.2).translate(p.x, p.y + 0.012, nz), '#e2e6e9');
    }
    gm.add(rod(V(0, -0.95, nz), V(0, -1.4, nz), 0.06, 12), '#8d969f');
    gm.add(rod(V(0, -1.4, nz), V(0, -1.5, nz), 0.045, 12), '#d4dade');
    gm.add(box(0.3, 0.05, 0.1, 0, -1.5, nz), '#8d969f');
    for (const s of [1, -1]) gm.add(box(0.03, -1.5 - nay + 0.04, 0.08, s * 0.115, (nay - 1.5) / 2, nz), '#8d969f');
    gm.add(rod(V(-0.14, nay, nz), V(0.14, nay, nz), 0.025, 8), '#8d969f');
    gr.add(tyre(0.24, 0.15).translate(0, nay, nz), '#1a1b1d');
    gm.add(new THREE.CylinderGeometry(0.13, 0.13, 0.14, 18).rotateZ(HALF_PI).translate(0, nay, nz), '#aab2b9');

    this.gearDown.name = 'GearDown';
    this.gearDown.add(new THREE.Mesh(this.geo(gm.build()), metal), new THREE.Mesh(this.geo(gr.build()), rubber));
    this.group.add(this.gearDown);
    this.gearClosed = new THREE.Mesh(this.geo(closed.build()), this.mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.03 })));
    this.gearClosed.name = 'GearDoorsClosed';
    this.gearClosed.visible = false;
    this.group.add(this.gearClosed);
  }

  private buildLights(lenses: THREE.Material, wing: LiftDef): void {
    const m = new Merge();
    const tipZ = wing.le(1) - 0.3 * wing.chord(1);
    const tipY = wing.y(1);
    const navL = V(9.75, tipY, tipZ + 0.04), navR = V(-9.75, tipY, tipZ + 0.04);
    const tail = V(0, 0.8, -7.77);
    const p = new THREE.Vector3();
    this.hull.point(-2.3, HALF_PI, p);
    const top = p.clone();
    this.hull.point(0.6, -HALF_PI, p);
    const belly = p.clone();
    // Lenses are embedded in the tips, bulging only slightly.
    const lens = (c: THREE.Vector3, sx: number, sy: number, sz: number, color: string) => m.add(new THREE.SphereGeometry(1, 14, 8).scale(sx, sy, sz).translate(c.x, c.y, c.z), color);
    lens(navL, 0.05, 0.03, 0.1, '#ff2a2a');
    lens(navR, 0.05, 0.03, 0.1, '#2aff6a');
    lens(tail, 0.035, 0.035, 0.05, '#ffffff');
    const ranges: [number, number][] = [];
    let a = m.count; m.add(new THREE.SphereGeometry(0.075, 14, 8).scale(1, 0.6, 1).translate(top.x, top.y, top.z), '#ff2a1a'); ranges.push([a, m.count]);
    a = m.count; m.add(new THREE.SphereGeometry(0.075, 14, 8).scale(1, 0.6, 1).translate(belly.x, belly.y, belly.z), '#ff2a1a'); ranges.push([a, m.count]);
    const sL = navL.clone().add(V(-0.03, 0, -0.2)), sR = navR.clone().add(V(0.03, 0, -0.2));
    a = m.count; m.add(new THREE.SphereGeometry(1, 10, 6).scale(0.04, 0.025, 0.06).translate(sL.x, sL.y, sL.z), '#ffffff'); ranges.push([a, m.count]);
    a = m.count; m.add(new THREE.SphereGeometry(1, 10, 6).scale(0.04, 0.025, 0.06).translate(sR.x, sR.y, sR.z), '#ffffff'); ranges.push([a, m.count]);
    const g = this.geo(m.build());
    this.beaconCol = g.attributes.color as THREE.BufferAttribute;
    this.beaconBase = (this.beaconCol.array as Float32Array).slice();
    this.beaconRanges = ranges;
    this.add(new THREE.Mesh(g, lenses)).name = 'LightLenses';

    // Soft glows (additive points) so the lights read at distance.
    const pts = [navL, navR, tail, top.clone().add(V(0, 0.05, 0)), belly.clone().add(V(0, -0.05, 0)), sL, sR];
    const pos = new Float32Array(pts.length * 3), col = new Float32Array(pts.length * 3);
    pts.forEach((v, i) => pos.set([v.x, v.y, v.z], i * 3));
    col.set([0.9, 0.08, 0.06, 0.08, 0.9, 0.3, 0.75, 0.75, 0.7], 0);
    const pg = this.geo(new THREE.BufferGeometry());
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.glowPts = pg.attributes.color as THREE.BufferAttribute;
    const glowTex = this.tex(this.paintGlow());
    const pm = this.mat(new THREE.PointsMaterial({ size: 0.9, map: glowTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    const points = new THREE.Points(pg, pm);
    points.name = 'LightGlows';
    points.renderOrder = 3;
    this.group.add(points);
  }

  private buildCabin(windows: Window[], interior: THREE.Material, glowMat: THREE.Material): void {
    const L = this.lining, hull = this.hull;
    const im = new Merge(), gm = new Merge();
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    const zs = stationsIn(this.zs, CABIN_Z0, CABIN_Z1);
    const doorSkip = (z0: number, z1: number, t0: number, t1: number) => z0 >= DOOR_Z0 - 1e-6 && z1 <= DOOR_Z1 + 1e-6 && t0 >= this.doorT0 - 1e-6 && t1 <= this.doorT1 + 1e-6;

    // Lining with a little darkening toward the floor (cheap ambient occlusion).
    const lin = loft(L, zs, this.ths, { inward: true, skip: doorSkip });
    const lp = lin.attributes.position as THREE.BufferAttribute;
    const lc = new Float32Array(lp.count * 3);
    const base = new THREE.Color('#b4b6ae');
    for (let i = 0; i < lp.count; i++) {
      const k = 0.7 + 0.3 * smooth((lp.getY(i) - FLOOR_Y) / 1.4);
      lc.set([base.r * k, base.g * k, base.b * k], i * 3);
    }
    lin.setAttribute('color', new THREE.BufferAttribute(lc, 3));
    im.add(lin);

    // Door jamb: hull opening edge to lining opening edge.
    const dz = stationsIn(this.zs, DOOR_Z0, DOOR_Z1);
    const dt = this.ths.filter((t) => t >= this.doorT0 - 1e-6 && t <= this.doorT1 + 1e-6);
    const loop: ZT[] = [];
    for (const z of dz) loop.push([z, dt[0]]);
    for (const t of dt.slice(1)) loop.push([dz[dz.length - 1], t]);
    for (const z of dz.slice(0, -1).reverse()) loop.push([z, dt[dt.length - 1]]);
    for (const t of dt.slice(1, -1).reverse()) loop.push([dz[0], t]);
    {
      const pos: number[] = [], idx: number[] = [];
      loop.forEach(([z, t]) => { hull.point(z, t, p); L.point(z, t, q); pos.push(p.x, p.y, p.z, q.x, q.y, q.z); });
      for (let k = 0; k < loop.length; k++) { const a = k * 2, b = ((k + 1) % loop.length) * 2; idx.push(a, b, a + 1, b, b + 1, a + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      im.add(g, '#7d838a');
    }

    // Floor (embedded into the walls), non-slip plates and tie-down rails.
    const xf = L.halfWidth(0, FLOOR_Y) + 0.03;
    im.add(box(xf * 2, 0.05, CABIN_Z1 - CABIN_Z0, 0, FLOOR_Y - 0.025, (CABIN_Z0 + CABIN_Z1) / 2), '#5a5f65');
    for (const x of [-0.62, -0.31, 0.31, 0.62]) im.add(box(0.05, 0.012, CABIN_Z1 - CABIN_Z0 - 0.1, x, FLOOR_Y + 0.006, (CABIN_Z0 + CABIN_Z1) / 2), '#393d42');
    for (let z = CABIN_Z0 + 0.6; z < CABIN_Z1 - 0.3; z += 0.6) im.add(box(xf * 2 - 0.06, 0.004, 0.012, 0, FLOOR_Y + 0.002, z), '#4b5056');
    // Sill plate across the door threshold.
    im.add(box(0.16, 0.02, DOOR_Z1 - DOOR_Z0, -xf + 0.05, FLOOR_Y + 0.01, DOOR_ZC), '#8a9299');

    // Frames (ribs) above the floor.
    const tA = L.theta(0, FLOOR_Y, 1), tB = Math.PI - tA;
    const ribT = [tA, ...this.ths.filter((t) => t > tA && t < tB), tB];
    for (const zr of FRAMES) {
      const zz = [zr - 0.035, zr + 0.035];
      const face = gridPts(zz.map((z) => ribT.map((t) => [z, t] as ZT)));
      im.add(paramPatch(L, face.pts, face.tris, -0.045, { inward: true, uv: false }), '#8c9096');
      for (const z of zz) {
        const pos: number[] = [], idx: number[] = [];
        ribT.forEach((t) => { L.point(z, t, p, 0, 0.01); L.point(z, t, q, 0, -0.045); pos.push(p.x, p.y, p.z, q.x, q.y, q.z); });
        for (let k = 0; k < ribT.length - 1; k++) { const a = k * 2, b = a + 2; idx.push(a, b, a + 1, b, b + 1, a + 1); }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setIndex(idx);
        g.computeVertexNormals();
        im.add(g, '#80858b');
      }
    }
    // Overhead conduits and the static line.
    const cy = 0.97, cx = L.halfWidth(0, cy) - 0.05;
    for (const s of [1, -1]) im.add(rod(V(s * cx, cy, CABIN_Z0), V(s * cx, cy, CABIN_Z1), 0.022, 8), '#979da3');
    im.add(rod(V(-0.3, 0.98, CABIN_Z0), V(-0.3, 0.98, CABIN_Z1), 0.007, 5), '#c2a64a');

    // Webbing benches along both walls (none across the door).
    const seatY = -0.38;
    const wallSeat = L.halfWidth(0, seatY);
    const benches: [number, number, number][] = [[1, -2.25, 4.1], [-1, -2.25, -0.68], [-1, 1.28, 4.1]];
    for (const [s, z0, z1] of benches) {
      const len = z1 - z0, zc = (z0 + z1) / 2;
      const front = s * (wallSeat - 0.4);
      im.add(box(0.42, 0.025, len, s * (wallSeat - 0.19), seatY, zc), '#b4472b');
      im.add(rod(V(front, seatY, z0), V(front, seatY, z1), 0.02, 8), '#8f959b');
      const wb = L.halfWidth(0, 0.0) - 0.035;
      im.add(box(0.02, 0.56, len, s * wb, -0.05, zc), '#a3402a');
      im.add(rod(V(s * wb, 0.24, z0), V(s * wb, 0.24, z1), 0.016, 6), '#8f959b');
      const wTop = L.halfWidth(0, 0.24) + 0.01;
      for (let z = z0 + 0.15; z <= z1 - 0.1; z += 0.9) {
        im.add(rod(V(s * wb, 0.24, z), V(s * wTop, 0.24, z), 0.012, 6), '#8f959b');
        im.add(rod(V(front, seatY, z), V(front, FLOOR_Y, z), 0.016, 6), '#8f959b');
        im.add(rod(V(front, seatY, z), V(s * (wallSeat - 0.02), seatY + 0.02, z), 0.012, 6), '#8f959b');
      }
    }

    // Bulkheads: aft with a cargo net and strapped boxes; forward with the cockpit doorway.
    for (const [z, face] of [[CABIN_Z0, 1], [CABIN_Z1, -1]] as const) {
      const pos: number[] = [0, 0.03, z], idx: number[] = [];
      this.ths.forEach((t) => { L.point(z, t, p, -0.01); pos.push(p.x, p.y, p.z); });
      for (let k = 1; k < this.ths.length; k++) idx.push(0, k, k + 1);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      im.add(g, face > 0 ? '#9ea29a' : '#a3a69e');
    }
    for (let k = 0; k < 6; k++) im.add(box(1.7, 0.025, 0.02, 0, -0.55 + k * 0.28, CABIN_Z0 + 0.04), '#3a3f44');
    for (let k = 0; k < 7; k++) im.add(box(0.025, 1.45, 0.02, -0.75 + k * 0.25, -0.1, CABIN_Z0 + 0.045), '#3a3f44');
    im.add(box(0.55, 0.42, 0.5, 0.32, FLOOR_Y + 0.21, CABIN_Z0 + 0.33), '#6d6b4b');
    im.add(box(0.42, 0.32, 0.42, 0.3, FLOOR_Y + 0.58, CABIN_Z0 + 0.3), '#857756');
    im.add(box(0.6, 0.03, 0.03, 0.32, FLOOR_Y + 0.43, CABIN_Z0 + 0.59), '#c9a12e');
    im.add(box(0.36, 0.22, 0.52, -(wallSeat - 0.21), seatY + 0.125, -1.85), '#c2432b');
    im.add(box(0.66, 1.66, 0.012, 0, FLOOR_Y + 0.83, CABIN_Z1 - 0.012), '#1a1d21');
    im.add(box(0.74, 0.05, 0.03, 0, FLOOR_Y + 1.68, CABIN_Z1 - 0.02), '#6c7177');
    for (const s of [1, -1]) im.add(box(0.05, 1.7, 0.03, s * 0.355, FLOOR_Y + 0.85, CABIN_Z1 - 0.02), '#6c7177');

    // Window insides (glowing sky), framed.
    for (const w of windows) {
      const ol = roundRect(L, w.zc, w.yc, WIN.hz + 0.02, WIN.hy + 0.02, WIN.r + 0.02, w.side);
      im.add(this.ring(L, ol, -0.003, { inward: true, uv: false }, 2), '#7c8288');
      gm.add(this.ring(L, roundRect(L, w.zc, w.yc, WIN.hz - 0.02, WIN.hy - 0.02, WIN.r - 0.015, w.side), -0.006, { inward: true, uv: false }, 2), '#d7e5ee');
    }
    // Ceiling lamps.
    const lampY = L.point(0, L.theta(0, 2, 1), p).y;
    this.lampRange[0] = gm.count;
    for (const z of [-1.72, -0.72, 0.3, 1.32, 2.32, 3.32]) {
      for (const x of [0.32, -0.32]) {
        const y = lampY - 0.03 - (x * x) * 0.12;
        im.add(box(0.13, 0.03, 0.5, x, y + 0.005, z), '#6c7177');
        gm.add(box(0.1, 0.012, 0.44, x, y - 0.012, z), '#fff1d6');
      }
    }
    this.lampRange[1] = gm.count;
    // Jump light above the door (red: stand by, green: go).
    const jy = 0.9, jx = -L.halfWidth(0, jy);
    im.add(box(0.1, 0.11, 0.3, jx + 0.035, jy, DOOR_ZC), '#2a2e33');
    this.jumpRed[0] = gm.count; gm.add(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 16).rotateZ(HALF_PI).translate(jx + 0.09, jy, DOOR_ZC + 0.07), '#ff2a1a'); this.jumpRed[1] = gm.count;
    this.jumpGreen[0] = gm.count; gm.add(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 16).rotateZ(HALF_PI).translate(jx + 0.09, jy, DOOR_ZC - 0.07), '#2aff5a'); this.jumpGreen[1] = gm.count;

    const ig = this.geo(im.build());
    const imesh = new THREE.Mesh(ig, interior);
    imesh.name = 'Cabin';
    this.group.add(imesh);
    const gg = this.geo(gm.build());
    this.glowInt = gg.attributes.color as THREE.BufferAttribute;
    this.glowBase = (this.glowInt.array as Float32Array).slice();
    const gmesh = new THREE.Mesh(gg, glowMat);
    gmesh.name = 'CabinGlow';
    this.group.add(gmesh);

    this.cabinLight = new THREE.PointLight('#ffd9a8', 0, 7, 1.6);
    this.cabinLight.position.set(0, 0.85, 1.9);
    this.cabinLight.name = 'CabinLight';
    this.group.add(this.cabinLight);
  }

  private refreshCabinGlow(): void {
    if (!this.glowInt) return;
    const a = this.glowInt.array as Float32Array, b = this.glowBase;
    const set = (r: [number, number], k: number) => { for (let v = r[0]; v < r[1]; v++) for (let c = 0; c < 3; c++) a[v * 3 + c] = b[v * 3 + c] * k; };
    set(this.lampRange, this.cabinOn ? 1 : 0.32);
    const go = this.doorF >= 0.98;
    set(this.jumpRed, this.cabinOn && !go ? 1 : 0.18);
    set(this.jumpGreen, this.cabinOn && go ? 1 : 0.18);
    this.glowInt.needsUpdate = true;
  }

  // ================================================================ textures
  private canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    if (!g) throw new Error('2d canvas unavailable');
    return [c, g];
  }

  private canvasTex(c: HTMLCanvasElement): THREE.CanvasTexture {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /** A soft sky/sea gradient used only for reflections on paint and glass. */
  private envTexture(): THREE.Texture {
    const [c, g] = this.canvas(256, 128);
    const gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, '#9fc3e2'); gr.addColorStop(0.42, '#d8e6f0'); gr.addColorStop(0.5, '#eef2f4');
    gr.addColorStop(0.53, '#7d8d96'); gr.addColorStop(1, '#2f3b42');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
    const t = this.tex(this.canvasTex(c));
    t.mapping = THREE.EquirectangularReflectionMapping;
    return t;
  }

  private paintHull(windows: Window[], panes: ZT[][]): THREE.CanvasTexture {
    const W = 2048, H = 1024;
    const [c, g] = this.canvas(W, H);
    const hull = this.hull;
    const X = (z: number) => ((z - hull.zMin) / (hull.zMax - hull.zMin)) * W;
    const Y = (t: number) => (1 - (t + HALF_PI) / TAU) * H;
    const poly = (pts: readonly ZT[], fill: string) => {
      g.fillStyle = fill; g.beginPath();
      pts.forEach(([z, t], i) => (i ? g.lineTo(X(z), Y(t)) : g.moveTo(X(z), Y(t))));
      g.closePath(); g.fill();
    };
    const bandY = (side: number, z0: number, z1: number, lo: (z: number) => number, hi: (z: number) => number, fill: string) => {
      const a: ZT[] = [], b: ZT[] = [];
      for (let z = z0; z <= z1 + 1e-6; z += 0.04) { a.push([z, hull.theta(z, hi(z), side)]); b.push([z, hull.theta(z, lo(z), side)]); }
      poly([...a, ...b.reverse()], fill);
    };
    g.fillStyle = '#f3f5f6'; g.fillRect(0, 0, W, H);
    // Belly in light grey with a thin separation line.
    const bellyT = 0.66;
    g.fillStyle = '#c5ccd2';
    g.fillRect(0, Y(-HALF_PI + bellyT), W, H - Y(-HALF_PI + bellyT));
    g.fillRect(0, 0, W, Y(1.5 * Math.PI - bellyT));
    g.fillStyle = '#9aa3ab';
    g.fillRect(0, Y(-HALF_PI + bellyT) - 1.5, W, 1.5);
    g.fillRect(0, Y(1.5 * Math.PI - bellyT), W, 1.5);
    // Panel lines (frames and stringers) with rivet rows, kept faint.
    g.globalAlpha = 0.32;
    g.fillStyle = '#9aa1a8';
    for (let z = -7.43; z < 6.8; z += 0.5) g.fillRect(X(z), 0, 1.2, H);
    for (const t of [-0.9, -0.35, 0.55, 1.05, 1.45, Math.PI - 0.9 + 0.55, Math.PI + 0.35, Math.PI + 0.9]) g.fillRect(0, Y(t), W, 1.2);
    g.globalAlpha = 0.22;
    for (let z = -7.43; z < 6.8; z += 0.5) for (let y = 0; y < H; y += 7) g.fillRect(X(z) + 3, y, 1.4, 1.4);
    g.globalAlpha = 1;
    // Cheat line sweeping up into an orange tail, with a dark pinstripe above.
    const tailS = (z: number) => clamp((-2.6 - z) / 5.2, 0, 1);
    const lo = (z: number) => (z > 6.2 ? lerp(-0.3, -0.18, (z - 6.2) / 0.7) : -0.3 + 0.98 * Math.pow(tailS(z), 1.25));
    const hi = (z: number) => (z > 6.2 ? lerp(-0.06, -0.18, (z - 6.2) / 0.7) : -0.06 + 2.4 * Math.pow(tailS(z), 1.1));
    for (const side of [1, -1]) {
      bandY(side, -7.8, 6.9, lo, hi, '#f2601c');
      bandY(side, -7.8, 6.55, hi, (z) => hi(z) + 0.035 * (1 - 0.6 * tailS(z)), '#33404b');
      bandY(side, -7.8, 6.55, (z) => lo(z) - 0.02, lo, '#ffffff');
    }
    // Grey band with a lifebuoy emblem and (if the locale has it) the livery word.
    let word = '';
    if (typeof I18n !== 'undefined' && I18n.has('planeLivery')) word = I18n.t('planeLivery');
    const [bc, bg] = this.canvas(360, 96);
    bg.fillStyle = '#8b959f';
    bg.beginPath(); bg.arc(40, 48, 40, HALF_PI, HALF_PI * 3); bg.lineTo(320, 8); bg.arc(320, 48, 40, -HALF_PI, HALF_PI); bg.closePath(); bg.fill();
    const ex = word ? 52 : 180;
    bg.fillStyle = '#ffffff'; bg.beginPath(); bg.arc(ex, 48, 34, 0, TAU); bg.fill();
    bg.strokeStyle = '#f2601c'; bg.lineWidth = 15;
    for (let k = 0; k < 4; k++) { bg.beginPath(); bg.arc(ex, 48, 26, k * HALF_PI + 0.42, k * HALF_PI + HALF_PI - 0.42); bg.stroke(); }
    if (word) {
      bg.fillStyle = '#ffffff';
      bg.font = "800 54px 'Barlow Condensed', 'Arial Narrow', sans-serif";
      bg.textBaseline = 'middle';
      bg.fillText(word, 100, 50, 245);
    }
    for (const side of [1, -1]) {
      const z0 = -4.25, z1 = -2.75, zm = (z0 + z1) / 2;
      const yA = Y(hull.theta(zm, 0.62, side)), yB = Y(hull.theta(zm, 0.18, side));
      g.save();
      g.translate((X(z0) + X(z1)) / 2, (yA + yB) / 2);
      g.scale(side > 0 ? -1 : 1, side > 0 ? 1 : -1);
      const w = X(z1) - X(z0), h = Math.abs(yB - yA);
      g.drawImage(bc, -w / 2, -h / 2, w, h);
      g.restore();
    }
    // Radome and anti-glare panel.
    g.fillStyle = '#8f99a2'; g.fillRect(X(7.27), 0, W - X(7.27), H);
    poly([[5.82, HALF_PI - 0.62], [6.15, HALF_PI - 0.56], [6.42, HALF_PI - 0.3], [6.52, HALF_PI], [6.42, HALF_PI + 0.3], [6.15, HALF_PI + 0.56], [5.82, HALF_PI + 0.62]], '#1c2025');
    // Window and windscreen frames (the glass sits on top, leaving the frame visible).
    for (const p of panes) {
      let cz = 0, ct = 0;
      for (const [z, t] of p) { cz += z / 4; ct += t / 4; }
      poly(p.map(([z, t]) => [z + Math.sign(z - cz) * 0.045, t + Math.sign(t - ct) * 0.045] as ZT), '#3c434b');
    }
    for (const w of windows) poly(roundRect(hull, w.zc, w.yc, WIN.hz + 0.03, WIN.hy + 0.03, WIN.r + 0.03, w.side), '#4a525a');
    // Cargo door seam and handle (also painted on the door panel, which samples the same texture).
    g.strokeStyle = '#59626b'; g.lineWidth = 2.2;
    g.strokeRect(X(DOOR_Z0) + 1, Y(this.doorT0) + 1, X(DOOR_Z1) - X(DOOR_Z0) - 2, Y(this.doorT1) - Y(this.doorT0) - 2);
    const hz = DOOR_Z1 - 0.22, ht = hull.theta(DOOR_ZC, 0.05, -1);
    g.fillStyle = '#2c3238'; g.fillRect(X(hz) - 4, Y(ht) - 12, 8, 24);
    g.fillStyle = '#f2601c'; g.fillRect(X(hz) - 9, Y(ht) - 18, 18, 4);
    return this.canvasTex(c);
  }

  private paintWing(): THREE.CanvasTexture {
    const W = 1024, H = 256;
    const [c, g] = this.canvas(W, H);
    const X = (x: number) => ((x + 9.8) / 19.6) * W;
    const Y = (v: number) => (1 - v) * H;
    g.fillStyle = '#f3f5f6'; g.fillRect(0, 0, W, H);
    // Faint panel lines.
    g.globalAlpha = 0.3; g.fillStyle = '#9aa1a8';
    for (let x = -9; x <= 9; x += 1) g.fillRect(X(x), 0, 1, H);
    for (const v of [0.3, 0.7]) g.fillRect(0, Y(v), W, 1);
    g.globalAlpha = 1;
    // De-icing boots on the leading edge (outboard of the fuselage).
    g.fillStyle = '#2c3034';
    for (const s of [1, -1]) {
      const a = X(s * 1.25), b = X(s * 9.0);
      g.fillRect(Math.min(a, b), Y(0.535), Math.abs(b - a), Y(0.465) - Y(0.535));
    }
    // Flap and aileron hinge lines and span breaks, top and bottom.
    g.fillStyle = '#7c848c';
    for (const s of [1, -1]) {
      for (const [x0, x1] of [[1.25, 5.9], [6.0, 9.0]]) {
        const a = X(s * x0), b = X(s * x1), l = Math.min(a, b), w = Math.abs(b - a);
        for (const v of [0.14, 0.86]) g.fillRect(l, Y(v) - 1, w, 2);
        for (const xb of [a, b]) { g.fillRect(xb - 1, Y(0.14), 2, Y(0) - Y(0.14)); g.fillRect(xb - 1, Y(1), 2, Y(0.86) - Y(1)); }
      }
    }
    // Orange tips.
    g.fillStyle = '#f2601c';
    g.fillRect(0, 0, X(-9.05), H);
    g.fillRect(X(9.05), 0, W - X(9.05), H);
    return this.canvasTex(c);
  }

  private paintFin(): THREE.CanvasTexture {
    const W = 512, H = 256;
    const [c, g] = this.canvas(W, H);
    const Y = (v: number) => (1 - v) * H;
    g.fillStyle = '#f2601c'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ffffff'; g.fillRect(W * 0.6, 0, W * 0.09, H);
    g.fillStyle = '#33404b'; g.fillRect(W * 0.585, 0, W * 0.012, H);
    // Rudder hinge line and trim tab.
    g.fillStyle = '#a8430f';
    for (const v of [0.17, 0.83]) g.fillRect(W * 0.04, Y(v) - 1, W * 0.93, 2);
    g.fillRect(W * 0.08, Y(0.06), 2, Y(0) - Y(0.06));
    g.fillRect(W * 0.3, Y(0.06), 2, Y(0) - Y(0.06));
    g.fillRect(W * 0.08, Y(1), 2, Y(0.94) - Y(1));
    g.fillRect(W * 0.3, Y(1), 2, Y(0.94) - Y(1));
    // Dark boot on the leading edge of the fin.
    g.fillStyle = '#2c3034'; g.fillRect(W * 0.03, Y(0.545), W * 0.9, Y(0.455) - Y(0.545));
    return this.canvasTex(c);
  }

  private paintNacelle(): THREE.CanvasTexture {
    const W = 512, H = 256;
    const [c, g] = this.canvas(W, H);
    const X = (z: number) => ((z + 1.9) / 5.95) * W;
    const Y = (t: number) => (1 - (t + HALF_PI) / TAU) * H;
    g.fillStyle = '#f1f3f4'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#c5ccd2'; g.fillRect(0, Y(-HALF_PI + 0.6), W, H - Y(-HALF_PI + 0.6)); g.fillRect(0, 0, W, Y(1.5 * Math.PI - 0.6));
    // Cowl seams.
    g.fillStyle = '#8f979f';
    for (const z of [3.55, 2.45, 1.95]) g.fillRect(X(z), 0, 1.5, H);
    g.fillRect(X(1.95), Y(HALF_PI) - 0.75, X(3.55) - X(1.95), 1.5);
    // Exhaust soot streaks behind both stubs.
    // The stubs exit at z ~2.75; soot starts there, widens and fades aft, with soft edges.
    g.filter = 'blur(3px)';
    for (const t of [0.05, Math.PI - 0.05]) {
      const gr = g.createLinearGradient(X(2.8), 0, X(0.2), 0);
      gr.addColorStop(0, 'rgba(45,40,37,0)'); gr.addColorStop(0.06, 'rgba(45,40,37,0.75)');
      gr.addColorStop(0.4, 'rgba(60,56,52,0.4)'); gr.addColorStop(1, 'rgba(90,90,90,0)');
      g.fillStyle = gr;
      g.beginPath();
      g.moveTo(X(2.8), Y(t + 0.1)); g.lineTo(X(0.2), Y(t + 0.4)); g.lineTo(X(0.2), Y(t - 0.5)); g.lineTo(X(2.8), Y(t - 0.1));
      g.closePath(); g.fill();
    }
    g.filter = 'none';
    // Spinner sample point (u ~ 1): clean white.
    g.fillStyle = '#f4f5f6'; g.fillRect(W - 6, 0, 6, H);
    return this.canvasTex(c);
  }

  private paintBlur(): THREE.CanvasTexture {
    const S = 256;
    const [c, g] = this.canvas(S, S);
    const R = S / 2;
    const gr = g.createRadialGradient(R, R, 0, R, R, R);
    gr.addColorStop(0, 'rgba(40,42,46,0)'); gr.addColorStop(0.2, 'rgba(40,42,46,0.22)');
    gr.addColorStop(0.6, 'rgba(40,42,46,0.3)'); gr.addColorStop(0.9, 'rgba(50,52,56,0.24)');
    gr.addColorStop(0.925, 'rgba(230,190,70,0.22)'); gr.addColorStop(0.98, 'rgba(230,190,70,0.16)'); gr.addColorStop(1, 'rgba(230,190,70,0)');
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
    return this.canvasTex(c);
  }

  private paintGlow(): THREE.CanvasTexture {
    const S = 64;
    const [c, g] = this.canvas(S, S);
    const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.2, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
    return this.canvasTex(c);
  }
}

// ------------------------------------------------------------------ station helpers
/** z stations from [z0, z1, step] ranges plus exact extra values, sorted and de-duplicated. */
function stations(ranges: readonly (readonly [number, number, number])[], extra: readonly number[]): number[] {
  const out: number[] = [];
  for (const [a, b, st] of ranges) {
    const n = Math.max(1, Math.round((b - a) / st));
    for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
  }
  out.push(...extra);
  out.sort((x, y) => x - y);
  const res: number[] = [];
  for (const z of out) {
    const last = res[res.length - 1];
    if (res.length && Math.abs(z - last) < 0.012) {
      if (extra.includes(z)) res[res.length - 1] = z; // exact values win
      continue;
    }
    res.push(z);
  }
  return res;
}

function stationsIn(zs: readonly number[], a: number, b: number): number[] {
  return zs.filter((z) => z >= a - 1e-6 && z <= b + 1e-6);
}

/** theta samples over [-pi/2, 3pi/2] (both ends, for the UV seam) with exact values snapped in. */
function thetaList(n: number, exact: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(-HALF_PI + (TAU * i) / n);
  const step = TAU / n;
  for (const e of exact) {
    let best = -1, bd = Infinity;
    out.forEach((t, i) => { const d = Math.abs(t - e); if (d < bd) { bd = d; best = i; } });
    if (bd < step * 0.3 && best > 0 && best < n) out[best] = e;
    else out.push(e);
  }
  return out.sort((a, b) => a - b);
}
