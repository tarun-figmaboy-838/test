// Original synthesized sound (Web Audio, no files): a quiet 86-94 BPM score of soft mallets, plucked strings and a
// low pad, plus every effect cue. Music, effects, ambience and speech sit on independent gains; music ducks about
// 6 dB under speech. Nothing plays until the player's first deliberate action (Start) unlocks audio. Pitch never
// changes with 2x playback. Repeated cues within 80 ms are dropped so sounds never stack.

import type { Settings } from '../game/save';

type Bus = 'music' | 'effects' | 'ambience' | 'speech';
export type MusicMode = 'off' | 'title' | 'play' | 'calc' | 'finale';

interface LoopVoice {
  stop(fade: number): void;
  set(p: { gain?: number; rate?: number; pan?: number }): void;
}

const DUCK_DB = -6;
const dbToGain = (db: number) => Math.pow(10, db / 20);

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buses = {} as Record<Bus, GainNode>;
  private musicDuck: GainNode | null = null;
  private settings: Settings | null = null;
  private last = new Map<string, number>();
  private loops = new Map<string, LoopVoice>();
  private noiseBuf: AudioBuffer | null = null;
  private mode: MusicMode = 'off';
  private nextBeat = 0;
  private beat = 0;
  private paused = false;
  private failed = false;

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Create or resume the audio context. Call only from a user gesture. */
  unlock(): void {
    if (this.failed) return;
    try {
      if (!this.ctx) {
        const AC = (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
        if (!AC) { this.failed = true; return; }
        const ctx = new AC({ latencyHint: 'interactive' });
        this.ctx = ctx;
        this.master = ctx.createGain();
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.2;
        this.master.connect(comp).connect(ctx.destination);
        for (const b of ['music', 'effects', 'ambience', 'speech'] as Bus[]) {
          const g = ctx.createGain();
          g.connect(this.master);
          this.buses[b] = g;
        }
        this.musicDuck = ctx.createGain();
        this.musicDuck.connect(this.buses.music);
        const len = ctx.sampleRate * 2;
        this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = this.noiseBuf.getChannelData(0);
        let seed = 1234567;
        for (let i = 0; i < len; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; ch[i] = seed / 2147483648 - 1; }
        if (this.settings) this.apply(this.settings);
      }
      if (this.ctx.state === 'suspended' && !this.paused) void this.ctx.resume().catch(() => undefined);
    } catch {
      this.failed = true;
      this.ctx = null;
    }
  }

  apply(s: Settings): void {
    this.settings = s;
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.sound ? 0.9 : 0, t, 0.05);
    this.buses.music.gain.setTargetAtTime(0.55 * s.music, t, 0.05);
    this.buses.effects.gain.setTargetAtTime(0.9 * s.effects, t, 0.05);
    this.buses.ambience.gain.setTargetAtTime(0.6 * s.ambience, t, 0.05);
    this.buses.speech.gain.setTargetAtTime(s.speech, t, 0.05);
  }

  /** Speech volume for recorded clips (HTMLAudioElement). */
  speechVolume(): number {
    const s = this.settings;
    return s && s.sound ? s.speech : 0;
  }

  duck(on: boolean): void {
    if (!this.ctx || !this.musicDuck) return;
    this.musicDuck.gain.setTargetAtTime(on ? dbToGain(DUCK_DB) : 1, this.ctx.currentTime, 0.12);
  }

  /** Pause freezes sound with the game. */
  pause(on: boolean): void {
    this.paused = on;
    if (!this.ctx) return;
    if (on) void this.ctx.suspend().catch(() => undefined);
    else void this.ctx.resume().catch(() => undefined);
  }

  stopAll(): void {
    for (const v of this.loops.values()) v.stop(0.1);
    this.loops.clear();
    this.setMusic('off');
  }

  // ------------------------------------------------------------------ building blocks
  private out(bus: Bus, pan = 0): AudioNode | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      p.connect(bus === 'music' ? (this.musicDuck as GainNode) : this.buses[bus]);
      return p;
    }
    return bus === 'music' ? (this.musicDuck as GainNode) : this.buses[bus];
  }

  private tone(o: { bus: Bus; type: OscillatorType; f: number; f2?: number; at?: number; dur: number; gain: number; attack?: number; pan?: number; q?: number; filter?: number }): void {
    const ctx = this.ctx;
    const dest = this.out(o.bus, o.pan);
    if (!ctx || !dest) return;
    const t = ctx.currentTime + (o.at ?? 0);
    const osc = ctx.createOscillator();
    osc.type = o.type;
    osc.frequency.setValueAtTime(o.f, t);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f2), t + o.dur);
    const g = ctx.createGain();
    const a = o.attack ?? 0.005;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    let node: AudioNode = osc;
    if (o.filter) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.filter;
      f.Q.value = o.q ?? 0.7;
      osc.connect(f);
      node = f;
    }
    node.connect(g).connect(dest);
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
  }

  private noise(o: { bus: Bus; at?: number; dur: number; gain: number; type?: BiquadFilterType; f: number; f2?: number; q?: number; attack?: number; pan?: number }): void {
    const ctx = this.ctx;
    const dest = this.out(o.bus, o.pan);
    if (!ctx || !dest || !this.noiseBuf) return;
    const t = ctx.currentTime + (o.at ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.type ?? 'bandpass';
    f.frequency.setValueAtTime(o.f, t);
    if (o.f2) f.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
    f.Q.value = o.q ?? 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + (o.attack ?? 0.01));
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + o.dur + 0.05);
  }

  // ------------------------------------------------------------------ one-shot cues
  play(name: string, opts: { pan?: number; gain?: number; rate?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx || this.paused) return;
    const now = performance.now();
    if (now - (this.last.get(name) ?? -1e9) < 80) return; // never stack the same cue
    this.last.set(name, now);
    const pan = opts.pan ?? 0, k = opts.gain ?? 1;
    switch (name) {
      case 'key': this.noise({ bus: 'effects', dur: 0.04, gain: 0.18 * k, f: 1800, q: 2, pan }); this.tone({ bus: 'effects', type: 'sine', f: 190, dur: 0.05, gain: 0.08 * k }); break;
      case 'keyErase': this.noise({ bus: 'effects', dur: 0.05, gain: 0.14 * k, f: 1200, q: 2 }); break;
      case 'uiTap': this.tone({ bus: 'effects', type: 'sine', f: 660, dur: 0.06, gain: 0.06 * k }); break;
      case 'spoolWind': this.noise({ bus: 'effects', dur: 0.32, gain: 0.12 * k, f: 900, f2: 2400, q: 6, pan }); this.tone({ bus: 'effects', type: 'triangle', f: 140, f2: 260, dur: 0.3, gain: 0.05 * k }); break;
      case 'pinLock': this.tone({ bus: 'effects', type: 'square', f: 1400, dur: 0.03, gain: 0.05 * k, filter: 3000 }); this.noise({ bus: 'effects', at: 0.01, dur: 0.06, gain: 0.2 * k, f: 3200, q: 4 }); break;
      case 'airRelease': this.noise({ bus: 'effects', dur: 0.28, gain: 0.3 * k, type: 'highpass', f: 1500, f2: 600, pan }); this.tone({ bus: 'effects', type: 'sine', f: 90, f2: 50, dur: 0.18, gain: 0.12 * k }); break;
      case 'reelTick': this.noise({ bus: 'effects', dur: 0.018, gain: 0.12 * k, f: 4200, q: 6, pan }); break;
      case 'latchClick':
        this.noise({ bus: 'effects', dur: 0.05, gain: 0.35 * k, f: 3600, q: 5, pan });
        this.tone({ bus: 'effects', type: 'triangle', f: 2200, dur: 0.12, gain: 0.07 * k, pan });
        this.tone({ bus: 'effects', type: 'triangle', f: 1650, at: 0.07, dur: 0.1, gain: 0.04 * k, pan }); // the brief bounce
        break;
      case 'harnessClick': this.noise({ bus: 'effects', dur: 0.03, gain: 0.22 * k, f: 2600, q: 4, pan }); this.noise({ bus: 'effects', at: 0.05, dur: 0.03, gain: 0.16 * k, f: 3000, q: 4, pan }); break;
      case 'brake': this.noise({ bus: 'effects', dur: 0.45, gain: 0.16 * k, f: 2600, f2: 1200, q: 3, pan }); break;
      case 'boot': this.noise({ bus: 'effects', dur: 0.09, gain: 0.22 * k, type: 'lowpass', f: 500, pan }); this.tone({ bus: 'effects', type: 'sine', f: 85, f2: 55, dur: 0.1, gain: 0.12 * k, pan }); break;
      case 'joinNote': this.tone({ bus: 'music', type: 'sine', f: 659.25, dur: 0.9, gain: 0.12 * k, attack: 0.01 }); this.tone({ bus: 'music', type: 'sine', f: 987.77, at: 0.08, dur: 0.8, gain: 0.06 * k }); break;
      case 'returnCadence': [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone({ bus: 'music', type: 'triangle', f, at: i * 0.14, dur: 1.3 - i * 0.1, gain: 0.08 * k, filter: 2600 })); break;
      case 'emptyTicks': this.noise({ bus: 'effects', dur: 0.03, gain: 0.2 * k, f: 1500, q: 3 }); this.noise({ bus: 'effects', at: 0.16, dur: 0.03, gain: 0.18 * k, f: 1400, q: 3 }); break;
      case 'shortStop': this.tone({ bus: 'effects', type: 'triangle', f: 320, f2: 180, dur: 0.25, gain: 0.08 * k }); this.noise({ bus: 'effects', dur: 0.2, gain: 0.1 * k, f: 700, q: 2 }); break;
      case 'slackSplash': this.noise({ bus: 'effects', dur: 0.7, gain: 0.25 * k, type: 'lowpass', f: 1800, f2: 400, attack: 0.02, pan }); this.noise({ bus: 'effects', at: 0.05, dur: 0.4, gain: 0.08 * k, f: 4000, q: 1, pan }); break;
      case 'failMech': this.tone({ bus: 'effects', type: 'square', f: 140, dur: 0.12, gain: 0.03 * k, filter: 700 }); this.noise({ bus: 'effects', at: 0.03, dur: 0.12, gain: 0.08 * k, f: 900, q: 3 }); break;
      case 'tideRush': this.noise({ bus: 'ambience', dur: 2.2, gain: 0.34 * k, type: 'lowpass', f: 300, f2: 1400, attack: 0.6, pan }); break;
      case 'tidePulse': this.tone({ bus: 'effects', type: 'sine', f: 440, dur: 0.16, gain: 0.08 * k }); this.tone({ bus: 'effects', type: 'sine', f: 440, at: 0.22, dur: 0.16, gain: 0.08 * k }); break;
      case 'gateShut': this.tone({ bus: 'effects', type: 'triangle', f: 110, f2: 70, dur: 0.5, gain: 0.14 * k }); this.noise({ bus: 'effects', dur: 0.3, gain: 0.15 * k, type: 'lowpass', f: 600 }); break;
      case 'fabricSnap': this.noise({ bus: 'effects', dur: 0.16, gain: 0.45 * k, f: 900, q: 0.8, attack: 0.003, pan }); this.noise({ bus: 'effects', at: 0.03, dur: 0.35, gain: 0.12 * k, type: 'lowpass', f: 500 }); break;
      case 'sandScuff': this.noise({ bus: 'effects', dur: 0.22, gain: 0.18 * k, f: 2400, q: 0.8, attack: 0.02, pan }); break;
      case 'doorOpen': this.noise({ bus: 'effects', dur: 0.5, gain: 0.16 * k, f: 500, f2: 900, q: 2 }); this.tone({ bus: 'effects', type: 'sawtooth', f: 70, dur: 0.3, gain: 0.03 * k, filter: 400 }); break;
      case 'radioChirp': this.tone({ bus: 'speech', type: 'square', f: 1800, f2: 1200, dur: 0.08, gain: 0.04 * k, filter: 3000 }); this.noise({ bus: 'speech', at: 0.08, dur: 0.12, gain: 0.05 * k, f: 2500, q: 2 }); break;
      case 'beacon': this.tone({ bus: 'music', type: 'sine', f: 783.99 * (opts.rate ?? 1), dur: 1.4, gain: 0.07 * k, attack: 0.05 }); break;
      case 'resolution': [261.63, 329.63, 392, 523.25, 659.25].forEach((f, i) => this.tone({ bus: 'music', type: 'triangle', f, at: i * 0.09, dur: 3.2, gain: 0.07 * k, attack: 0.05, filter: 2200 })); this.tone({ bus: 'music', type: 'sine', f: 130.81, dur: 3.6, gain: 0.1 * k, attack: 0.2 }); break;
      case 'splashRing': this.noise({ bus: 'effects', dur: 0.4, gain: 0.12 * k, type: 'lowpass', f: 1200, f2: 300, pan }); break;
      // comic feedback: a springy boing, a sad trombone, a cartoon pop
      case 'boing': this.tone({ bus: 'effects', type: 'sine', f: 150, f2: 520, dur: 0.18, gain: 0.12 * k }); this.tone({ bus: 'effects', type: 'sine', f: 520, f2: 210, at: 0.16, dur: 0.32, gain: 0.1 * k }); break;
      case 'wahWah': [392, 370, 349.23, 311.13].forEach((f, i) => this.tone({ bus: 'effects', type: 'sawtooth', f, f2: i === 3 ? 277 : f * 0.985, at: i * 0.28, dur: i === 3 ? 0.75 : 0.26, gain: 0.045 * k, attack: 0.03, filter: 1400 })); break;
      case 'pop': this.tone({ bus: 'effects', type: 'sine', f: 600, f2: 1300, dur: 0.07, gain: 0.08 * k }); this.noise({ bus: 'effects', dur: 0.05, gain: 0.08 * k, f: 3000, q: 1.5 }); break;
      case 'reveal': this.tone({ bus: 'effects', type: 'sine', f: 880, dur: 0.25, gain: 0.05 * k }); break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ loops
  loop(name: string, on: boolean, p: { gain?: number; rate?: number; pan?: number } = {}): void {
    const existing = this.loops.get(name);
    if (!on) { existing?.stop(0.35); this.loops.delete(name); return; }
    if (existing) { existing.set(p); return; }
    const v = this.makeLoop(name);
    if (!v) return;
    v.set(p);
    this.loops.set(name, v);
  }

  private makeLoop(name: string): LoopVoice | null {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuf) return null;
    const bus: Bus = name === 'sea' || name === 'wind' ? 'ambience' : 'effects';
    const g = ctx.createGain();
    g.gain.value = 0.0001;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) pan.connect(this.buses[bus]);
    g.connect(pan ?? this.buses[bus]);
    const nodes: AudioScheduledSourceNode[] = [];
    let setRate: (r: number) => void = () => undefined;
    let base = 0.1;
    if (name === 'engine') {
      base = 0.12;
      const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
      o1.type = 'sawtooth'; o2.type = 'sawtooth';
      o1.frequency.value = 62; o2.frequency.value = 63.4;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true;
      const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 220; nf.Q.value = 0.8;
      const ng = ctx.createGain(); ng.gain.value = 0.5;
      o1.connect(lp); o2.connect(lp); lp.connect(g); n.connect(nf).connect(ng).connect(g);
      nodes.push(o1, o2, n);
      setRate = (r) => { o1.frequency.setTargetAtTime(62 * r, ctx.currentTime, 0.2); o2.frequency.setTargetAtTime(63.4 * r, ctx.currentTime, 0.2); };
    } else if (name === 'wind' || name === 'sea' || name === 'rush') {
      base = name === 'sea' ? 0.18 : name === 'wind' ? 0.16 : 0.1;
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = name === 'sea' ? 'lowpass' : 'bandpass';
      f.frequency.value = name === 'sea' ? 600 : name === 'wind' ? 900 : 1600;
      f.Q.value = name === 'sea' ? 0.5 : 0.6;
      const lfo = ctx.createOscillator(); lfo.frequency.value = name === 'sea' ? 0.11 : 0.23;
      const lg = ctx.createGain(); lg.gain.value = name === 'sea' ? 250 : 300;
      lfo.connect(lg).connect(f.frequency);
      n.connect(f).connect(g);
      nodes.push(n, lfo);
      setRate = (r) => f.frequency.setTargetAtTime((name === 'rush' ? 900 : 700) + 900 * r, ctx.currentTime, 0.1);
    } else if (name === 'pulley') {
      base = 0.07;
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 180;
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 3;
      const ng = ctx.createGain(); ng.gain.value = 0.7;
      o.connect(g); n.connect(f).connect(ng).connect(g);
      nodes.push(o, n);
      // The rolling tone follows wheel speed (rate = metres per second / 10).
      setRate = (r) => { o.frequency.setTargetAtTime(120 + 260 * r, ctx.currentTime, 0.05); f.frequency.setTargetAtTime(900 + 1800 * r, ctx.currentTime, 0.05); };
    } else return null;
    for (const nd of nodes) nd.start();
    return {
      set: (p) => {
        if (p.gain !== undefined) g.gain.setTargetAtTime(Math.max(0.0001, base * p.gain), ctx.currentTime, 0.08);
        if (p.rate !== undefined) setRate(p.rate);
        if (p.pan !== undefined && pan) pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, p.pan)), ctx.currentTime, 0.05);
      },
      stop: (fade) => {
        g.gain.setTargetAtTime(0.0001, ctx.currentTime, Math.max(0.01, fade / 3));
        for (const nd of nodes) { try { nd.stop(ctx.currentTime + fade + 0.1); } catch { /* already stopped */ } }
      },
    };
  }

  // ------------------------------------------------------------------ score (lookahead scheduler)
  setMusic(mode: MusicMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.ctx) this.nextBeat = this.ctx.currentTime + 0.1;
  }

  /** Called each frame: schedules notes a little ahead of time. */
  tick(): void {
    const ctx = this.ctx;
    if (!ctx || this.paused || this.mode === 'off' || ctx.state !== 'running') return;
    const bpm = this.mode === 'calc' ? 86 : this.mode === 'finale' ? 94 : 90;
    const spb = 60 / bpm / 2; // eighth notes
    if (this.nextBeat < ctx.currentTime) this.nextBeat = ctx.currentTime + 0.05;
    while (this.nextBeat < ctx.currentTime + 0.25) {
      this.scheduleStep(this.beat, this.nextBeat - ctx.currentTime);
      this.beat = (this.beat + 1) % 64;
      this.nextBeat += spb;
    }
  }

  private scheduleStep(step: number, at: number): void {
    // D major pentatonic-ish progression: D - Bm - G - A over 64 eighths.
    const chords = [[146.83, 220, 293.66], [123.47, 185, 246.94], [98, 146.83, 196], [110, 164.81, 220]];
    const melody = [587.33, 659.25, 739.99, 880, 987.77, 880, 739.99, 659.25];
    const bar = Math.floor(step / 16);
    const c = chords[bar % 4];
    const inBar = step % 16;
    if (inBar === 0) {
      // Low sustained pad.
      for (const f of c) this.tone({ bus: 'music', type: 'sine', f: f / 2, at, dur: 3.8, gain: 0.035, attack: 0.6 });
    }
    if (this.mode === 'calc') {
      // Thin: water and a sparse pulse during calculation.
      if (inBar % 8 === 0) this.tone({ bus: 'music', type: 'sine', f: c[0], at, dur: 0.5, gain: 0.03 });
      return;
    }
    // Plucked strings on the off-beats, soft mallets carrying the line.
    if (inBar % 4 === 2) this.tone({ bus: 'music', type: 'triangle', f: c[1] * 2, at, dur: 0.35, gain: 0.03, filter: 1800 });
    const pattern = [0, -1, 3, -1, 5, -1, 4, 2, -1, 6, -1, 4, 3, -1, 1, -1];
    const n = pattern[inBar];
    if (n >= 0 && (this.mode !== 'title' || inBar % 2 === 0)) {
      const f = melody[(n + bar) % melody.length];
      this.tone({ bus: 'music', type: 'sine', f, at, dur: 0.6, gain: 0.04, attack: 0.004 });
      this.tone({ bus: 'music', type: 'sine', f: f * 4.0, at, dur: 0.12, gain: 0.006, attack: 0.002 }); // mallet strike
    }
  }
}
