// Dev-only preview: crew, a hanging rider, a canopy and the plane. Not part of the game build.
// Open with `npx vite` at /tools/preview/people.html. ?t=<seconds> freezes time for repeatable screenshots.
// Views: crew | hang | face | canopy | cabin | plane (with &angle=front|side|rear|below|door|gear|nose|top|far)
// Plane options: &door=0..1 &gear=up &rpm=0..1 &light=1
import * as THREE from 'three';
import { allDiverIds, crewLook, OPERATOR_ID } from '../../js/game/crew';
import { Canopy } from '../../js/world/canopy';
import { CABLE_H, DECK_H } from '../../js/world/layout';
import { type ActionName, PeopleKit, Person } from '../../js/world/people';
import { Plane } from '../../js/world/plane';

const params = new URLSearchParams(location.search);
const fixedT = params.has('t') ? Number(params.get('t')) : null;
const view = params.get('view') ?? 'crew';
const angle = params.get('angle') ?? 'front';
const planeView = view === 'plane' || view === 'cabin';

document.body.style.margin = '0';
document.body.style.overflow = 'hidden';
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color(planeView ? '#8fb8da' : '#9cc8e8');
const cam = new THREE.PerspectiveCamera(view === 'cabin' ? 62 : 36, innerWidth / innerHeight, 0.05, 800);
const hemi = new THREE.HemisphereLight('#cfe6ff', '#3a6a7a', 1.1);
const sun = new THREE.DirectionalLight('#fff4e0', 2.6);
sun.position.set(6, 10, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 40 });
scene.add(hemi, sun, sun.target);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: '#d9c9a3', roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
ground.visible = !planeView;
scene.add(ground);

const kit = new PeopleKit();
const ids = [OPERATOR_ID, ...allDiverIds()];
const actions: ActionName[] = ['idle', 'wave', 'waveBig', 'cheer', 'aim', 'signal', 'walk', 'greet', 'idle', 'fire', 'touchdown', 'clip', 'crouchExit', 'hangUp', 'stepOff', 'idle'];
const crowd = new THREE.Group();
crowd.visible = !planeView;
scene.add(crowd);
const people = ids.map((id, i) => {
  const p = new Person(crewLook(id), kit);
  p.standAt(new THREE.Vector3((i - 7.5) * 0.9, 0, 0), 0);
  if (id === OPERATOR_ID) p.setLauncher(true);
  p.setAction(actions[i % actions.length], 0);
  crowd.add(p.root);
  return p;
});

// A deck at DECK_H (shifted down to the ground) and a cable at CABLE_H with hanging riders.
const yOff = -DECK_H;
const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 30, 6).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#f0b429', roughness: 0.5 }));
cable.position.set(0, CABLE_H + yOff, -6);
crowd.add(cable);
const rider = new Person(crewLook('Avi'), kit);
rider.setAction('hang', 0);
crowd.add(rider.root);
const rider2 = new Person(crewLook('Bea'), kit);
rider2.setAction('brake', 0);
crowd.add(rider2.root);
const diver = new Person(crewLook('Jay'), kit);
diver.setAction('canopy', 0);
diver.setCanopy(1);
diver.standAt(new THREE.Vector3(10, 1.2, -16), 0.4);
crowd.add(diver.root);
const sky = new Person(crewLook('Uma'), kit);
sky.setAction('skydive', 0);
sky.standAt(new THREE.Vector3(-8, 2, -12), 0);
crowd.add(sky.root);

// A canopy on a plain anchor (no Person), with a flat stand-in for a camera-facing sprite under it.
const anchor = new THREE.Object3D();
anchor.position.set(4, 1.55, -10);
crowd.add(anchor);
const bareCanopy = new Canopy();
bareCanopy.setInflation(1);
anchor.add(bareCanopy.group);
const standIn = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 1.8), new THREE.MeshBasicMaterial({ color: '#1f2e52' }));
standIn.position.set(4, 0.9, -10);
crowd.add(standIn);

// The plane.
const plane = new Plane();
scene.add(plane.group);
const door = params.has('door') ? Number(params.get('door')) : view === 'cabin' ? 1 : 0;
plane.setDoor(door);
if (params.get('gear') === 'up') plane.setGearUp();
plane.setRpm(params.has('rpm') ? Number(params.get('rpm')) : 0);
plane.setCabinLight(view === 'cabin' || params.get('light') === '1');
if (planeView) {
  plane.group.position.set(0, 0, 0);
  if (view === 'cabin') plane.group.rotation.set(0.03, 0.8, 0.05);
} else {
  plane.group.position.set(0, 4, -30);
  plane.group.rotation.y = Math.PI / 2.4;
}
// Divers in the cabin slots (3D stand-ins for the sprites).
const queue: Person[] = [];
if (view === 'cabin') {
  const qIds = allDiverIds().slice(0, 5);
  qIds.forEach((id, i) => {
    const p = new Person(crewLook(id), kit);
    p.setAction(i === 0 ? 'crouchExit' : 'idle', 0);
    scene.add(p.root);
    queue.push(p);
  });
}

