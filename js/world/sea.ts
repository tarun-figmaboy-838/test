// The ocean: a polar grid that follows the camera (fine near the eye, coarse to the horizon), two low-amplitude
// swell directions, procedural normal detail, depth colour from the shore map (deep Atlantic blue -> turquoise reef
// shelves -> clear shallows), foam by shoreline distance that laps and grows with the tide, wind-aligned cloud
// shadows, a cheap Fresnel sky reflection, sun glint, splash rings and manual fog. Only the water moves: posts,
// decks and cables are independent of the waves.

import * as THREE from 'three';
import { WIND } from './layout';

const RINGS = 8;

function polarGrid(rings: number, segs: number, radius: number): THREE.BufferGeometry {
  const pos: number[] = [0, 0, 0];
  const idx: number[] = [];
  for (let i = 1; i <= rings; i++) {
    const r = radius * Math.pow(i / rings, 2.4) + i * 0.35;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
  }
  for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
  for (let i = 1; i < rings; i++) {
    const a0 = 1 + (i - 1) * segs, a1 = 1 + i * segs;
    for (let j = 0; j < segs; j++) {
      const j1 = (j + 1) % segs;
      idx.push(a0 + j, a0 + j1, a1 + j, a0 + j1, a1 + j1, a1 + j);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

const VERT = /* glsl */ `
  uniform float uTime;
  uniform float uTide;
  uniform vec2 uWind;
  uniform float uAmp;
  varying vec3 vWorld;
  varying vec2 vSlope;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 d1 = normalize(uWind);
    vec2 d2 = normalize(vec2(uWind.y, -uWind.x) * 0.55 + uWind * 0.8);
    float k1 = 6.2831 / 46.0, k2 = 6.2831 / 27.0;
    float p1 = dot(wp.xz, d1) * k1 - uTime * 0.9;
    float p2 = dot(wp.xz, d2) * k2 - uTime * 1.25 + 1.3;
    float a1 = 0.24 * uAmp, a2 = 0.13 * uAmp;
    // fade the swell far away so the horizon stays calm
    float fade = 1.0 - smoothstep(600.0, 2200.0, length(wp.xz - cameraPosition.xz));
    wp.y = uTide + (a1 * sin(p1) + a2 * sin(p2)) * fade;
    vSlope = (d1 * a1 * k1 * cos(p1) + d2 * a2 * k2 * cos(p2)) * fade;
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uTide;
  uniform vec2 uWind;
  uniform sampler2D uShore;
  uniform vec4 uShoreRect;   // x0, z0, size, enabled
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSky;
  uniform vec3 uFogColor;
  uniform vec2 uFog;          // near, far
  uniform float uDay;
  uniform float uDetail;
  uniform vec4 uRings[${RINGS}];
  uniform vec3 uDeep; uniform vec3 uMid; uniform vec3 uTurq; uniform vec3 uShallow;
  varying vec3 vWorld;
  varying vec2 vSlope;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  vec2 ngrad(vec2 p) {
    float e = 0.15;
    return vec2(vnoise(p + vec2(e, 0.0)) - vnoise(p - vec2(e, 0.0)), vnoise(p + vec2(0.0, e)) - vnoise(p - vec2(0.0, e))) / (2.0 * e);
  }

  void main() {
    vec3 viewV = cameraPosition - vWorld;
    float dist = length(viewV);
    vec3 V = viewV / max(dist, 1e-4);
    vec2 w = normalize(uWind);
    // procedural ripple detail, scrolling with the wind, fading with distance
    vec2 g = vec2(0.0);
    float detailFade = (1.0 - smoothstep(80.0, 700.0, dist)) * uDetail;
    if (detailFade > 0.001) {
      g += ngrad(vWorld.xz * 0.35 - w * uTime * 0.6) * 0.05;
      g += ngrad(vWorld.xz * 0.9 + vec2(-w.y, w.x) * uTime * 0.45) * 0.025;
      g *= detailFade;
    }
    vec3 N = normalize(vec3(-(vSlope.x + g.x), 1.0, -(vSlope.y + g.y)));

    // depth and reef from the shore map
    float shore = 0.0, reef = 0.0, coral = 0.0;
    if (uShoreRect.w > 0.5) {
      vec2 uv = (vWorld.xz - uShoreRect.xy) / uShoreRect.z;
      if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
        vec4 s = texture2D(uShore, uv);
        shore = s.r; reef = s.g; coral = s.b;
      }
    }
    float depthT = clamp(shore, 0.0, 1.0);
    vec3 col = mix(uDeep, uMid, smoothstep(0.02, 0.3, depthT));
    col = mix(col, uTurq, smoothstep(0.3, 0.62, depthT));
    col = mix(col, uShallow, smoothstep(0.66, 0.9, depthT));
    // atoll lagoon: the shore map's G is the shallow reef platform (soft edge, 0.5 at the reef edge)
    col = mix(col, uTurq * 1.04, smoothstep(0.35, 0.75, reef) * 0.55 * (1.0 - smoothstep(0.7, 0.95, depthT)));
    // sandy reef floor showing through
    col += vec3(0.05, 0.045, 0.02) * reef * vnoise(vWorld.xz * 0.08);
    // coral and weed patches on the seabed, muted by the water above them (sand, olive, dusty rose, grey-green)
    if (coral > 0.004) {
      vec3 tint = mix(vec3(0.86, 0.8, 0.62), vec3(0.8, 0.66, 0.64), smoothstep(0.3, 0.7, vnoise(vWorld.xz * 0.05 + 3.1)));
      tint = mix(tint, vec3(0.64, 0.72, 0.6), smoothstep(0.45, 0.8, vnoise(vWorld.xz * 0.09 + 7.7)));
      tint = mix(tint, vec3(0.66, 0.68, 0.5), smoothstep(0.55, 0.85, vnoise(vWorld.xz * 0.13 - 2.3)));
      float cm = coral * (0.45 + 0.55 * vnoise(vWorld.xz * 0.42)) * (1.0 - smoothstep(0.9, 0.97, depthT));
      col = mix(col, col * tint * 0.9, clamp(cm, 0.0, 1.0) * 0.7);
    }

    // diffuse light and moving cloud shadows
    float lambert = 0.62 + 0.38 * max(dot(N, uSunDir), 0.0);
    float cloud = vnoise(vWorld.xz * 0.0045 - w * uTime * 0.012) * 0.7 + vnoise(vWorld.xz * 0.011 - w * uTime * 0.02) * 0.3;
    float shadow = mix(1.0, 0.72, smoothstep(0.55, 0.78, cloud));
    col *= lambert * shadow;
    col *= mix(vec3(1.0), vec3(1.0, 0.92, 0.84), clamp(uDay - 0.6, 0.0, 0.8));

    // Fresnel sky reflection (cheap approximation) and sun glint
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    col = mix(col, uSky, clamp(fres, 0.0, 1.0) * 0.7);
    vec3 R = reflect(-V, N);
    float spec = pow(max(dot(R, uSunDir), 0.0), 260.0);
    col += uSunColor * spec * 2.2 * shadow;

    // foam by shoreline distance: a lapping band that grows with the tide
    float lap = sin(uTime * 1.1 + vnoise(vWorld.xz * 0.15) * 6.0) * 0.5 + 0.5;
    // the shore map's R falls off smoothly with distance from the waterline (0.97 at the coast, 1.0 on land),
    // so this band hugs the coast: about 3 m wide, wider as the tide rises
    float th = 0.93 - uTide * 0.03;
    float band = smoothstep(th - 0.055 - lap * 0.035, th, shore) * (1.0 - smoothstep(0.978, 0.996, shore));
    float foamTex = smoothstep(0.35, 0.8, vnoise(vWorld.xz * 0.9 + vec2(uTime * 0.25, -uTime * 0.2)));
    float foam = band * (0.45 + 0.55 * foamTex) * (0.75 + 0.25 * clamp(uTide, 0.0, 1.2));
    // whitecaps far from shore are very sparse
    foam += smoothstep(0.92, 0.98, vnoise(vWorld.xz * 0.06 + w * uTime * 0.3)) * 0.12 * (1.0 - depthT);
    // a soft line of breakers where the ocean swell meets the reef edge
    if (uShoreRect.w > 0.5) {
      float edge = 1.0 - smoothstep(0.0, 0.2, abs(reef - 0.42));
      float sets = sin(uTime * 0.85 + vnoise(vWorld.xz * 0.04) * 9.0) * 0.5 + 0.5;
      float spray = vnoise(vWorld.xz * 0.55 + w * uTime * 0.5) * 0.6 + vnoise(vWorld.xz * 1.7 - uTime * 0.4) * 0.4;
      foam += edge * smoothstep(0.4, 0.85, spray * 0.75 + sets * 0.5) * 0.8;
    }

    // splash rings
    for (int i = 0; i < ${RINGS}; i++) {
      vec4 r = uRings[i];
      if (r.w < 0.5) continue;
      float age = uTime - r.z;
      if (age < 0.0 || age > 2.6) continue;
      float d = length(vWorld.xz - r.xy);
      float rad = 0.6 + age * 5.5;
      foam += exp(-pow((d - rad) / 0.55, 2.0)) * (1.0 - age / 2.6) * 0.9;
    }
    col = mix(col, vec3(0.95, 0.97, 0.97) * (0.75 + 0.25 * lambert), clamp(foam, 0.0, 1.0));

    // manual fog (matches scene fog)
    float f = smoothstep(uFog.x, uFog.y, dist);
    col = mix(col, uFogColor, f);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class Sea {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private rings: THREE.Vector4[] = [];
  private ringNext = 0;
  private time = 0;
  private blank: THREE.DataTexture;

  constructor(private tier: 'high' | 'low') {
    const geo = tier === 'high' ? polarGrid(150, 180, 3200) : polarGrid(80, 96, 3200);
    for (let i = 0; i < RINGS; i++) this.rings.push(new THREE.Vector4(0, 0, -100, 0));
    this.blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.blank.needsUpdate = true;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uTide: { value: 0 },
        uWind: { value: new THREE.Vector2(WIND.x, WIND.z) },
        uAmp: { value: 1 },
        uShore: { value: this.blank },
        uShoreRect: { value: new THREE.Vector4(0, 0, 1, 0) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uSky: { value: new THREE.Color(0.8, 0.9, 1) },
        uFogColor: { value: new THREE.Color(0.8, 0.9, 1) },
        uFog: { value: new THREE.Vector2(650, 2900) },
        uDay: { value: 0 },
        uDetail: { value: tier === 'high' ? 1 : 0.5 },
        uRings: { value: this.rings },
        uDeep: { value: new THREE.Color('#0a3361') },
        uMid: { value: new THREE.Color('#17689f') },
        uTurq: { value: new THREE.Color('#25c0c6') },
        uShallow: { value: new THREE.Color('#aef0e3') },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      fog: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = -1;
  }

  setShoreMap(tex: THREE.Texture, rect: { x0: number; z0: number; size: number }): void {
    this.mat.uniforms.uShore.value = tex;
    (this.mat.uniforms.uShoreRect.value as THREE.Vector4).set(rect.x0, rect.z0, rect.size, 1);
  }

  setTide(level: number): void {
    this.mat.uniforms.uTide.value = level;
  }

  /** Swell strength (1 = normal); calmer for close cinematic shots if wanted. */
  setSwell(k: number): void {
    this.mat.uniforms.uAmp.value = k;
  }

  update(time: number, env: { sunDir: THREE.Vector3; skyColor: THREE.Color; fogColor: THREE.Color; day: number }, camera: THREE.Camera): void {
    this.time = time;
    const U = this.mat.uniforms;
    U.uTime.value = time;
    (U.uSunDir.value as THREE.Vector3).copy(env.sunDir);
    (U.uSky.value as THREE.Color).copy(env.skyColor);
    (U.uFogColor.value as THREE.Color).copy(env.fogColor);
    U.uDay.value = env.day;
    // Sun colour follows the sky: warm and lower at evening.
    (U.uSunColor.value as THREE.Color).setRGB(1, 0.95 - env.day * 0.12, 0.86 - env.day * 0.25);
    // Follow the camera so the fine rings stay under the eye (snapped to avoid shimmer).
    const snap = 4;
    this.mesh.position.set(Math.round(camera.position.x / snap) * snap, 0, Math.round(camera.position.z / snap) * snap);
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      // Orthographic chart view: no distance fog.
      (U.uFog.value as THREE.Vector2).set(1e6, 2e6);
    } else {
      (U.uFog.value as THREE.Vector2).set(650, 2900);
    }
  }

  addRing(x: number, z: number): void {
    const r = this.rings[this.ringNext];
    r.set(x, z, this.time, 1);
    this.ringNext = (this.ringNext + 1) % RINGS;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.blank.dispose();
    void this.tier;
  }
}
