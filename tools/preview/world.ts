// Dev-only preview: one mission's islands with sky, sea and an orbiting camera. Not part of the game build.
// Open with `npx vite` at /tools/preview/world.html. ?m=0|1|2 picks the mission, ?day=0..1.4 the time of day,
// ?flood=0..1 floods every sand island, ?tide=<m> raises the sea, ?low=1 uses the low tier, ?r=<m> orbit radius,
// ?t=<seconds> freezes time for repeatable screenshots, ?gate=1 shuts the gate, ?beacons=1 lights the beacons,
// ?view=orbit|top|low|base|slide (top = the overhead survey, low = over a rider's shoulder arriving at post ?v=<vertex>,
// base = on the Base platform looking along span 1, slide = riding mid-span on edge ?e=<edge index>).
import * as THREE from 'three';
import missions from '../../js/data/missions.json';
import { buildRoute, type MissionData } from '../../js/game/route';
import { spanSag } from '../../js/game/rope';
import { teachingFor } from '../../js/game/teaching';
import { Env } from '../../js/world/env';
import { buildIslands } from '../../js/world/islands';
import { cablePoint, outwardWorld, ringWorld } from '../../js/world/layout';
import { Sea } from '../../js/world/sea';

const params = new URLSearchParams(location.search);
const num = (k: string, d: number) => (params.has(k) ? Number(params.get(k)) : d);
const mi = Math.max(0, Math.min(2, num('m', 0)));
const day = num('day', 0);
const flood = num('flood', 0);
const tide = num('tide', 0);
const tier = params.get('low') === '1' ? 'low' : 'high';
const fixedT = params.has('t') ? num('t', 0) : null;
const view = params.get('view') ?? 'orbit';
const vtx = num('v', 1);

document.body.style.margin = '0';
document.body.style.overflow = 'hidden';
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = tier === 'high';
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;

const scene = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.5, 4000);
const route = buildRoute((missions as unknown as MissionData[])[mi]);
const env = new Env(scene, tier);
env.setDay(day);
const sea = new Sea(tier);
scene.add(sea.mesh);
const islands = buildIslands(route, teachingFor(route.id).theme, tier);
scene.add(islands.group);
sea.setShoreMap(islands.shoreMap, islands.shoreRect);
sea.setTide(tide);
islands.setFlood(route.pickups.map(() => flood), tide);
islands.setGateShut(num('gate', 0));
islands.setBeacons(num('beacons', 0));

// Cables between the anchor rings, sagging as the game's ropes do, to check rings and clearances.
const cableMat = new THREE.LineBasicMaterial({ color: '#f0b429' });
for (const e of route.edges) {
  const a = ringWorld(route, e.from), b = ringWorld(route, e.to);
  const sag = spanSag(a.distanceTo(b));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 40; i++) pts.push(cablePoint(a, b, sag, i / 40));
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cableMat));
}

const span = Math.max(route.bounds.maxX - route.bounds.minX, route.bounds.maxY - route.bounds.minY) * 10;
const radius = num('r', span * 1.15 + 40);
env.focusShadow(new THREE.Vector3(0, 0, 0), span * 0.75);
(window as unknown as { __footprints: unknown }).__footprints = islands.group.userData.footprints;
console.log('[preview] footprints', JSON.stringify(islands.group.userData.footprints));

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  cam.aspect = innerWidth / innerHeight;
  cam.updateProjectionMatrix();
});
addEventListener('pointerdown', (ev) => {
  const ndc = new THREE.Vector2((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, cam);
  const p = new THREE.Vector3();
  if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) sea.addRing(p.x, p.z);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(0.05, clock.getDelta());
  const time = fixedT ?? clock.elapsedTime;
  if (view === 'top') {
    cam.position.set(0, span * 1.25 + 120, span * 0.18);
    cam.lookAt(0, 0, 0);
  } else if (view === 'base') {
    // standing on the Base platform behind the lead rescuer, looking out along the first span
    const r0 = ringWorld(route, 0), r1 = ringWorld(route, 1);
    const d = r1.clone().sub(r0).setY(0).normalize();
    cam.position.copy(r0).addScaledVector(d, -2.2).add(new THREE.Vector3(d.z * 1.2, -0.35, -d.x * 1.2));
    cam.lookAt(r1.clone().setY(6));
  } else if (view === 'slide') {
    // riding: just behind and above a rider halfway along span ?e=<edge>
    const e = route.edges[Math.min(route.edges.length - 1, num('e', 0))];
    const a = ringWorld(route, e.from), b = ringWorld(route, e.to);
    const sag = spanSag(a.distanceTo(b));
    const p = cablePoint(a, b, sag, 0.5);
    const d = b.clone().sub(a).setY(0).normalize();
    cam.position.copy(p).addScaledVector(d, -6).add(new THREE.Vector3(-d.z * 1.8, 0.6, d.x * 1.8));
    cam.lookAt(b.clone().setY(7));
  } else if (view === 'low') {
    // over the shoulder of a rider arriving at post `vtx` along its incoming span
    const e = route.edges[(vtx - 1 + route.edges.length) % route.edges.length];
    const a = ringWorld(route, e.from), b = ringWorld(route, e.to);
    const p = cablePoint(a, b, spanSag(a.distanceTo(b)), 0.55);
    const d = b.clone().sub(a).setY(0).normalize();
    cam.position.copy(p).addScaledVector(d, -9).add(new THREE.Vector3(-d.z * 2.5, -1.2, d.x * 2.5));
    cam.lookAt(b.clone().addScaledVector(outwardWorld(route, vtx), 12).setY(4));
  } else {
    const a = time * 0.06 + 0.6;
    cam.position.set(Math.cos(a) * radius, radius * 0.42, Math.sin(a) * radius);
    cam.lookAt(0, 6, 0);
  }
  env.update(dt, time, cam);
  islands.update(dt, time, day);
  sea.update(time, { sunDir: env.sunDir, skyColor: env.skyColor, fogColor: env.fogColor, day }, cam);
  renderer.render(scene, cam);
  (window as unknown as { __info: unknown }).__info = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
});
