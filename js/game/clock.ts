// One authoritative game clock. It counts active decision time only: it runs while the player can act in S09/S10
// and is held by any reason that blocks input (pause, hidden tab, travel, overlays, resizing, context loss).
// It is monotonic, reads an injectable time source (tests use a fake one) and never infers time from frames.

export type Now = () => number;

export const defaultNow: Now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class GameClock {
  private acc = 0;
  private since: number | null = null;
  private readonly holds = new Set<string>();
  private wanted = false;

  constructor(private readonly now: Now = defaultNow) {}

  /** Elapsed active time in seconds, read fresh from the time source. */
  elapsed(): number {
    const live = this.since !== null ? Math.max(0, this.now() - this.since) : 0;
    return (this.acc + live) / 1000;
  }

  get running(): boolean {
    return this.since !== null;
  }

  /** Whether the current phase wants the clock to run (before holds are applied). */
  setWanted(on: boolean): void {
    this.wanted = on;
    this.sync();
  }

  hold(reason: string, on: boolean): void {
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.sync();
  }

  isHeld(reason?: string): boolean {
    return reason ? this.holds.has(reason) : this.holds.size > 0;
  }

  heldReasons(): string[] {
    return [...this.holds];
  }

  /** Restore a saved elapsed time (seconds); keeps the running state. */
  set(seconds: number): void {
    const wasRunning = this.since !== null;
    this.acc = Math.max(0, seconds * 1000);
    this.since = wasRunning ? this.now() : null;
  }

  reset(): void {
    this.set(0);
  }

  private sync(): void {
    const run = this.wanted && this.holds.size === 0;
    if (run && this.since === null) this.since = this.now();
    else if (!run && this.since !== null) {
      this.acc += Math.max(0, this.now() - this.since);
      this.since = null;
    }
  }
}
