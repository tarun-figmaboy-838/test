// Frame-time sampler: plays the first mission of the production build in a real browser on this machine's GPU and
// records requestAnimationFrame intervals while the camera and the rope slide are moving.
// Usage: node tools/qa/frame-times.mjs [baseUrl]   (serve dist first, e.g. npx vite preview --port 4173)
// Writes docs/qa/frame-times.json. Numbers describe THIS machine only; they are not a phone measurement.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');
const base = process.argv[2] || 'http://127.0.0.1:4173';

function localChromium() {
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter((x) => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const exe = join(cache, d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { frames: s.length, meanMs: +mean.toFixed(2), p50Ms: +q(0.5).toFixed(2), p95Ms: +q(0.95).toFixed(2), p99Ms: +q(0.99).toFixed(2), maxMs: +s[s.length - 1].toFixed(2), fps: +(1000 / mean).toFixed(1), over33ms: s.filter((x) => x > 33.4).length };
};

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM ?? localChromium(), args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] });
const results = [];
for (const [w, h, tier] of [[1920, 1080, 'high'], [1366, 768, 'high'], [1366, 768, 'low'], [844, 390, 'low']]) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.goto(`${base}/?test&tier=${tier}`);
  await page.waitForFunction(() => document.getElementById('boot')?.hidden === true, null, { timeout: 120000 });
  const gpu = await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl?.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
  const phase = () => page.evaluate(() => window.__LLR.state().phase);
  const vis = (id) => page.locator(`[data-testid="${id}"]`).filter({ visible: true }).first();
  await vis('start').click();
  // Sample the intro cinematic (plane, cabin, drone, canopies) for 8 s.
  const sample = (ms) => page.evaluate((dur) => new Promise((res) => { const d = []; let last = performance.now(); const end = last + dur; const f = (t) => { d.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(d.slice(2)); }; requestAnimationFrame(f); }), ms);
  const intro = await sample(8000);
  // Then on to the first shot and its rope slide.
  for (let i = 0; i < 400; i++) {
    const p = await phase();
    if (p === 'target') break;
    for (const id of p === 'practice' ? ['skip-practice'] : p === 'survey' ? ['ready'] : ['skip', 'got-it']) if (await vis(id).count()) await vis(id).click({ timeout: 1000 }).catch(() => {});
    if (p === 'plan') { await page.waitForTimeout(400); for (const c of '54') await page.keyboard.press(c); await vis('load').click().catch(() => {}); }
    await page.waitForTimeout(250);
  }
  await vis('fire').click();
  const slide = await sample(6000);
  results.push({ viewport: `${w}x${h}`, tier, gpu, intro: stats(intro), aimAndSlide: stats(slide) });
  console.log(`${w}x${h} ${tier}: intro p50 ${stats(intro).p50Ms} ms p95 ${stats(intro).p95Ms} ms | slide p50 ${stats(slide).p50Ms} ms p95 ${stats(slide).p95Ms} ms`);
  await page.close();
}
await browser.close();
mkdirSync('docs/qa', { recursive: true });
writeFileSync('docs/qa/frame-times.json', JSON.stringify({ measured: new Date().toISOString(), note: 'Headless Chromium on this Mac (ANGLE Metal). Not a phone measurement.', results }, null, 2));
