// Sky, sun, sky fill, fog, time of day, drifting clouds (with an optional deck for the aircraft shots) and circling
// seabirds. One sun casts shadows within a capped radius around the action. Colours blend from a bright early
// afternoon (0) to evening (1) and a honey/coral sunset (1.4) while keeping faces and numerals readable.

import * as THREE from 'three';
import { WIND } from './layout';

interface DayKey {
  f: number;
  elev: number; // degrees
  sun: string;
  sunI: number;
  zenith: string;
  horizon: string;
  hemiSky: string;
  hemiGround: string;
  hemiI: number;
  cloud: string;
}

const KEYS: DayKey[] = [
  { f: 0, elev: 52, sun: '#fff3df', sunI: 3.1, zenith: '#2f74c8', horizon: '#cfe5f3', hemiSky: '#bfe0ff', hemiGround: '#3d6f73', hemiI: 1.15, cloud: '#ffffff' },
  { f: 0.6, elev: 36, sun: '#ffe9c4', sunI: 2.9, zenith: '#3a78c4', horizon: '#dde6e8', hemiSky: '#c6dff5', hemiGround: '#43706f', hemiI: 1.05, cloud: '#fff8ee' },
  { f: 1, elev: 19, sun: '#ffd08a', sunI: 2.5, zenith: '#4a72b4', horizon: '#f5d6a6', hemiSky: '#d8d4d8', hemiGround: '#4c615f', hemiI: 0.95, cloud: '#ffe8c8' },
  { f: 1.4, elev: 6, sun: '#ff9a5c', sunI: 2.0, zenith: '#3a5590', horizon: '#ff9f7c', hemiSky: '#e0b9b0', hemiGround: '#4a5058', hemiI: 0.85, cloud: '#ffc8a8' },
];

const SUN_AZIMUTH = THREE.MathUtils.degToRad(-38); // sun sits to the upper right of a north-facing view

