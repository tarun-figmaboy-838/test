// =====================================================================
// I18N - every word the mission shows, by key, in the player's language (locales/locales.json).
// Loaded by every page (index.html and the three parts in parts/) right after locales/locales.js and before
// any other script that shows text:
//   <script src="locales/locales.js"></script> <script src="js/i18n.js"></script>     (../ from a part)
//
// The language: ?lan=<code> on the page's address (?lang= works too), e.g. index.html?lan=hi; the shell passes
// it on to its parts. A language not in locales.json plays in its defaultLanguage (English, the only one so far).
//
//   T(key, vars)          the text in the player's language; {name} placeholders filled from vars. A key missing
//                         in that language falls back to English; a key missing everywhere shows the key itself
//                         (leave it visible and fix the JSON).
//   data-i18n="key"       (HTML) the element's text; data-i18n-aria-label / -title / -alt the attribute; vars as
//                         JSON in data-i18n-vars. Applied as the page is parsed (I18n.applyStatic).
//   I18n.source(key)      the English, as written.
//   I18n.tr(english)      English a part holds (a line it says, a label, an answer) in the player's language;
//                         English that is not a key (34°, ∠1, x) comes back as it is.
//   I18n.keyOf(english)   the key of a line a part holds in English.
//
// Why the lesson and the game keep their English: both find a line's recording by its English text, and the
// lesson's figures keep time with English words in the narration (c.cue('vertex')). So their data stays as it
// was written, every line of it is in locales.json under a key, and only what the screen shows goes through
// I18n.tr. In English every one of these returns exactly what it was given, so nothing changes there.
//
// Voice-over, by key (the same key as the text; one key is one spoken line):
//   I18n.voice(key)       the clip's address, or '' if the line has no recording in the player's language
//   I18n.voiceClip(key)   { key, url, seconds, words (the time each shown word starts, s) }, or null
//   I18n.say(key)         plays it (returns the Audio, or null)
// The clips are in assets/VO/<lang>/ and listed in locales/voice.js (window.I18N_VOICE, made by
// tools/i18n/build_locales.py from the parts' manifests). English is AAC (.m4a): the one format every browser
// decodes, Safari included.
//
// Opened from disk (file://) the browser will not fetch locales.json, so the pages load locales/locales.js, made
// from it. After every edit of locales/locales.json run:  python3 tools/i18n/build_locales.py
// =====================================================================
(function () {
  'use strict';
  var SOURCE = 'en'; // the language the parts' own data, voice-over and cues are in
  var DATA = window.I18N_DATA || null;
  var me = document.currentScript;
  var here = (me && me.src) || location.href;

  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { params = null; }
  var asked = params ? (params.get('lan') || params.get('lang') || '') : '';

  var lang = SOURCE, cur = {}, en = {};
  var exact = new Map(), looseIdx = new Map();
  var warned = {};
  function warnOnce(kind, key) {
    if (warned[kind + key]) return;
    warned[kind + key] = 1;
    try { console.warn('[i18n] ' + (kind === 'missing' ? 'no text for key "' + key + '" in locales.json' : '"' + key + '" has no ' + lang + ' text yet: English shown')); } catch (e) { /* no console */ }
  }
  // a line's English as a part may hold it: one space for each run of spaces and breaks, ... for … and ' for ’
  function loose(s) { return String(s).replace(/…/g, '...').replace(/’/g, "'").replace(/\s+/g, ' ').trim().toLowerCase(); }
  // the language asked for, if locales.json has it (hi-IN -> hi), else the default
  function pick(code) {
    if (!DATA) return SOURCE;
    var langs = Object.keys(DATA).filter(function (k) { return DATA[k] && typeof DATA[k] === 'object' && !Array.isArray(DATA[k]) && k !== 'languageLabels'; });
    var want = String(code || '').trim().toLowerCase();
    if (want && langs.indexOf(want) < 0 && langs.indexOf(want.split(/[-_]/)[0]) >= 0) want = want.split(/[-_]/)[0];
    if (want && langs.indexOf(want) >= 0) return want;
    var def = DATA.defaultLanguage && langs.indexOf(DATA.defaultLanguage) >= 0 ? DATA.defaultLanguage : SOURCE;
    if (want) { try { console.info('[i18n] no "' + want + '" in locales.json: playing in ' + def); } catch (e) { /* no console */ } }
    return def;
  }
  function index() {
    lang = pick(asked);
    en = (DATA && DATA[SOURCE]) || {};
    cur = (DATA && DATA[lang]) || en;
    exact = new Map(); looseIdx = new Map();
    var add = function (v, k) {
      if (typeof v !== 'string' || !v) return;
      if (!exact.has(v)) exact.set(v, k);
      var l = loose(v);
      if (!looseIdx.has(l)) looseIdx.set(l, k);
    };
    Object.keys(en).forEach(function (k) {
      var v = en[k];
      if (Array.isArray(v)) v.forEach(function (item, i) { add(item, k + '.' + i); });
      else add(v, k);
    });
    try { document.documentElement.lang = lang === 'od' ? 'or' : lang; } catch (e) { /* no document */ }
  }

  // a key's value in one language's table: 'key', or 'key.0' for an item of a list
  function look(table, key) {
    if (!table) return undefined;
    if (Object.prototype.hasOwnProperty.call(table, key)) return table[key];
    var dot = key.lastIndexOf('.');
    if (dot > 0) {
      var list = table[key.slice(0, dot)], i = key.slice(dot + 1);
      if (Array.isArray(list) && /^\d+$/.test(i)) return list[+i];
    }
    return undefined;
  }
  function fill(s, vars) {
    if (!vars || typeof s !== 'string') return s;
    return s.replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m; });
  }
  function t(key, vars) {
    key = String(key);
    var s = look(cur, key);
    if (s === undefined && cur !== en) { s = look(en, key); if (s !== undefined) warnOnce('fallback', key); }
    if (s === undefined) { warnOnce('missing', key); return key; }
    return fill(s, vars);
  }
  function source(key, vars) {
    var s = look(en, String(key));
    if (s === undefined) { warnOnce('missing', key); return String(key); }
    return fill(s, vars);
  }
  function keyOf(english) {
    if (english == null) return undefined;
    return exact.get(String(english)) || looseIdx.get(loose(english));
  }
  function tr(text) {
    if (lang === SOURCE || typeof text !== 'string' || !text) return text;
    var k = exact.get(text);
    return k ? t(k) : text;
  }

  // the page's own words (data-i18n, data-i18n-aria-label, -title, -alt; vars in data-i18n-vars)
  var ATTRS = ['aria-label', 'title', 'alt'];
  function applyStatic(root) {
    if (!DATA || typeof document === 'undefined') return;
    root = root || document;
    var sel = '[data-i18n]' + ATTRS.map(function (a) { return ',[data-i18n-' + a + ']'; }).join('');
    var els = Array.prototype.slice.call(root.querySelectorAll(sel));
    if (root.matches && root.matches(sel)) els.unshift(root);
    els.forEach(function (el) {
      var vars = null;
      var raw = el.getAttribute('data-i18n-vars');
      if (raw) { try { vars = JSON.parse(raw); } catch (e) { vars = null; } }
      var key = el.getAttribute('data-i18n');
      if (key) el.textContent = String(t(key, vars));
      ATTRS.forEach(function (a) {
        var k = el.getAttribute('data-i18n-' + a);
        if (k) el.setAttribute(a, String(t(k, vars)));
      });
    });
  }

  // voice-over by key in the player's language: locales/voice.js lists every clip
  //   window.I18N_VOICE = { en: { dir: 'assets/VO/en/', clips: { key: [file, seconds, [word starts]] } } }
  function recorded() {
    var all = typeof window !== 'undefined' && window.I18N_VOICE;
    var v = all && all[lang];
    return v && v.clips ? v : null;
  }
  function voiceClip(key) {
    var v = recorded(), c = v && key != null && Object.prototype.hasOwnProperty.call(v.clips, key) ? v.clips[key] : null;
    if (!c) return null;
    return { key: String(key), url: new URL('../' + v.dir + c[0], here).href, seconds: c[1] || 0, words: c[2] || null }; // (the repository's root: js/../)
  }
  function voice(key) { var c = voiceClip(key); return c ? c.url : ''; }
  function say(key) {
    var url = voice(key);
    if (!url) return null;
    try { var a = new Audio(url); var p = a.play(); if (p && p.catch) p.catch(function () { /* no sound yet */ }); return a; } catch (e) { return null; }
  }
  // the words are loaded with the page (locales/locales.js); without it, locales.json is fetched first
  function load(cb) {
    var done = function () { if (typeof cb === 'function') cb(); };
    if (DATA || typeof fetch !== 'function') { done(); return; }
    fetch(new URL('../locales/locales.json', here).href).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) { DATA = d; index(); } }).catch(function () { /* stays as it is */ }).then(done);
  }

  index();
  window.I18n = {
    get lang() { return lang; },
    get languages() { return DATA && Array.isArray(DATA.supportedLanguages) ? DATA.supportedLanguages.slice() : [SOURCE]; },
    get labels() { return (DATA && DATA.languageLabels) || {}; },
    source: source, tr: tr, label: tr, keyOf: keyOf,
    t: t, has: function (key) { return look(cur, String(key)) !== undefined; },
    applyStatic: applyStatic, load: load,
    voice: voice, voiceClip: voiceClip, say: say,
    get voiced() { return !!recorded(); },
  };
  window.T = t;

  // the page's own words: what is parsed by now, and the rest once the page is parsed (before its deferred scripts run)
  applyStatic();
  if (document.readyState === 'loading') {
    var once = function () {
      if (document.readyState === 'loading') return;
      document.removeEventListener('readystatechange', once);
      document.removeEventListener('DOMContentLoaded', once);
      applyStatic();
    };
    document.addEventListener('readystatechange', once);
    document.addEventListener('DOMContentLoaded', once);
  }
})();
