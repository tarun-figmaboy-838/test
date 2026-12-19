// The route model: every length, label, total, remainder and deadline is derived from js/data/missions.json.
// Vertex 0 is Base. Edge numbers are one-based in traversal order: edge 1 joins vertex 0 to vertex 1 and edge N
// closes the polygon back to Base. Gameplay numbers are always in rope units; 1 rope unit = 10 world metres.

import {
  type Vec2, dist, distToPolygonBoundary, isSimplePolygon, lerp2, norm, pointInPolygon, signedArea, sub,
} from './geometry';

export interface MissionData {
  id: string;
  name: string;
  points: [number, number][];
  occupants: string[];
  hiddenEdges: number[];
  guides: [number, number][];
  deadlinesSec: number[];
}

export type PostKind = 'base' | 'diver' | 'relay';

export interface Post {
  /** Vertex index (0 = Base). */
  index: number;
  point: Vec2;
  kind: PostKind;
  /** Diver name, or null for Base and relays. */
  name: string | null;
  /** 0..4 for divers in pickup order, null otherwise. */
  pickup: number | null;
  /** Absolute active seconds by which this diver must be secured (null for Base and relays). */
  deadline: number | null;
  /** Unit vector pointing away from the reef interior (bisector of the two outward edge normals). */
  outward: Vec2;
}

export interface Edge {
  /** Zero-based index in traversal order. */
  index: number;
  /** One-based edge number, as used in missions.json and the teaching notes. */
  number: number;
  from: number;
  to: number;
  a: Vec2;
  b: Vec2;
  length: number;
  hidden: boolean;
  dir: Vec2;
  /** Outward unit normal (away from the reef interior). */
  normal: Vec2;
  mid: Vec2;
}

export interface Guide {
  a: number;
  b: number;
  pa: Vec2;
  pb: Vec2;
  length: number;
  mid: Vec2;
}

export interface Route {
  mission: MissionData;
  id: string;
  name: string;
  posts: Post[];
  edges: Edge[];
  guides: Guide[];
  /** The one winning rope length: the perimeter, return included. */
  perimeter: number;
  /** Rope left after each successful leg, in order; the last is always 0. */
  remainders: number[];
  /** Diver posts in pickup order. */
  pickups: Post[];
  /** Pickup deadlines followed by the Base cutoff (absolute active seconds). */
  deadlines: number[];
  baseCutoff: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** Centre used for world placement: world = (10*(x-cx), 0, -10*(y-cy)). */
  centre: Vec2;
  /** +1 when the traversal runs counter-clockwise (y north), -1 when clockwise. */
  winding: 1 | -1;
}

export class RouteError extends Error {}

const TOL = 1e-6;
export const METRES_PER_UNIT = 15; // wide channels: too far to swim between islands
export const MIN_POST_SPACING_UNITS = 3; // 30 m between post centres

function fail(id: string, msg: string): never {
  throw new RouteError(`[${id}] ${msg}`);
}

function integerLength(id: string, what: string, a: Vec2, b: Vec2): number {
  const d = dist(a, b);
  const r = Math.round(d);
  if (Math.abs(d - r) > TOL) fail(id, `${what} has a non-integer length ${d}`);
  if (r < 1) fail(id, `${what} has zero length`);
  return r;
}

