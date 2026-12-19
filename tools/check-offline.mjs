#!/usr/bin/env node
// Offline check for the built game: fails if any shipped file could reach the network at runtime.
// Usage: node tools/check-offline.mjs dist
//
// It flags absolute http(s) or protocol-relative URLs in HTML, CSS, JS, JSON and SVG, plus CSS @import, remote
// fonts and script or link tags that point off-site. XML namespace identifiers (w3.org/2000/svg and friends) are
// names, not requests, so they are allowed. Bundled library comments are stripped by the minifier, so anything
// left is real code or data.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const root = process.argv[2] || 'dist';
const TEXT = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.webmanifest']);
const ALLOWED = [
  /^https?:\/\/www\.w3\.org\/(2000\/svg|1999\/xhtml|1999\/xlink|XML\/1998\/namespace|2000\/xmlns\/?|1998\/Math\/MathML)/,
];
const URL_RE = /(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)<>]*/gi;
const SUSPECT = [
  { re: /@import\s+url\(\s*['"]?(?:https?:)?\/\//gi, what: 'CSS @import of a remote file' },
  { re: /<(?:script|link|img|iframe|audio|video|source)[^>]+(?:src|href)\s*=\s*['"](?:https?:)?\/\//gi, what: 'tag loading a remote file' },
  { re: /navigator\.sendBeacon\s*\(/g, what: 'sendBeacon (telemetry)' },
  { re: /new\s+WebSocket\s*\(/g, what: 'WebSocket' },
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

let problems = 0;
let files = 0;
for (const file of walk(root)) {
  if (!TEXT.has(extname(file).toLowerCase())) continue;
  // Font licence texts ship beside the fonts (the OFL requires it); the game never loads them.
  if (/(^|\/)OFL[^/]*\.txt$/i.test(file)) continue;
  files++;
  const text = readFileSync(file, 'utf8');
  const rel = relative(root, file);
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0];
    // "//" inside regular code (comments are minified away; a//b is rare) must still look like a host to count.
    if (!/^(https?:)?\/\/[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(url)) continue;
    if (url.startsWith('//') && !/^\/\/[a-z0-9-]+\.[a-z]{2,}\//i.test(url)) continue;
    if (ALLOWED.some((re) => re.test(url))) continue;
    problems++;
    const at = Math.max(0, m.index - 60);
    console.error(`✗ ${rel}: external URL ${url}\n    …${text.slice(at, m.index + url.length + 40).replace(/\s+/g, ' ')}…`);
  }
  for (const s of SUSPECT) {
    for (const m of text.matchAll(s.re)) {
      problems++;
      console.error(`✗ ${rel}: ${s.what}: ${m[0].slice(0, 80)}`);
    }
  }
}

if (problems) {
  console.error(`\nOffline check FAILED: ${problems} external reference(s) in ${files} text files under ${root}/.`);
  process.exit(1);
}
console.log(`Offline check passed: ${files} text files under ${root}/ reference no external host.`);
