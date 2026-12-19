#!/usr/bin/env node
// Size report for the built game: disk size per file and per type, plus the transfer size a server with gzip
// would send for text files (images, fonts and audio are already compressed, so they count as-is).
// Usage: node tools/size-report.mjs dist   → prints a table and writes docs/qa/size-report.json

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.argv[2] || 'dist';
const TEXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const rows = [];
for (const file of walk(root)) {
  const ext = extname(file).toLowerCase() || '(none)';
  const bytes = statSync(file).size;
  const transfer = TEXT.has(ext) ? gzipSync(readFileSync(file), { level: 9 }).length : bytes;
  rows.push({ file: relative(root, file), ext, bytes, transfer });
}
rows.sort((a, b) => b.bytes - a.bytes);

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const byExt = {};
for (const r of rows) {
  const e = (byExt[r.ext] ??= { files: 0, bytes: 0, transfer: 0 });
  e.files++; e.bytes += r.bytes; e.transfer += r.transfer;
}
const total = rows.reduce((a, r) => ({ bytes: a.bytes + r.bytes, transfer: a.transfer + r.transfer }), { bytes: 0, transfer: 0 });
// The data-URI sprite script is only fetched when the game is opened from disk (file://), never over http.
const fileOnly = rows.filter((r) => r.file.endsWith('crew-sprites.js'));
const web = { bytes: total.bytes - fileOnly.reduce((a, r) => a + r.bytes, 0), transfer: total.transfer - fileOnly.reduce((a, r) => a + r.transfer, 0) };

console.log('Largest files');
for (const r of rows.slice(0, 12)) console.log(`  ${r.file.padEnd(52)} ${kb(r.bytes).padStart(10)} disk ${kb(r.transfer).padStart(10)} transfer`);
console.log('By type');
for (const [ext, e] of Object.entries(byExt).sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`  ${ext.padEnd(8)} ${String(e.files).padStart(3)} files ${kb(e.bytes).padStart(10)} disk ${kb(e.transfer).padStart(10)} transfer`);
console.log(`Total on disk ${kb(total.bytes)} (${rows.length} files)`);
console.log(`Played over http: ${kb(web.transfer)} transferred with gzip (${kb(web.bytes)} on disk; the file:// sprite script is not loaded)`);

mkdirSync('docs/qa', { recursive: true });
writeFileSync('docs/qa/size-report.json', JSON.stringify({ root, generated: new Date().toISOString(), total, web, byExt, files: rows }, null, 2) + '\n');
