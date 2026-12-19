// Rope in the world: each latched span is a capped tube pinned to two anchor rings and sampled from the same sag
// curve the pulleys ride (P(u) = lerp(A,B,u) - up*4*sag*u*(1-u)). The live line during a shot is one pooled tube
// updated in place. A short line droops and falls; a slack final line drops a loop into the sea with the latch open.

import * as THREE from 'three';
import { cablePoint } from './layout';

const ROPE_R = 0.035; // a 7 cm rescue line: reads as rope, not pipe, and still shows in wide shots
const SEG = 64;
const RAD = 6;

/** A tube whose vertices are rewritten in place from a list of points (no per-frame allocation). */
class DynTube {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private geo: THREE.BufferGeometry;
  private pts: THREE.Vector3[] = [];

  constructor(material: THREE.Material, private radius = ROPE_R, private seg = SEG) {
    this.geo = new THREE.BufferGeometry();
    const verts = (seg + 1) * RAD;
    this.pos = new Float32Array(verts * 3);
    const idx: number[] = [];
    for (let i = 0; i < seg; i++) for (let j = 0; j < RAD; j++) {
      const a = i * RAD + j, b = i * RAD + ((j + 1) % RAD), c = (i + 1) * RAD + j, d = (i + 1) * RAD + ((j + 1) % RAD);
      idx.push(a, c, b, b, c, d);
    }
    this.geo.setIndex(idx);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    for (let i = 0; i <= seg; i++) this.pts.push(new THREE.Vector3());
  }

  /** Rebuild from a sampler f(u) for u in [0,1]. */
  set(f: (u: number, out: THREE.Vector3) => THREE.Vector3): void {
    for (let i = 0; i <= this.seg; i++) f(i / this.seg, this.pts[i]);
    const t = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i <= this.seg; i++) {
      const p = this.pts[i];
      const p0 = this.pts[Math.max(0, i - 1)], p1 = this.pts[Math.min(this.seg, i + 1)];
      t.subVectors(p1, p0);
      if (t.lengthSq() < 1e-10) t.set(1, 0, 0);
      t.normalize();
      n.crossVectors(t, up);
      if (n.lengthSq() < 1e-6) n.set(1, 0, 0);
      n.normalize();
      b.crossVectors(n, t).normalize();
      for (let j = 0; j < RAD; j++) {
        const a = (j / RAD) * Math.PI * 2;
        const c = Math.cos(a) * this.radius, s = Math.sin(a) * this.radius;
        const k = (i * RAD + j) * 3;
        this.pos[k] = p.x + n.x * c + b.x * s;
        this.pos[k + 1] = p.y + n.y * c + b.y * s;
        this.pos[k + 2] = p.z + n.z * c + b.z * s;
      }
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.geo.computeVertexNormals();
    this.geo.computeBoundingSphere();
  }

  dispose(): void {
    this.geo.dispose();
  }
}

export interface Span {
  a: THREE.Vector3;
  b: THREE.Vector3;
  sag: number;
}

export class Ropes {
  readonly group = new THREE.Group();
  private ropeMat = new THREE.MeshStandardMaterial({ color: 0xe8b923, roughness: 0.8, metalness: 0 });
  private goldMat = new THREE.MeshStandardMaterial({ color: 0xffbf47, emissive: 0xffa21a, emissiveIntensity: 0.9, roughness: 0.4 });
  private hookMat = new THREE.MeshStandardMaterial({ color: 0x9aa4ab, roughness: 0.35, metalness: 0.85 });
  private pinned: DynTube[] = [];
  private pinnedUsed = 0;
  private gold: DynTube[] = [];
  private live: DynTube;
  private tail: DynTube;
  readonly hook: THREE.Group;
  private latch: THREE.Mesh;

