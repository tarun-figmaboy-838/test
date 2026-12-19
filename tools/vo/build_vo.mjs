// Records the game's voice-over with Kokoro-82M (open-source, Apache-2.0), running locally on this computer.
//
//   cd tools/vo && npm install          (once: kokoro-js; the model downloads once into node_modules)
//   node tools/vo/build_vo.mjs          (only lines whose words or voice changed)
//   node tools/vo/build_vo.mjs --all    (every line again)
//   node tools/vo/build_vo.mjs voGo     (just these keys)
//
// For every line in tools/vo/cast.json it speaks the English text from locales/locales.json (or the cast's `say`
// wording) in that speaker's voice, levels it, encodes AAC with macOS afconvert into assets/VO/en/<key>.m4a, and
// writes how long it lasts and when each caption word starts to tools/vo/timings.en.json. Then
// tools/i18n/build_locales.py copies those timings into locales/voice.js, so captions and cinematics keep time with
// the voice. This is a build step: the game never needs it, the network or the model to play.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const OUT = join(ROOT, 'assets/VO/en');
const TIMINGS = join(HERE, 'timings.en.json');
const cast = JSON.parse(readFileSync(join(HERE, 'cast.json'), 'utf8'));
const en = JSON.parse(readFileSync(join(ROOT, 'locales/locales.json'), 'utf8')).en;
const timings = existsSync(TIMINGS) ? JSON.parse(readFileSync(TIMINGS, 'utf8')) : {};

const args = process.argv.slice(2);
const all = args.includes('--all');
const only = args.filter((a) => !a.startsWith('--'));

const jobs = [];
for (const [key, spec] of Object.entries(cast.lines)) {
  if (only.length && !only.includes(key)) continue;
  const s = typeof spec === 'string' ? { speaker: spec } : spec;
  const caption = en[key];
  if (typeof caption !== 'string') throw new Error(`cast line ${key} has no English text in locales.json`);
  const voice = cast.speakers[s.speaker];
  if (!voice) throw new Error(`cast line ${key}: unknown speaker ${s.speaker}`);
  const spoken = s.say ?? caption;
  const speed = s.speed ?? cast.speed ?? 1;
  const hash = createHash('md5').update(JSON.stringify([cast.model, cast.dtype, voice, speed, spoken, caption])).digest('hex').slice(0, 10);
  const file = join(OUT, `${key}.m4a`);
  if (!all && !only.length && timings[key]?.hash === hash && existsSync(file)) continue;
  jobs.push({ key, voice, spoken, caption, speed, hash, file });
}
if (!jobs.length) { console.log('VO: every line is up to date.'); process.exit(0); }

const require = createRequire(join(HERE, 'package.json'));
const { KokoroTTS } = await import(require.resolve('kokoro-js'));
console.log(`VO: loading ${cast.model} (${cast.dtype}) …`);
const tts = await KokoroTTS.from_pretrained(cast.model, { dtype: cast.dtype, device: 'cpu' });
mkdirSync(OUT, { recursive: true });
const tmp = join(tmpdir(), `llr-vo-${process.pid}`);
mkdirSync(tmp, { recursive: true });

for (const j of jobs) {
  const audio = await tts.generate(j.spoken, { voice: j.voice, speed: j.speed });
  const sr = audio.sampling_rate;
  let pcm = Float32Array.from(audio.audio);
  pcm = trim(pcm, sr);
  pcm = level(pcm);
  const wav = join(tmp, `${j.key}.wav`);
  writeFileSync(wav, wavBytes(pcm, sr));
  // AAC-LC in an MP4 audio container: the one format every target browser decodes.
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '48000', '-q', '127', wav, j.file]);
  const seconds = +(pcm.length / sr).toFixed(3);
  const words = wordStarts(pcm, sr, j.caption);
  timings[j.key] = { seconds, words, hash: j.hash, voice: j.voice };
  console.log(`  ${j.key.padEnd(16)} ${j.voice.padEnd(11)} ${seconds.toFixed(2)} s  “${j.caption}”`);
}
rmSync(tmp, { recursive: true, force: true });
const sorted = Object.fromEntries(Object.keys(timings).sort().map((k) => [k, timings[k]]));
writeFileSync(TIMINGS, JSON.stringify(sorted, null, 1) + '\n');
console.log(`VO: ${jobs.length} line(s) recorded into assets/VO/en/. Now run: npm run locales`);

