// WebGL2 probe and renderer creation, both guarded. Pixel ratio is capped (about 1.5 on phones, 2 on desktop) and
// an effects tier drops shadows, reflections and spray first while keeping aim, labels and maths intact.

import * as THREE from 'three';

export type Tier = 'high' | 'low';

export interface ProbeResult {
  ok: boolean;
  reason: string;
}

/** Can this browser make a WebGL2 context at all? Never throws. */
export function probeWebGL2(): ProbeResult {
  try {
    if (typeof location !== 'undefined' && /[?&]nowebgl\b/.test(location.search)) return { ok: false, reason: 'disabled for testing' };
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', { failIfMajorPerformanceCaveat: false });
    if (!gl) return { ok: false, reason: 'no webgl2 context' };
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
    return { ok: true, reason: '' };
  } catch (e) {
    return { ok: false, reason: String((e as Error)?.message ?? e) };
  }
}

export function isMobile(): boolean {
  return typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600);
}

export function pickTier(): Tier {
  if (/[?&]tier=low\b/.test(location.search)) return 'low';
  if (/[?&]tier=high\b/.test(location.search)) return 'high';
  const cores = navigator.hardwareConcurrency || 4;
  return isMobile() && cores <= 6 ? 'low' : 'high';
}

export function createRenderer(canvas: HTMLCanvasElement, tier: Tier): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: tier === 'high', powerPreference: 'high-performance', alpha: false, stencil: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile() ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = tier === 'high';
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return renderer;
}
