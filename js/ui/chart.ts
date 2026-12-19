// The route chart (SVG). North up, one uniform scale, at least 12 % internal margin. Outside lengths sit at edge
// midpoints along the outward normal; collisions are solved after every layout, with leaders when needed. Unknown
// lengths show a "?" chip and a text equivalent. Inside guides are grey, dashed, measurable and never selectable.

import type { Vec2 } from '../game/geometry';
import type { Route } from '../game/route';
import type { ShotPlan } from '../game/rope';
import { clear, s, Scope, SVG_NS } from './dom';
import { drawPath, gsap, isReduced } from './motion';

export interface ChartMapping {
  scale: number;
  ox: number;
  oy: number;
  minX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface ChartProgress {
  revealed: readonly number[];
  /** Number of legs completed (latched and ridden). */
  done: number;
  safe: readonly string[];
  flooded: readonly string[];
  /** Vertex index of the next post, or null. */
  next: number | null;
}

export interface RiderMark {
  id: string;
  pos: Vec2;
  op: boolean;
  /** Clip angle of the cable in screen radians (0 = horizontal). */
  angle?: number;
}

interface Box { x: number; y: number; w: number; h: number }

const overlap = (a: Box, b: Box, pad = 3) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

function segBox(ax: number, ay: number, bx: number, by: number, box: Box): boolean {
  // Liang–Barsky style: does segment a-b pass through the box?
  const pad = 2;
  const x0 = box.x - pad, y0 = box.y - pad, x1 = box.x + box.w + pad, y1 = box.y + box.h + pad;
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay) && t0 <= t1;
}

export class Chart {
  readonly svg: SVGSVGElement;
  private route: Route | null = null;
  private map: ChartMapping = { scale: 1, ox: 0, oy: 0, minX: 0, maxY: 0, width: 0, height: 0 };
  private progress: ChartProgress = { revealed: [], done: 0, safe: [], flooded: [], next: null };
  private g: Record<'fill' | 'guides' | 'route' | 'done' | 'marks' | 'markers' | 'labels' | 'riders' | 'hits', SVGGElement>;
  private scope = new Scope();
  private ro: ResizeObserver | null = null;
  private tweens: gsap.core.Animation[] = [];
  private riderEls = new Map<string, SVGGElement>();
  private failShot: ShotPlan | null = null;
  private candidates: number[] = [];
  private gold = false;
  private live: { edge: number; f: number; kind: 'live' | 'slack' } | null = null;
  private focus: number | null = null;
  private fs = 20;
  onEdgeTap: ((edgeIndex: number) => void) | null = null;
  onLayout: ((m: ChartMapping) => void) | null = null;