// ---------------------------------------------------------------- audio helpers
/** Keep 60 ms before the first sound and 120 ms after the last. */
function trim(x, sr) {
  const thr = 0.01;
  let a = 0, b = x.length - 1;
  while (a < x.length && Math.abs(x[a]) < thr) a++;
  while (b > a && Math.abs(x[b]) < thr) b--;
  a = Math.max(0, a - Math.round(0.06 * sr));
  b = Math.min(x.length - 1, b + Math.round(0.12 * sr));
  const out = x.slice(a, b + 1);
  // 5 ms fades so a cut never clicks
  const f = Math.round(0.005 * sr);
  for (let i = 0; i < f && i < out.length; i++) { out[i] *= i / f; out[out.length - 1 - i] *= i / f; }
  return out;
}

/** Same loudness for every voice: speech RMS to about -19 dBFS, peaks held under -1.5 dBFS. */
function level(x) {
  let sum = 0, n = 0, peak = 0;
  for (const v of x) { const a = Math.abs(v); if (a > 0.02) { sum += v * v; n++; } peak = Math.max(peak, a); }
  const rms = Math.sqrt(sum / Math.max(1, n));
  let g = 0.112 / Math.max(1e-4, rms);
  g = Math.min(g, 0.84 / Math.max(1e-4, peak));
  return x.map((v) => v * g);
}

function wavBytes(x, sr) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}

/**
 * When each caption word starts (seconds), for the caption's word-by-word highlight. Kokoro gives no timestamps, so
 * the pauses are found in the audio (10 ms frames, quiet runs of 110 ms or more) and matched to the caption's
 * punctuation; inside each phrase the words share its time by length.
 */
function wordStarts(x, sr, caption) {
  const words = caption.trim().split(/\s+/);
  const hop = Math.round(0.01 * sr);
  const rms = [];
  for (let i = 0; i + hop <= x.length; i += hop) {
    let s = 0;
    for (let k = i; k < i + hop; k++) s += x[k] * x[k];
    rms.push(Math.sqrt(s / hop));
  }
  const loud = Math.max(...rms);
  const on = rms.map((v) => v > loud * 0.06);
  const first = on.indexOf(true), last = on.lastIndexOf(true);
  if (first < 0) return words.map(() => 0);
  // quiet runs inside the speech
  const gaps = [];
  for (let i = first; i <= last; i++) {
    if (on[i]) continue;
    let j = i;
    while (j <= last && !on[j]) j++;
    if (j - i >= 11) gaps.push({ a: i, b: j, len: j - i });
    i = j;
  }
  // phrases end at punctuation
  const phrases = [[]];
  words.forEach((w, k) => {
    phrases[phrases.length - 1].push(k);
    if (/[,.!?:;…—]$/.test(w) && k < words.length - 1) phrases.push([]);
  });
  let bounds;
  if (gaps.length >= phrases.length - 1 && phrases.length > 1) {
    const pick = gaps.slice().sort((p, q) => q.len - p.len).slice(0, phrases.length - 1).sort((p, q) => p.a - q.a);
    bounds = [[first, pick[0].a]];
    for (let k = 0; k < pick.length; k++) bounds.push([pick[k].b, k + 1 < pick.length ? pick[k + 1].a : last + 1]);
  } else {
    // no clear pauses: split the speech by phrase length
    const tot = phrases.reduce((s, p) => s + p.reduce((t, k) => t + words[k].length + 1, 0), 0);
    let at = first;
    bounds = phrases.map((p) => {
      const len = ((last + 1 - first) * p.reduce((t, k) => t + words[k].length + 1, 0)) / tot;
      const r = [at, at + len];
      at += len;
      return r;
    });
  }
  const starts = new Array(words.length).fill(0);
  phrases.forEach((p, i) => {
    const [a, b] = bounds[i];
    const tot = p.reduce((t, k) => t + weight(words[k]), 0);
    let at = a;
    for (const k of p) {
      starts[k] = +((at * hop) / sr).toFixed(2);
      at += ((b - a) * weight(words[k])) / tot;
    }
  });
  return starts;
}

/** Rough spoken length of a word: letters, digits said as words, a little for every word. */
function weight(w) {
  const core = w.replace(/[^\p{L}\p{N}'+=]/gu, '');
  const digits = (core.match(/\d/g) || []).length;
  return 1.5 + core.length + digits * 3 + (/[+=]/.test(core) ? 3 : 0);
}