/** Build and validate one mission's route. Throws RouteError on any data fault. */
export function buildRoute(m: MissionData): Route {
  const id = typeof m?.id === 'string' && m.id ? m.id : '?';
  if (!m || typeof m.name !== 'string' || !m.name) fail(id, 'missing name');
  if (!Array.isArray(m.points) || m.points.length < 3) fail(id, 'needs at least three points');
  for (const p of m.points) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => Number.isFinite(v))) fail(id, 'bad point');
  }
  const pts: Vec2[] = m.points.map((p) => [p[0], p[1]] as const);
  const n = pts.length;
  if (dist(pts[0], pts[n - 1]) < TOL) fail(id, 'duplicate Base appended at the end of points');
  if (!isSimplePolygon(pts)) fail(id, 'points are not a simple closed polygon');

  if (!Array.isArray(m.occupants) || m.occupants.length !== n) fail(id, 'occupants must match points one to one');
  if (m.occupants[0] !== 'base') fail(id, 'vertex 0 must be base');
  const names = m.occupants.filter((o) => o !== 'base' && o !== 'relay');
  if (m.occupants.slice(1).includes('base')) fail(id, 'only vertex 0 may be base');
  if (new Set(names).size !== names.length) fail(id, 'occupant names must be unique');
  if (names.length !== 5) fail(id, `needs exactly five pickups, found ${names.length}`);

  if (!Array.isArray(m.deadlinesSec) || m.deadlinesSec.length !== 6) fail(id, 'needs six deadlines (five pickups and Base)');
  for (let i = 0; i < 6; i++) {
    const d = m.deadlinesSec[i];
    if (!Number.isFinite(d) || d <= 0) fail(id, 'deadlines must be positive');
    if (i > 0 && !(d > m.deadlinesSec[i - 1])) fail(id, 'deadlines must strictly increase');
  }

  const area = signedArea(pts);
  const winding: 1 | -1 = area > 0 ? 1 : -1;

  const hidden = new Set<number>();
  for (const h of m.hiddenEdges ?? []) {
    if (!Number.isInteger(h) || h < 1 || h > n) fail(id, `hidden edge ${h} is out of range (edges are one-based)`);
    if (hidden.has(h)) fail(id, `hidden edge ${h} repeated`);
    hidden.add(h);
  }

  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const length = integerLength(id, `edge ${i + 1}`, a, b);
    const dir = norm(sub(b, a));
    // For a counter-clockwise polygon the interior is on the left, so the outward normal is the right-hand normal.
    const normal: Vec2 = winding === 1 ? [dir[1], -dir[0]] : [-dir[1], dir[0]];
    edges.push({ index: i, number: i + 1, from: i, to: (i + 1) % n, a, b, length, hidden: hidden.has(i + 1), dir, normal, mid: lerp2(a, b, 0.5) });
  }

  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (dist(pts[i], pts[j]) < MIN_POST_SPACING_UNITS - TOL) fail(id, `posts ${i} and ${j} are closer than 30 m`);
  }

  const guides: Guide[] = [];
  for (const g of m.guides ?? []) {
    if (!Array.isArray(g) || g.length !== 2) fail(id, 'bad guide');
    const [ga, gb] = g;
    if (![ga, gb].every((v) => Number.isInteger(v) && v >= 0 && v < n) || ga === gb) fail(id, `guide ${ga}-${gb} uses a bad vertex`);
    const adjacent = (ga + 1) % n === gb || (gb + 1) % n === ga;
    if (adjacent) fail(id, `guide ${ga}-${gb} is an outside edge, not an inside guide`);
    const mid = lerp2(pts[ga], pts[gb], 0.5);
    if (!pointInPolygon(mid, pts) || distToPolygonBoundary(mid, pts) < 1e-3) fail(id, `guide ${ga}-${gb} midpoint is not strictly inside`);
    guides.push({ a: ga, b: gb, pa: pts[ga], pb: pts[gb], length: integerLength(id, `guide ${ga}-${gb}`, pts[ga], pts[gb]), mid });
  }

  const posts: Post[] = [];
  let pickup = 0;
  for (let i = 0; i < n; i++) {
    const occ = m.occupants[i];
    const kind: PostKind = i === 0 ? 'base' : occ === 'relay' ? 'relay' : 'diver';
    const inEdge = edges[(i - 1 + n) % n], outEdge = edges[i];
    const outward = norm([inEdge.normal[0] + outEdge.normal[0], inEdge.normal[1] + outEdge.normal[1]]);
    const post: Post = {
      index: i, point: pts[i], kind, name: kind === 'diver' ? occ : null,
      pickup: kind === 'diver' ? pickup : null, deadline: kind === 'diver' ? m.deadlinesSec[pickup] : null, outward,
    };
    if (kind === 'diver') pickup++;
    posts.push(post);
  }

  const perimeter = edges.reduce((s, e) => s + e.length, 0);
  const remainders: number[] = [];
  let left = perimeter;
  for (const e of edges) { left -= e.length; remainders.push(left); }

  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  const centre: Vec2 = [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2];

  return {
    mission: m, id: m.id, name: m.name, posts, edges, guides, perimeter, remainders,
    pickups: posts.filter((p) => p.kind === 'diver'),
    deadlines: m.deadlinesSec.slice(), baseCutoff: m.deadlinesSec[5], bounds, centre, winding,
  };
}

/** Chart point to world position (x, z) in metres; y is up. */
export function toWorld(route: Route, p: Vec2): { x: number; z: number } {
  return { x: METRES_PER_UNIT * (p[0] - route.centre[0]), z: -METRES_PER_UNIT * (p[1] - route.centre[1]) };
}

/** The post a leg starts from and the post it ends at. */
export function legPosts(route: Route, edgeIndex: number): { from: Post; to: Post } {
  const e = route.edges[edgeIndex];
  return { from: route.posts[e.from], to: route.posts[e.to] };
}