  constructor() {
    this.live = new DynTube(this.ropeMat, ROPE_R * 0.85, 96);
    this.tail = new DynTube(this.ropeMat, ROPE_R * 0.85, 48);
    this.live.mesh.visible = false;
    this.tail.mesh.visible = false;
    this.group.add(this.live.mesh, this.tail.mesh);
    this.hook = new THREE.Group();
    const shank = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.36, 8), this.hookMat);
    shank.rotation.x = Math.PI / 2;
    const curl = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.035, 6, 14, Math.PI * 1.3), this.hookMat);
    curl.position.z = 0.22;
    curl.rotation.y = Math.PI / 2;
    this.hook.add(shank, curl);
    this.hook.visible = false;
    this.latch = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.28, 0.06), this.hookMat);
    this.latch.visible = false;
    this.group.add(this.hook, this.latch);
  }

  /** Remove all pinned spans (new attempt). */
  clear(): void {
    for (const t of this.pinned) t.mesh.visible = false;
    for (const t of this.gold) t.mesh.visible = false;
    this.pinnedUsed = 0;
    this.live.mesh.visible = false;
    this.tail.mesh.visible = false;
    this.hook.visible = false;
    this.latch.visible = false;
  }

  /** Leave a used segment visible and taut between its anchored posts. */
  pin(span: Span): void {
    let t = this.pinned[this.pinnedUsed];
    if (!t) {
      t = new DynTube(this.ropeMat);
      this.pinned.push(t);
      this.group.add(t.mesh);
    }
    this.pinnedUsed++;
    t.mesh.visible = true;
    t.set((u, out) => cablePoint(span.a, span.b, span.sag, u, out));
  }

  /** Gold trace of the completed loop (success), drawn progressively by `f` 0..1 per span. */
  goldSpan(i: number, span: Span, f: number): void {
    let t = this.gold[i];
    if (!t) {
      t = new DynTube(this.goldMat, ROPE_R * 1.6);
      this.gold.push(t);
      this.group.add(t.mesh);
    }
    t.mesh.visible = f > 0;
    if (f > 0) t.set((u, out) => cablePoint(span.a, span.b, span.sag, u * f, out).setY(out.y + 0.02));
  }

  hideGold(): void {
    for (const t of this.gold) t.mesh.visible = false;
  }

  /**
   * Live line from the muzzle to the tip. The tip flies along the span with a small launch arc (visual only)
   * that flattens as it reaches the ring.
   */
  setLive(muzzle: THREE.Vector3, ringA: THREE.Vector3, ringB: THREE.Vector3, progress: number, arc: number): THREE.Vector3 {
    const tip = new THREE.Vector3().lerpVectors(ringA, ringB, progress);
    tip.y += Math.sin(Math.PI * progress) * arc;
    this.live.mesh.visible = true;
    const mid = new THREE.Vector3();
    this.live.set((u, out) => {
      mid.lerpVectors(muzzle, tip, u);
      // the paid-out line trails slightly below the straight chord
      mid.y -= Math.sin(Math.PI * u) * 0.3 * progress;
      return out.copy(mid);
    });
    this.hook.visible = true;
    this.hook.position.copy(tip);
    this.hook.lookAt(ringB);
    return tip;
  }

  /** A short line: tip stopped at `tip`; `drop` 0..1 lets it fall into the sea in an arc. */
  setShort(muzzle: THREE.Vector3, tip: THREE.Vector3, drop: number, seaY = 0): THREE.Vector3 {
    const end = tip.clone();
    end.y = THREE.MathUtils.lerp(tip.y, seaY, drop * drop);
    const pull = 0.25 * drop;
    end.lerp(muzzle, pull);
    end.y = THREE.MathUtils.lerp(tip.y, seaY, drop * drop);
    this.live.mesh.visible = true;
    const p = new THREE.Vector3();
    this.live.set((u, out) => {
      p.lerpVectors(muzzle, end, u);
      p.y -= Math.sin(Math.PI * u) * (0.3 + 6 * drop) * (1 - 0.4 * u);
      return out.copy(p);
    });
    this.hook.visible = true;
    this.hook.position.copy(end);
    return end;
  }

  /** Slack final line: hook at Base's ring but the excess hangs as a loop into the sea; the latch stays open. */
  setSlack(muzzle: THREE.Vector3, ringB: THREE.Vector3, loop: number, excessMetres: number): void {
    this.live.mesh.visible = true;
    const p = new THREE.Vector3();
    const droop = Math.min(10.5, 1.2 + excessMetres * 0.35) * loop;
    this.live.set((u, out) => {
      p.lerpVectors(muzzle, ringB, u);
      p.y -= Math.sin(Math.PI * u) * (0.6 + droop * 0.4);
      return out.copy(p);
    });
    // The free tail beyond the ring: a loop dropping to the water.
    this.tail.mesh.visible = loop > 0;
    if (loop > 0) {
      const dir = new THREE.Vector3().subVectors(ringB, muzzle).setY(0).normalize();
      const side = new THREE.Vector3(-dir.z, 0, dir.x);
      const q = new THREE.Vector3();
      this.tail.set((u, out) => {
        q.copy(ringB).addScaledVector(side, Math.sin(Math.PI * u) * 2.2 * loop).addScaledVector(dir, -u * 2.5);
        q.y = ringB.y - Math.sin(Math.PI * u) * (droop + 0.2) - u * 0.4;
        return out.copy(q);
      });
    }
    this.hook.visible = true;
    this.hook.position.copy(ringB);
    this.latch.visible = true;
    this.latch.position.copy(ringB).add(new THREE.Vector3(0, 0.25, 0));
    this.latch.rotation.z = 0.9 * loop; // the fixed-length latch hangs open
  }

  hideLive(): void {
    this.live.mesh.visible = false;
    this.tail.mesh.visible = false;
    this.hook.visible = false;
    this.latch.visible = false;
  }

  dispose(): void {
    for (const t of [...this.pinned, ...this.gold, this.live, this.tail]) t.dispose();
    this.ropeMat.dispose();
    this.goldMat.dispose();
    this.hookMat.dispose();
    this.group.removeFromParent();
  }
}