const axle = new THREE.Vector3();
const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
let t = 0;
let last = performance.now();
let frameDone = false;
function frame(now: number) {
  const dt = fixedT !== null ? 0 : Math.min(0.05, (now - last) / 1000);
  last = now;
  t = fixedT !== null ? fixedT : t + dt;
  if (fixedT !== null && !frameDone) { for (let i = 0; i < Math.round(fixedT * 60); i++) tick(1 / 60, (i + 1) / 60); frameDone = true; }
  else if (fixedT === null) tick(dt, t);
  placeCamera();
  renderer.render(scene, cam);
  if (params.has('stats')) {
    let tris = 0, calls = 0;
    plane.group.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh && !(o as THREE.Points).isPoints) return;
      calls++;
      const g = m.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    document.title = `plane: ${calls} draw calls, ${Math.round(tris)} triangles`;
  }
  requestAnimationFrame(frame);
}

function placeCamera() {
  if (view === 'cabin' && params.get('cam') === 'door') {
    // Looking in from just outside the door, toward the bulkhead.
    plane.doorWorld(tmp); plane.doorOutward(tmp2);
    cam.position.copy(tmp).addScaledVector(tmp2, 1.4).add(new THREE.Vector3(0, 1.1, 0));
    plane.cabinSpot(3, tmp2);
    cam.lookAt(tmp2.add(new THREE.Vector3(0, 0.9, 0)));
    return;
  }
  if (view === 'cabin') {
    plane.cabinCamera(tmp, tmp2);
    cam.position.copy(tmp);
    cam.lookAt(tmp2);
    return;
  }
  if (view === 'plane') {
    const P: Record<string, [number[], number[]]> = {
      front: [[11, 3.2, 15], [0, 0.3, 0.5]],
      side: [[-21, 1.0, 0.6], [0, 0.4, 0.2]],
      rear: [[12, 5.5, -17], [0, 0.6, -0.5]],
      below: [[7, -9, 9], [0, 0, 0]],
      door: [[-4.4, 0.25, 1.9], [-0.8, -0.05, 0.1]],
      gear: [[-3.6, -1.7, 4.2], [-0.4, -1.3, 1.6]],
      nose: [[3.4, 1.0, 10.2], [0, 0.35, 6.2]],
      top: [[6, 9, 4], [0, 1, -1]],
      far: [[30, 10, 40], [0, 0, 0]],
      wingtip: [[11.5, 2.6, 2.2], [9.4, 1.7, 0.4]],
      tail: [[3.5, 3.2, -10.5], [0, 1.6, -6.4]],
      win: [[2.6, 0.32, 2.32], [1.0, 0.32, 2.32]],
      root: [[-6.5, 1.05, 3.6], [0, 1.2, 0.6]],
      rootF: [[-2.2, 1.9, 6.5], [0, 1.25, 1.2]],
      nacelle: [[-5.6, 1.1, 6.2], [-3.3, 1.2, 2.4]],
      doorShut: [[-4.2, 0.2, 1.8], [-0.9, 0.0, 0.3]],
      winL: [[3.2, 0.5, 4.2], [1.0, 0.32, 2.32]],
    };
    const [p, l] = P[angle] ?? P.front;
    cam.position.set(p[0], p[1], p[2]);
    cam.lookAt(l[0], l[1], l[2]);
    return;
  }
  if (view === 'hang') { cam.position.set(-5.5, 2.6, -1.5); cam.lookAt(-1, 1.4, -6); }
  else if (view === 'face') { cam.position.set(-5.4, 1.62, 2.2); cam.lookAt(-5.4, 1.45, 0); }
  else if (view === 'canopy') { cam.position.set(9, 3.5, 2); cam.lookAt(4, 3.5, -10); }
  else { cam.position.set(0, 2.2, 11); cam.lookAt(0, 1.2, -2); }
}

function tick(dt: number, time: number) {
  for (const p of people) p.update(dt, time);
  const x = ((time * 3) % 20) - 10;
  axle.set(x * 0.25 + 1, CABLE_H + yOff, -6);
  rider.hangFrom(axle, Math.PI / 2, 0.12 * Math.sin(time * 1.4));
  rider.setWheelSpin(time * 20);
  rider.update(dt, time);
  axle.set(-2.5, CABLE_H + yOff, -6);
  rider2.hangFrom(axle, Math.PI / 2, -0.1);
  rider2.update(dt, time);
  diver.update(dt, time);
  sky.update(dt, time);
  bareCanopy.update(dt, time);
  plane.update(dt);
  if (queue.length) {
    plane.doorOutward(tmp2);
    queue.forEach((p, i) => {
      plane.cabinSpot(i, tmp);
      // Slot 0 faces out of the door; the others face aft along the cabin toward it.
      let yaw: number;
      if (i === 0) yaw = Math.atan2(tmp2.x, tmp2.z);
      else { plane.cabinSpot(i - 1, axle); yaw = Math.atan2(axle.x - tmp.x, axle.z - tmp.z); }
      p.standAt(tmp, yaw);
      p.update(dt, time);
    });
  }
}
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); });
requestAnimationFrame(frame);
