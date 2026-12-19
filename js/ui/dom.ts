// Tiny DOM helpers. Every listener goes through a Scope so a screen can remove all of its listeners at once.

type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | number | null | undefined | false;

export const SVG_NS = 'http://www.w3.org/2000/svg';

function applyAttrs(el: Element, attrs?: Attrs): void {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.setAttribute('class', String(v));
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

/** HTML element. Text is only ever passed in from T() or numbers. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Attrs, ...children: Child[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

/** Inline icons drawn as SVG paths (no icon fonts, no remote files). */
const ICONS: Record<string, string> = {
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2.2a6.8 6.8 0 1 1 0 13.6 6.8 6.8 0 0 1 0-13.6zM11 7v5.6l4.2 2.6 1-1.7-3.2-1.9V7z',
  pause: 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z',
  flag: 'M7 3h2v18H7zM9 4h9l-2.6 3.6L18 11H9z',
  star: 'M12 2.6l2.9 6 6.5.8-4.8 4.5 1.2 6.5L12 17.3l-5.8 3.1 1.2-6.5L2.6 9.4l6.5-.8z',
  arrow: 'M4 11h12.2l-4.6-4.6L13 5l7 7-7 7-1.4-1.4 4.6-4.6H4z',
  map: 'M9 4l6 2 5-2v15l-5 2-6-2-5 2V6zm1 2.3v11.3l4 1.3V7.6z',
  gear: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm8.4 2.3l-2-.4a6.8 6.8 0 0 0-.7-1.6l1.1-1.7-1.9-1.9-1.7 1.1c-.5-.3-1-.5-1.6-.7l-.4-2h-2.6l-.4 2c-.6.2-1.1.4-1.6.7L6.9 5.2 5 7.1l1.1 1.7c-.3.5-.5 1-.7 1.6l-2 .4v2.6l2 .4c.2.6.4 1.1.7 1.6L5 17.1 6.9 19l1.7-1.1c.5.3 1 .5 1.6.7l.4 2h2.6l.4-2c.6-.2 1.1-.4 1.6-.7l1.7 1.1 1.9-1.9-1.1-1.7c.3-.5.5-1 .7-1.6l2-.4z',
  close: 'M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
};

export function icon(name: keyof typeof ICONS | string, cls = 'icon'): SVGSVGElement {
  return s('svg', { class: cls, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' }, s('path', { d: ICONS[name] ?? '', fill: 'currentColor' }));
}

/** Collects listeners and cleanups for one screen; dispose() removes them all. */
export class Scope {
  private fns: (() => void)[] = [];

  on<K extends keyof HTMLElementEventMap>(el: EventTarget, type: K | string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void {
    el.addEventListener(type, fn as EventListener, opts);
    this.fns.push(() => el.removeEventListener(type, fn as EventListener, opts));
  }

  add(fn: () => void): void {
    this.fns.push(fn);
  }

  dispose(): void {
    const fns = this.fns;
    this.fns = [];
    for (let i = fns.length - 1; i >= 0; i--) {
      try { fns[i](); } catch { /* keep disposing */ }
    }
  }

  get size(): number {
    return this.fns.length;
  }
}

/**
 * One action path for touch, mouse and keyboard. Fires on click (which browsers synthesise for Enter/Space on
 * buttons), ignores repeats within a short guard and taps that started on another element (tap-through).
 */
export function onAction(scope: Scope, el: HTMLElement | SVGElement, fn: (e: Event) => void, guardMs = 250): void {
  let last = -Infinity;
  let downTarget: EventTarget | null = null;
  scope.on(el, 'pointerdown', (e) => { downTarget = e.currentTarget; });
  scope.on(el, 'click', (e) => {
    const now = performance.now();
    const me = e as MouseEvent;
    // A pointer click must have started on this element; keyboard clicks have detail 0 and no pointerdown.
    if (me.detail !== 0 && downTarget !== el) return;
    downTarget = null;
    if (now - last < guardMs) return;
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return;
    last = now;
    e.preventDefault();
    fn(e);
  });
}

export function setText(el: Element | null | undefined, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}