function softPuffTexture(size = 128): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 14; i++) {
    const x = size * (0.28 + rnd() * 0.44), y = size * (0.34 + rnd() * 0.36), r = size * (0.14 + rnd() * 0.18);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // Slightly greyer underside gives the puff some volume.
  const shade = g.createLinearGradient(0, size * 0.3, 0, size);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(60,80,100,0.35)');
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = shade;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface Cloud {
  sprites: THREE.Sprite[];
  group: THREE.Group;
  speed: number;
  yOff: number;
}

interface Bird {
  group: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  centre: THREE.Vector3;
  radius: number;
  speed: number;
  phase: number;
  flap: number;
  height: number;
}

export class Env {
  readonly group = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  private skyMat: THREE.ShaderMaterial;
  private sky: THREE.Mesh;
  private fog: THREE.Fog;
  private _sunDir = new THREE.Vector3(0, 1, 0);
  private _sky = new THREE.Color();
  private _fog = new THREE.Color();
  private _zenith = new THREE.Color();
  private _cloud = new THREE.Color();
  private focus = new THREE.Vector3();
  private shadowRadius = 60;
  private puffTex: THREE.CanvasTexture;
  private cloudMats: THREE.SpriteMaterial[] = [];
  private clouds: Cloud[] = [];
  private deck: Cloud[] = [];
  private deckOn = false;
  private birds: Bird[] = [];
  private birdMat: THREE.MeshStandardMaterial;
  private birdGeo: THREE.BufferGeometry;
  private readonly cloudRange = 1600;

  constructor(private scene: THREE.Scene, private tier: 'high' | 'low') {
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = tier === 'high';
    if (this.sun.castShadow) {
      this.sun.shadow.mapSize.set(2048, 2048);
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.04;
      const cam = this.sun.shadow.camera;
      cam.near = 1;
      cam.far = 600;
    }
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xbfe0ff, 0x3d6f73, 1.1);
    scene.add(this.hemi);
    this.fog = new THREE.Fog(0xcfe5f3, 650, 2900);
    scene.fog = this.fog;

    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunColor;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.45));
          // below the horizon: a slightly deeper haze so the sea edge never shows a seam
          col = mix(col, uHorizon * 0.82, smoothstep(0.0, -0.25, h));
          float s = max(dot(d, uSunDir), 0.0);
          col += uSunColor * (pow(s, 900.0) * 6.0 + pow(s, 40.0) * 0.18 + pow(s, 6.0) * 0.08);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), this.skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    this.puffTex = softPuffTexture(tier === 'high' ? 128 : 64);
    this.buildClouds();
    this.birdMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.8, side: THREE.DoubleSide });
    this.birdGeo = this.wingGeometry();
    this.buildBirds();
    scene.add(this.group);
    this.setDay(0);
  }

  // ------------------------------------------------------------------ time of day
  setDay(f: number): void {
    const t = Math.max(0, Math.min(1.4, f));
    let a = KEYS[0], b = KEYS[KEYS.length - 1];
    for (let i = 0; i < KEYS.length - 1; i++) if (t >= KEYS[i].f && t <= KEYS[i + 1].f) { a = KEYS[i]; b = KEYS[i + 1]; break; }
    const u = b.f > a.f ? (t - a.f) / (b.f - a.f) : 0;
    const c = (x: string, y: string, out: THREE.Color) => out.set(x).lerp(new THREE.Color(y), u);
    const elev = THREE.MathUtils.degToRad(a.elev + (b.elev - a.elev) * u);
    this._sunDir.set(Math.cos(elev) * Math.sin(SUN_AZIMUTH), Math.sin(elev), -Math.cos(elev) * Math.cos(SUN_AZIMUTH)).normalize();
    c(a.sun, b.sun, this.sun.color);
    this.sun.intensity = a.sunI + (b.sunI - a.sunI) * u;
    c(a.hemiSky, b.hemiSky, this.hemi.color);
    c(a.hemiGround, b.hemiGround, this.hemi.groundColor);
    this.hemi.intensity = a.hemiI + (b.hemiI - a.hemiI) * u;
    c(a.zenith, b.zenith, this._zenith);
    c(a.horizon, b.horizon, this._sky);
    this._fog.copy(this._sky).lerp(this._zenith, 0.12);
    this.fog.color.copy(this._fog);
    c(a.cloud, b.cloud, this._cloud);
    for (const m of this.cloudMats) m.color.copy(this._cloud);
    const U = this.skyMat.uniforms;
    (U.uZenith.value as THREE.Color).copy(this._zenith);
    (U.uHorizon.value as THREE.Color).copy(this._sky);
    (U.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (U.uSunColor.value as THREE.Color).copy(this.sun.color);
    this.placeSun();
  }

  get sunDir(): THREE.Vector3 {
    return this._sunDir;
  }

  get skyColor(): THREE.Color {
    return this._sky;
  }

  get fogColor(): THREE.Color {
    return this._fog;
  }

  focusShadow(target: THREE.Vector3, radius: number): void {
    this.focus.copy(target);
    this.shadowRadius = Math.max(15, Math.min(radius, 260));
    if (this.sun.castShadow) {
      const cam = this.sun.shadow.camera;
      cam.left = -this.shadowRadius;
      cam.right = this.shadowRadius;
      cam.top = this.shadowRadius;
      cam.bottom = -this.shadowRadius;
      cam.updateProjectionMatrix();
    }
    this.placeSun();
  }

  private placeSun(): void {
    this.sun.target.position.copy(this.focus);
    this.sun.position.copy(this.focus).addScaledVector(this._sunDir, 300);
    this.sun.target.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ clouds
  private makeCloud(x: number, y: number, z: number, size: number, puffs: number, seedBase: number): Cloud {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const sprites: THREE.Sprite[] = [];
    let seed = seedBase;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < puffs; i++) {
      const mat = new THREE.SpriteMaterial({ map: this.puffTex, transparent: true, depthWrite: false, opacity: 0.92, fog: true, color: 0xffffff });
      this.cloudMats.push(mat);
      const sp = new THREE.Sprite(mat);
      const s = size * (0.55 + rnd() * 0.6);
      sp.scale.set(s * 1.5, s, 1);
      sp.position.set((rnd() - 0.5) * size * 1.6, (rnd() - 0.3) * size * 0.35, (rnd() - 0.5) * size * 1.1);
      group.add(sp);
      sprites.push(sp);
    }
    this.group.add(group);
    return { sprites, group, speed: 2.5 + (seedBase % 7) * 0.4, yOff: 0 };
  }

  private buildClouds(): void {
    const n = this.tier === 'high' ? 22 : 12;
    let seed = 99;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < n; i++) {
      const ang = rnd() * Math.PI * 2, r = 250 + rnd() * (this.cloudRange - 250);
      this.clouds.push(this.makeCloud(Math.cos(ang) * r, 140 + rnd() * 120, Math.sin(ang) * r, 45 + rnd() * 60, this.tier === 'high' ? 6 : 4, 1000 + i * 37));
    }
  }

  /** Clear air for the aircraft and drone shots: the haze moves far out so the whole atoll reads crisply. */
  setClearAir(on: boolean): void {
    this.fog.near = on ? 2600 : 650;
    this.fog.far = on ? 9000 : 2900;
    // and no low puffs under the falling divers: only the clouds far out on the horizon stay
    for (const c of this.clouds) c.group.visible = !on || Math.hypot(c.group.position.x, c.group.position.z) > 1100;
  }

  /** A cloud deck with a break over the islands, for the aircraft shots. */
  setCloudLayer(on: boolean, altitude = 300): void {
    this.deckOn = on;
    if (on && this.deck.length === 0) {
      let seed = 4242;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const step = this.tier === 'high' ? 150 : 210;
      for (let x = -1350; x <= 1350; x += step) for (let z = -1350; z <= 1350; z += step) {
        const jx = x + (rnd() - 0.5) * step * 0.7, jz = z + (rnd() - 0.5) * step * 0.7;
        if (Math.hypot(jx, jz) < 250) continue; // the break in the cloud over the islands
        const cl = this.makeCloud(jx, altitude, jz, 110 + rnd() * 70, this.tier === 'high' ? 4 : 3, 7000 + this.deck.length * 13);
        cl.yOff = (rnd() - 0.5) * 24;
        this.deck.push(cl);
      }
    }
    for (const c of this.deck) {
      c.group.visible = on;
      c.group.position.y = altitude + c.yOff;
    }
  }

  // ------------------------------------------------------------------ birds
  private wingGeometry(): THREE.BufferGeometry {
    // One wing: a swept triangle from the body (x = 0) out to the tip (x = 0.65).
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.12, 0, 0, -0.12, 0.65, 0.02, -0.2], 3));
    g.computeVertexNormals();
    return g;
  }

  private buildBirds(): void {
    const n = this.tier === 'high' ? 8 : 5;
    for (let i = 0; i < n; i++) {
      const group = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.28, 2, 6), this.birdMat);
      body.rotation.x = Math.PI / 2;
      const wingR = new THREE.Mesh(this.birdGeo, this.birdMat);
      const wingL = new THREE.Mesh(this.birdGeo, this.birdMat);
      wingL.scale.x = -1;
      group.add(body, wingR, wingL);
      group.scale.setScalar(1.6);
      this.group.add(group);
      this.birds.push({
        group, wingL, wingR, centre: new THREE.Vector3((i % 3 - 1) * 70, 0, (Math.floor(i / 3) - 1) * 60),
        radius: 30 + (i * 17) % 50, speed: 0.12 + (i % 4) * 0.025, phase: i * 1.7, flap: 5 + (i % 3), height: 26 + (i * 7) % 18,
      });
    }
  }

  // ------------------------------------------------------------------ frame
  update(dt: number, time: number, camera: THREE.Camera): void {
    this.sky.position.copy(camera.position);
    const wx = WIND.x, wz = WIND.z;
    const range = this.cloudRange;
    const cx = camera.position.x, cz = camera.position.z;
    for (const c of this.clouds) {
      c.group.position.x += wx * c.speed * dt;
      c.group.position.z += wz * c.speed * dt;
      // wrap around the camera so the sky never empties
      const dx = c.group.position.x - cx, dz = c.group.position.z - cz;
      if (dx > range) c.group.position.x -= range * 2; else if (dx < -range) c.group.position.x += range * 2;
      if (dz > range) c.group.position.z -= range * 2; else if (dz < -range) c.group.position.z += range * 2;
    }
    if (this.deckOn) for (const c of this.deck) { c.group.position.x += wx * 1.5 * dt; c.group.position.z += wz * 1.5 * dt; }
    for (const b of this.birds) {
      const a = b.phase + time * b.speed * (40 / b.radius);
      const x = b.centre.x + Math.cos(a) * b.radius, z = b.centre.z + Math.sin(a) * b.radius;
      const y = b.height + Math.sin(time * 0.5 + b.phase) * 2.5;
      b.group.position.set(x, y, z);
      // never let a bird fill the lens: hide it while it is close to the camera
      b.group.visible = b.group.position.distanceToSquared(camera.position) > 14 * 14;
      // heading along the circle (tangent), banking slightly inwards
      b.group.rotation.set(0, -a, 0.25);
      const glide = Math.sin(time * 0.35 + b.phase) > 0.2;
      const flap = glide ? 0.12 : Math.sin(time * b.flap + b.phase) * 0.7;
      b.wingR.rotation.z = flap;
      b.wingL.rotation.z = -flap;
    }
  }

  dispose(): void {
    this.scene.remove(this.group, this.sun, this.sun.target, this.hemi);
    this.scene.fog = null;
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && m.geometry !== this.birdGeo) m.geometry.dispose();
    });
    this.birdGeo.dispose();
    this.birdMat.dispose();
    for (const m of this.cloudMats) m.dispose();
    this.skyMat.dispose();
    this.puffTex.dispose();
    this.sun.shadow.map?.dispose();
  }
}
