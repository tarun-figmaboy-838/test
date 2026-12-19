// Boot and composition. S01: the still horizon and the name are already on screen (static HTML); this shows real
// progress, probes WebGL2 inside a guarded block and offers the map view if 3D cannot start.

import missionsData from './data/missions.json';
import { Audio } from './audio/audio';
import { Director } from './director';
import { GameController } from './game/controller';
import { buildRoute, type MissionData, type Route } from './game/route';
import { localStore } from './game/save';
import { teachingFor } from './game/teaching';
import { h } from './ui/dom';
import { MapStage } from './ui/mapstage';
import { probeWebGL2, pickTier } from './world/renderer';
import type { Stage, StageEnv } from './world/stage';
import { WorldStage } from './world/world';

const app = document.getElementById('app') as HTMLElement;
const ui = document.getElementById('ui') as HTMLElement;
const canvas = document.getElementById('world') as HTMLCanvasElement;
const bootEl = document.getElementById('boot') as HTMLElement;
const statusEl = document.getElementById('boot-status') as HTMLElement;
const bar = bootEl.querySelector('.boot__bar') as HTMLElement;
const progress = bootEl.querySelector('.boot__progress') as HTMLElement;
const params = new URLSearchParams(location.search);
const testMode = params.has('test');

function step(fraction: number, key: string): Promise<void> {
  bar.style.transform = `scaleX(${fraction})`;
  progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
  statusEl.textContent = T(key);
  // Yield a frame so the progress is painted during slow loads.
  return new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
}

function chooseMapOrRetry(reason: string): Promise<'map' | '3d'> {
  if (testMode) console.info('[boot] 3D unavailable:', reason);
  statusEl.textContent = T('noWebgl');
  return new Promise((resolve) => {
    const map = h('button', { class: 'btn btn--primary btn--big', type: 'button', 'data-testid': 'map-view' }, T('btnMapView'));
    const retry = h('button', { class: 'btn btn--outline btn--big', type: 'button', 'data-testid': 'retry-3d' }, T('btnRetry3d'));
    const row = h('div', { class: 'boot__actions' }, map, retry);
    bootEl.appendChild(row);
    map.focus();
    map.addEventListener('click', () => { row.remove(); resolve('map'); }, { once: true });
    retry.addEventListener('click', () => { row.remove(); resolve('3d'); }, { once: true });
  });
}

async function boot(): Promise<void> {
  await step(0.08, 'loadCore');
  const routes: Route[] = (missionsData as unknown as MissionData[]).map(buildRoute);
  const teaching = routes.map((r) => teachingFor(r.id));
  let offset = 0;
  const now = testMode ? () => performance.now() + offset : undefined;
  const ctrl = new GameController({ routes, teaching, store: localStore, now });
  const audio = new Audio();
  audio.apply(ctrl.state.settings);
  const floatLayer = Director.floatLayer(ui);

  let world: Stage | null = null;
  let want3d = !params.has('map') && !ctrl.state.settings.mapView;
  while (want3d && !world) {
    await step(0.3, 'loadWorld');
    const probe = probeWebGL2();
    if (probe.ok) {
      try {
        const env: StageEnv = { say: () => undefined, sfx: () => undefined, loop: () => undefined };
        world = new WorldStage(canvas, pickTier(), env, floatLayer, (p) => step(0.3 + p * 0.6, p < 0.5 ? 'loadCrew' : 'loadShaders'));
        await (world as WorldStage).ready;
      } catch (e) {
        console.warn('[boot] 3D failed', e);
        try { world?.dispose(); } catch { /* ignore */ }
        world = null;
      }
    }
    if (!world) want3d = (await chooseMapOrRetry(probe.reason || '3D failed')) === '3d';
  }
  await step(1, 'loadReady');
  app.classList.add(world ? 'is-3d' : 'is-map');
  bootEl.hidden = true;

  const director = new Director({
    app, ui, ctrl, world, audio,
    live: document.getElementById('sr-live') as HTMLElement,
    alert: document.getElementById('sr-alert') as HTMLElement,
    makeMap: (desk, env) => new MapStage(desk, env),
  });
  // The 3D stage speaks through the director's captions and mixer.
  if (world) {
    const w = world as WorldStage;
    w.setEnv({
      say: (line) => director.say(line),
      sfx: (n, o) => audio.play(n, o),
      loop: (n, on, o) => audio.loop(n, on, o),
    });
    // The 3D survey camera frames the route under the same chart the player plans on.
    w.chart = director.desk.chart;
    w.onContext = (lost) => director.contextLost(lost);
  }
  director.start();

  if (testMode) {
    // Test hooks. They expose the player's own state only: never an answer, a perimeter or a hidden length.
    window.__LLR = {
      state: () => {
        const s = ctrl.state;
        return { phase: s.phase, token: s.token, missionIndex: s.missionIndex, edgeIndex: s.edgeIndex, entered: s.entered, loaded: s.loaded,
          remaining: s.remaining, collected: s.collectedIds.slice(), misses: s.misses, earned: s.earned, paused: s.paused, speed: s.speed,
          elapsed: ctrl.clock.elapsed(), clockRunning: ctrl.clock.running, holds: ctrl.clock.heldReasons(), failure: s.failure?.kind ?? null,
          hint: s.failure?.diagnosis?.hintKey ?? null, level: s.failure?.level ?? 0, best: s.progress.best, mode: world ? '3d' : 'map' };
      },
      advance: (sec: number) => { offset += sec * 1000; },
      stats: () => ({ ...director.stats, listeners: director.listenerCount() }),
      skip: () => (document.querySelector('[data-testid="skip"]') as HTMLButtonElement | null)?.click(),
      loseContext: () => (world as WorldStage | null)?.debugLoseContext(),
    };
  }
}

boot().catch((e) => {
  console.error(e);
  statusEl.textContent = String((e as Error)?.message ?? e);
});