  constructor(private host: HTMLElement, private opts: { compact?: boolean; label?: string } = {}) {
    this.svg = s('svg', { class: 'chart-svg', role: 'img', 'aria-hidden': 'true', focusable: 'false' });
    const mk = (cls: string) => this.svg.appendChild(s('g', { class: cls }));
    this.g = {
      fill: mk('g-fill'), guides: mk('g-guides'), route: mk('g-route'), done: mk('g-done'), marks: mk('g-marks'),
      markers: mk('g-markers'), labels: mk('g-labels'), riders: mk('g-riders'), hits: mk('g-hits'),
    };
    host.appendChild(this.svg);
    this.bindHits();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.layout());
      this.ro.observe(host);
    }
  }

  get mapping(): ChartMapping {
    return this.map;
  }

  setRoute(route: Route): void {
    this.route = route;
    // Progress belongs to the previous route until the caller sends this one's (its edge counts may differ).
    this.progress = { revealed: [], done: 0, safe: [], flooded: [], next: null };
    this.failShot = null;
    this.candidates = [];
    this.gold = false;
    this.live = null;
    this.focus = null;
    this.riderEls.clear();
    clear(this.g.riders);
    this.layout();
  }

  setProgress(p: ChartProgress): void {
    this.progress = p;
    this.render();
  }

  project(p: Vec2): [number, number] {
    const m = this.map;
    return [m.ox + (p[0] - m.minX) * m.scale, m.oy + (m.maxY - p[1]) * m.scale];
  }

  /** Re-fit to the host and redraw (also called by the ResizeObserver). */
  layout(): void {
    const r = this.route;
    if (!r) return;
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (W < 10 || H < 10) return;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const bw = r.bounds.maxX - r.bounds.minX, bh = r.bounds.maxY - r.bounds.minY;
    const compact = !!this.opts.compact;
    const mx = compact ? W * 0.12 : Math.max(W * 0.12, 46), my = compact ? H * 0.12 : Math.max(H * 0.12, 38);
    const scale = Math.max(0.1, Math.min((W - 2 * mx) / bw, (H - 2 * my) / bh));
    this.map = {
      scale, minX: r.bounds.minX, maxY: r.bounds.maxY, width: W, height: H,
      ox: (W - bw * scale) / 2, oy: (H - bh * scale) / 2,
    };
    this.fs = compact ? 0 : Math.round(Math.max(14, Math.min(24, Math.min(W, H) / 22)));
    this.svg.style.setProperty('--label-fs', `${this.fs}px`);
    this.render();
    this.onLayout?.(this.map);
  }

  private render(): void {
    const r = this.route;
    if (!r) return;
    for (const k of ['fill', 'guides', 'route', 'done', 'marks', 'markers', 'labels', 'hits'] as const) clear(this.g[k]);
    const P = (p: Vec2) => this.project(p);
    const pts = r.posts.map((p) => P(p.point));
    const poly = pts.map((p) => p.join(',')).join(' ');
    const compact = !!this.opts.compact;
    this.g.fill.appendChild(s('polygon', { class: 'c-fill', points: poly }));

    // Inside guides: grey dashed, with a muted chip.
    for (const gd of r.guides) {
      const [ax, ay] = P(gd.pa), [bx, by] = P(gd.pb);
      this.g.guides.appendChild(s('line', { class: 'c-guide', x1: ax, y1: ay, x2: bx, y2: by }));
      if (!compact) {
        const [mx, my] = P(gd.mid);
        this.g.guides.appendChild(this.chip(mx, my, String(gd.length), 'c-guide-chip'));
      }
    }

    // The outside route.
    this.g.route.appendChild(s('polygon', { class: 'c-route', points: poly, style: compact ? 'stroke-width:3' : '' }));

    // Completed spans and the gold loop.
    const doneN = this.gold ? r.edges.length : Math.min(this.progress.done, r.edges.length);
    for (let i = 0; i < doneN; i++) {
      const e = r.edges[i];
      const [ax, ay] = P(e.a), [bx, by] = P(e.b);
      this.g.done.appendChild(s('line', { class: this.gold ? 'c-gold' : 'c-done', x1: ax, y1: ay, x2: bx, y2: by }));
    }
    for (const n of this.candidates) {
      const e = r.edges[n - 1];
      if (!e) continue;
      const [ax, ay] = P(e.a), [bx, by] = P(e.b);
      this.g.marks.appendChild(s('line', { class: 'c-candidate', x1: ax, y1: ay, x2: bx, y2: by }));
    }
    if (this.live) this.drawLive();
    if (this.failShot) this.drawFail(this.failShot);

    // Markers.
    const markerBoxes: Box[] = [];
    const rad = compact ? 0 : Math.max(12, Math.min(17, this.fs * 0.75));
    for (const post of r.posts) {
      const [x, y] = pts[post.index];
      if (compact) {
        const cls = post.kind === 'base' ? '#FFBF47' : post.kind === 'relay' ? '#72E1CF' : this.progress.safe.includes(post.name ?? '') ? '#72E1CF' : '#F7FBF7';
        if (post.kind === 'relay') this.g.markers.appendChild(s('rect', { x: x - 3.5, y: y - 3.5, width: 7, height: 7, fill: cls, transform: `rotate(45 ${x} ${y})` }));
        else this.g.markers.appendChild(s(post.kind === 'base' ? 'rect' : 'circle', post.kind === 'base' ? { x: x - 4.5, y: y - 4.5, width: 9, height: 9, rx: 2, fill: cls } : { cx: x, cy: y, r: 4, fill: cls }));
        continue;
      }
      if (post.kind === 'base') {
        const sz = rad * 2.2;
        const g = s('g', { class: 'c-base', transform: `translate(${x} ${y})` },
          s('rect', { x: -sz / 2, y: -sz / 2, width: sz, height: sz, rx: 7 }),
          s('path', { d: `M${-sz * 0.18} ${-sz * 0.3}h${sz * 0.08}v${sz * 0.6}h${-sz * 0.08}z M${-sz * 0.1} ${-sz * 0.3}h${sz * 0.34}l${-sz * 0.1} ${sz * 0.12}l${sz * 0.1} ${sz * 0.12}h${-sz * 0.34}z` }));
        this.g.markers.appendChild(g);
        markerBoxes.push({ x: x - sz / 2, y: y - sz / 2, w: sz, h: sz });
      } else if (post.kind === 'relay') {
        const a = rad * 0.95;
        this.g.markers.appendChild(s('g', { class: 'c-relay', transform: `translate(${x} ${y})` },
          s('rect', { x: -a / 1.42, y: -a / 1.42, width: a * 1.42, height: a * 1.42, transform: 'rotate(45)' }),
          s('circle', { r: 2.6 })));
        markerBoxes.push({ x: x - a, y: y - a, w: a * 2, h: a * 2 });
      } else {
        const name = post.name as string;
        const cls = ['c-diver', this.progress.safe.includes(name) ? 'is-safe' : '', this.progress.flooded.includes(name) ? 'is-flooded' : '', this.progress.next === post.index ? 'is-next' : ''].join(' ');
        this.g.markers.appendChild(s('g', { class: cls, transform: `translate(${x} ${y})` },
          s('circle', { r: rad }), s('text', { y: 1, style: `font-size:${Math.round(rad * 1.05)}px`, text: String((post.pickup as number) + 1) })));
        markerBoxes.push({ x: x - rad, y: y - rad, w: rad * 2, h: rad * 2 });
      }
    }
    if (this.focus !== null && !compact) {
      const [x, y] = pts[this.focus];
      this.g.markers.appendChild(s('circle', { class: 'c-focus', cx: x, cy: y, r: rad * 1.9 }));
    }
    if (!compact) this.placeLabels(markerBoxes);
    this.renderHits();
    this.positionRiders();
  }

  private chip(x: number, y: number, text: string, cls: string): SVGGElement {
    const fs = this.fs * 0.9;
    const w = Math.max(fs * 1.6, fs * 0.62 * text.length + fs * 0.9), h = fs * 1.5;
    return s('g', { class: cls, transform: `translate(${x} ${y})` },
      s('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: 6 }),
      s('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', style: `font-size:${fs}px`, text }));
  }

  /** Outward labels with collision solving; a leader joins any label pushed far from its edge. */
  private placeLabels(markers: Box[]): void {
    const r = this.route as Route;
    const placed: Box[] = [];
    // Reserve space for guide chips and the polygon's own segments.
    for (const gd of r.guides) {
      const [mx, my] = this.project(gd.mid);
      const w = this.fs * 2, h = this.fs * 1.5;
      placed.push({ x: mx - w / 2, y: my - h / 2, w, h });
    }
    const segs = r.edges.map((e) => [...this.project(e.a), ...this.project(e.b)] as [number, number, number, number]);
    for (const e of r.edges) {
      const unknown = e.hidden && !this.progress.revealed.includes(e.number);
      const text = unknown ? '?' : String(e.length);
      const fs = this.fs;
      const w = unknown ? fs * 1.7 : fs * 0.62 * text.length + 6, h = unknown ? fs * 1.6 : fs * 1.1;
      const [mx, my] = this.project(e.mid);
      // Screen-space outward normal (y flips).
      const nx = e.normal[0], ny = -e.normal[1];
      const len = Math.hypot(segs[e.index][2] - segs[e.index][0], segs[e.index][3] - segs[e.index][1]);
      const tx = -ny, ty = nx; // along the edge
      let best: Box | null = null;
      let bestScore = Infinity;
      for (const off of [fs * 0.9, fs * 1.3, fs * 1.8, fs * 2.5, fs * 3.3]) {
        for (const slide of [0, 0.18, -0.18, 0.32, -0.32]) {
          const cx = mx + nx * (off + (Math.abs(nx) * w) / 2) + tx * slide * len;
          const cy = my + ny * (off + (Math.abs(ny) * h) / 2) + ty * slide * len;
          const box = { x: cx - w / 2, y: cy - h / 2, w, h };
          let hits = 0;
          for (const p of placed) if (overlap(box, p)) hits += 2;
          for (const m of markers) if (overlap(box, m)) hits += 2;
          for (const sg of segs) if (segBox(sg[0], sg[1], sg[2], sg[3], box)) hits += 1;
          if (box.x < 0 || box.y < 0 || box.x + w > this.map.width || box.y + h > this.map.height) hits += 1;
          const score = hits * 1000 + off + Math.abs(slide) * 40;
          if (score < bestScore) { bestScore = score; best = box; }
          if (hits === 0) break;
        }
        if (bestScore < 1000) break;
      }
      const box = best as Box;
      placed.push(box);
      const cx = box.x + w / 2, cy = box.y + h / 2;
      if (Math.hypot(cx - mx, cy - my) > fs * 2.6) {
        this.g.labels.appendChild(s('line', { class: 'c-leader', x1: mx, y1: my, x2: cx, y2: cy }));
      }
      if (unknown) {
        this.g.labels.appendChild(s('g', { class: 'c-unknown', transform: `translate(${cx} ${cy})` },
          s('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: 7 }),
          s('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', style: `font-size:${fs}px`, text: '?' })));
      } else {
        const revealed = e.hidden;
        this.g.labels.appendChild(s('g', { class: 'c-label' },
          s('text', { x: cx, y: cy, 'text-anchor': 'middle', 'dominant-baseline': 'central', style: revealed ? 'fill:#FFBF47' : '', text })));
      }
    }
  }

  private renderHits(): void {
    if (!this.onEdgeTap || !this.route) return;
    for (const e of this.route.edges) {
      const [ax, ay] = this.project(e.a), [bx, by] = this.project(e.b);
      // The label names the edge only: never a length, so hidden answers stay out of accessibility text.
      this.g.hits.appendChild(s('line', { class: 'c-hit', x1: ax, y1: ay, x2: bx, y2: by, tabindex: 0, role: 'button', 'data-edge': e.index, 'aria-label': T('edgeName', { n: e.number }) }));
    }
    this.svg.setAttribute('aria-hidden', 'false');
  }

  /** One delegated listener for edge taps (hit lines are rebuilt on every layout). */
  private bindHits(): void {
    const pick = (ev: Event) => {
      const t = ev.target as Element | null;
      const idx = t?.getAttribute?.('data-edge');
      if (idx != null && this.onEdgeTap) this.onEdgeTap(Number(idx));
    };
    this.scope.on(this.g.hits, 'click', pick);
    this.scope.on(this.g.hits, 'keydown', (ev) => {
      const k = (ev as KeyboardEvent).key;
      if ((k === 'Enter' || k === ' ') && !(ev as KeyboardEvent).repeat) { ev.preventDefault(); pick(ev); }
    });
  }

  private drawLive(): void {
    const r = this.route as Route;
    const live = this.live!;
    const e = r.edges[live.edge];
    const [ax, ay] = this.project(e.a), [bx, by] = this.project(e.b);
    const f = Math.min(1, live.f);
    this.g.marks.appendChild(s('line', { class: live.kind === 'slack' ? 'c-slack' : 'c-live', x1: ax, y1: ay, x2: ax + (bx - ax) * f, y2: ay + (by - ay) * f }));
  }

  private drawFail(shot: ShotPlan): void {
    const r = this.route as Route;
    const e = r.edges[shot.edgeIndex];
    const [ax, ay] = this.project(e.a), [bx, by] = this.project(e.b);
    const f = shot.tipFraction;
    const tx = ax + (bx - ax) * f, ty = ay + (by - ay) * f;
    if (shot.outcome === 'slack') {
      // The free tail: a loop hanging beyond Base, outward.
      const nx = e.normal[0], ny = -e.normal[1];
      const d = this.fs * 2.4;
      this.g.marks.appendChild(s('line', { class: 'c-slack', x1: ax, y1: ay, x2: bx, y2: by }));
      this.g.marks.appendChild(s('path', { class: 'c-fail', d: `M${bx} ${by} q ${nx * d + (bx - ax) * 0.08} ${ny * d + (by - ay) * 0.08} ${nx * d * 0.2} ${ny * d * 1.6}` }));
      this.g.marks.appendChild(s('circle', { class: 'c-gapdot', cx: bx + nx * d * 0.2, cy: by + ny * d * 1.6, r: 6 }));
      return;
    }
    if (f > 0) this.g.marks.appendChild(s('line', { class: 'c-live', x1: ax, y1: ay, x2: tx, y2: ty }));
    this.g.marks.appendChild(s('line', { class: 'c-fail', x1: tx, y1: ty, x2: bx, y2: by }));
    this.g.marks.appendChild(s('circle', { class: 'c-gapdot', cx: tx, cy: ty, r: 7 }));
  }

  // ------------------------------------------------------------------ public marks
  showFail(shot: ShotPlan | null): void {
    this.failShot = shot;
    this.render();
  }

  highlight(edgeNumbers: number[]): void {
    this.candidates = edgeNumbers.slice();
    this.render();
  }

  setGold(on: boolean): void {
    this.gold = on;
    this.render();
  }

  setLive(edge: number | null, f = 0, kind: 'live' | 'slack' = 'live'): void {
    this.live = edge === null ? null : { edge, f, kind };
    clear(this.g.marks);
    for (const n of this.candidates) {
      const e = (this.route as Route).edges[n - 1];
      const [ax, ay] = this.project(e.a), [bx, by] = this.project(e.b);
      this.g.marks.appendChild(s('line', { class: 'c-candidate', x1: ax, y1: ay, x2: bx, y2: by }));
    }
    if (this.live) this.drawLive();
    if (this.failShot) this.drawFail(this.failShot);
  }

  focusPost(index: number | null): void {
    this.focus = index;
    this.render();
  }

  clearMarks(): void {
    this.failShot = null;
    this.candidates = [];
    this.gold = false;
    this.live = null;
    this.focus = null;
    this.stopTweens();
    this.render();
  }

  /** Trace the given one-based edges in order (all edges by default), one at a time. */
  trace(edgeNumbers?: number[], onDone?: () => void): gsap.core.Timeline {
    const r = this.route as Route;
    const list = edgeNumbers ?? r.edges.map((e) => e.number);
    const tl = gsap.timeline({ onComplete: () => onDone?.() });
    const group = s('g', { class: 'g-trace' });
    this.g.marks.appendChild(group);
    for (const n of list) {
      const e = r.edges[n - 1];
      const [ax, ay] = this.project(e.a), [bx, by] = this.project(e.b);
      const line = s('line', { class: 'c-trace', x1: ax, y1: ay, x2: bx, y2: by });
      group.appendChild(line);
      line.style.opacity = '0';
      tl.add(() => { line.style.opacity = '1'; drawPath(line, { duration: isReduced() ? 0 : 0.38 }); }, isReduced() ? 0 : '+=0.4');
    }
    tl.to(group, { opacity: 0.35, duration: isReduced() ? 0 : 0.4 }, '+=0.5');
    this.tweens.push(tl);
    return tl;
  }

  /** Riders on the line, in chart units (map view and the chart overlay). */
  setRiders(list: RiderMark[]): void {
    const keep = new Set(list.map((r) => r.id));
    for (const [id, el] of this.riderEls) if (!keep.has(id)) { el.remove(); this.riderEls.delete(id); }
    for (const r of list) {
      let el = this.riderEls.get(r.id);
      if (!el) {
        el = s('g', { class: `c-rider${r.op ? ' is-op' : ''}` },
          s('line', { class: 'strap', x1: 0, y1: 0, x2: 0, y2: 9 }),
          s('circle', { class: 'wheel', r: 3.6 }),
          s('rect', { class: 'harness', x: -5, y: 9, width: 10, height: 12, rx: 4 }),
          s('circle', { class: 'head', cx: 0, cy: 6, r: 4.4 }));
        this.g.riders.appendChild(el);
        this.riderEls.set(r.id, el);
      }
      el.dataset.x = String(r.pos[0]);
      el.dataset.y = String(r.pos[1]);
      el.dataset.a = String(r.angle ?? 0);
    }
    this.positionRiders();
  }

  private positionRiders(): void {
    const k = this.opts.compact ? 0.7 : Math.max(0.9, this.fs / 18);
    for (const el of this.riderEls.values()) {
      const [x, y] = this.project([Number(el.dataset.x), Number(el.dataset.y)]);
      el.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${k.toFixed(2)})`);
    }
  }

  private stopTweens(): void {
    for (const t of this.tweens) t.kill();
    this.tweens = [];
  }

  destroy(): void {
    this.stopTweens();
    this.scope.dispose();
    this.ro?.disconnect();
    this.svg.remove();
  }
}

export const SVGNS = SVG_NS;
