// Ram-air canopy (~8 m span): nine arched, slightly bulging cells in alternating burnt orange and cream, with
// dark suspension lines converging on two riser points and two riser straps down to the harness. Origin = the
// diver's shoulders (the risers' lower ends); the canopy sits about 5.5 m above it. Nose points to local +z.
// Inflation 0 = packed bundle, 1 = full span.

import * as THREE from 'three';
import { WIND } from './layout';

const CELLS = 9;
const ARC = THREE.MathUtils.degToRad(72);
const RADIUS = 6.4;
const HEIGHT = 5.5;
const CHORD = 2.7;
const THICK = 0.3;
/** Where the lines meet the risers, above the shoulders (about where raised hands hold the toggles). */
const RISER_Y = 0.6;
const RISER_X = 0.2;
const SHOULDER_X = 0.13;

let sharedCell: THREE.BufferGeometry | null = null;
let sharedUsers = 0;

/** A cell: a box with puffed top and bottom skins and a rounded leading edge. */
function cellGeometry(): THREE.BufferGeometry {
  const w = (2 * RADIUS * Math.sin(ARC / 2)) / CELLS * 1.02;
  const g = new THREE.BoxGeometry(w, THICK, CHORD, 4, 2, 10);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const u = (z / CHORD) + 0.5; // 0 tail .. 1 nose
    // Aerofoil: thick near the front third, thin at the tail, rounded nose.
    const prof = Math.sin(Math.PI * Math.pow(Math.max(0.0001, u), 0.62)) * 0.9 + 0.1;
    const bulge = 1 + 0.35 * (1 - Math.pow((2 * x) / w, 2));
    p.setY(i, y * prof * bulge + (y > 0 ? 0.04 * prof : 0));
  }
  g.computeVertexNormals();
  return g;
}

export class Canopy {
  readonly group = new THREE.Group();
  private cells: THREE.Mesh[] = [];
  private lines: THREE.LineSegments;
  private linePos: Float32Array;
  private inflation = 1;
  private flare = 0;
  private time = 0;
  private readonly phase = Math.random() * 10;
  private readonly matA: THREE.MeshStandardMaterial;
  private readonly matB: THREE.MeshStandardMaterial;
  private readonly lineMat: THREE.LineBasicMaterial;
  private readonly riserMat: THREE.MeshStandardMaterial;
  private readonly riserGeo: THREE.BoxGeometry;
  private risers: THREE.Mesh[] = [];
  private readonly tmp = new THREE.Vector3();

  constructor() {
    this.group.name = 'Canopy';
    if (!sharedCell) sharedCell = cellGeometry();
    sharedUsers++;
    // Fabric lets light through: a little emissive keeps the underside readable from below.
    this.matA = new THREE.MeshStandardMaterial({ color: '#e8632a', roughness: 0.78, side: THREE.DoubleSide, emissive: '#8a300c', emissiveIntensity: 0.35 });
    this.matB = new THREE.MeshStandardMaterial({ color: '#f2e6cf', roughness: 0.82, side: THREE.DoubleSide, emissive: '#7d7462', emissiveIntensity: 0.4 });
    for (let i = 0; i < CELLS; i++) {
      const m = new THREE.Mesh(sharedCell, i % 2 === 0 ? this.matA : this.matB);
      m.castShadow = true;
      this.cells.push(m);
      this.group.add(m);
    }
    // 3 attachment points per cell (front, middle, rear), each joined to the nearer riser point.
    this.linePos = new Float32Array(CELLS * 3 * 2 * 3);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    this.lineMat = new THREE.LineBasicMaterial({ color: '#2d3338' });
    this.lines = new THREE.LineSegments(lg, this.lineMat);
    this.lines.frustumCulled = false;
    this.group.add(this.lines);
    // Two webbing risers from the shoulders up to where the lines meet.
    this.riserMat = new THREE.MeshStandardMaterial({ color: '#2d3338', roughness: 0.8 });
    const dx = RISER_X - SHOULDER_X;
    const len = Math.hypot(dx, RISER_Y);
    this.riserGeo = new THREE.BoxGeometry(0.04, len, 0.018).translate(0, len / 2, 0);
    for (const side of [-1, 1]) {
      const r = new THREE.Mesh(this.riserGeo, this.riserMat);
      r.name = 'Riser';
      r.position.set(side * SHOULDER_X, 0, 0);
      r.rotation.z = -side * Math.atan2(dx, RISER_Y);
      this.risers.push(r);
      this.group.add(r);
    }
    this.layout();
  }

  setInflation(f: number): void {
    this.inflation = THREE.MathUtils.clamp(f, 0, 1);
    this.layout();
  }

  setFlare(f: number): void {
    this.flare = THREE.MathUtils.clamp(f, 0, 1);
    this.layout();
  }

  update(dt: number, time: number): void {
    this.time = time;
    void dt;
    this.layout();
  }

  private layout(): void {
    const f = this.inflation;
    const e = f * f * (3 - 2 * f); // smoothstep: snaps open late, like a real opening
    const h = THREE.MathUtils.lerp(0.9, HEIGHT, e);
    const spread = THREE.MathUtils.lerp(0.08, 1, e);
    // Wind breathing and a small flutter; stronger while half open.
    const flutter = Math.sin(this.time * 7.3 + this.phase) * 0.015 + (1 - e) * e * Math.sin(this.time * 23 + this.phase) * 0.1;
    const windRoll = Math.sin(this.time * 0.6 + this.phase) * 0.025 + WIND.x * 0.01;
    let k = 0;
    const pos = this.linePos;
    for (let i = 0; i < CELLS; i++) {
      const c = this.cells[i];
      const phi = ((i - (CELLS - 1) / 2) / CELLS) * ARC * spread + windRoll;
      const r = RADIUS * spread + (1 - spread) * 0.3;
      c.position.set(r * Math.sin(phi), h - r * (1 - Math.cos(phi)) * spread, 0);
      c.rotation.set(-0.08 - this.flare * 0.32 + flutter * (i % 2 ? 1 : -1), 0, -phi);
      c.scale.set(THREE.MathUtils.lerp(0.25, 1, e), THREE.MathUtils.lerp(0.5, 1 + 0.03 * Math.sin(this.time * 2 + i), e), THREE.MathUtils.lerp(0.3, 1, e));
      c.updateMatrix();
      // Bottom-skin attachment points: front, middle and (flare-deflected) rear.
      for (const zc of [0.42, 0, -0.42]) {
        this.tmp.set(0, -THICK * 0.45, zc * CHORD).applyMatrix4(c.matrix);
        if (zc < 0) this.tmp.y -= this.flare * 0.45;
        const rx = i < (CELLS - 1) / 2 ? -RISER_X : i > (CELLS - 1) / 2 ? RISER_X : (zc > 0 ? -RISER_X : RISER_X);
        pos[k++] = this.tmp.x; pos[k++] = this.tmp.y; pos[k++] = this.tmp.z;
        pos[k++] = rx; pos[k++] = RISER_Y; pos[k++] = zc < 0 ? -0.05 - this.flare * 0.08 : 0.02;
      }
    }
    (this.lines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.lines.visible = e > 0.05;
    for (const r of this.risers) r.visible = e > 0.05;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.lines.geometry.dispose();
    this.lineMat.dispose();
    this.riserMat.dispose();
    this.riserGeo.dispose();
    this.matA.dispose();
    this.matB.dispose();
    sharedUsers--;
    if (sharedUsers <= 0 && sharedCell) { sharedCell.dispose(); sharedCell = null; }
  }
}
