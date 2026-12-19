"""Make locales/locales.js and locales/voice.js from locales/locales.json and assets/VO/.

    python3 tools/i18n/build_locales.py

locales/locales.json is the one place the game's words are written (English only, by key). The page loads
locales/locales.js, the same data as a script, so it needs no fetch and still works when opened from disk.
Run this after every edit of locales.json (npm run build runs it for you).

locales/voice.js lists every recorded line by its text key: assets/VO/<lang>/<key>.m4a (or .webm), so
I18n.voice(key) finds a clip. No clips are recorded yet: lines are captioned and play silently until a recording
with the same key is added. (Recording uses no online service from this script.)
"""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOCALES = ROOT / 'locales' / 'locales.json'
VO = ROOT / 'assets' / 'VO'
EXTS = ('.m4a', '.webm', '.mp3', '.ogg')


def main():
    data = json.loads(LOCALES.read_text(encoding='utf-8'))
    en = data.get('en', {})
    head = '// GENERATED from locales/locales.json by tools/i18n/build_locales.py - do not edit by hand\n'
    (ROOT / 'locales' / 'locales.js').write_text(
        head + 'window.I18N_DATA = ' + json.dumps(data, ensure_ascii=False, indent=1) + ';\n', encoding='utf-8')

    voice, unknown = {}, []
    for lang_dir in sorted(p for p in VO.iterdir() if p.is_dir()) if VO.is_dir() else []:
        clips = {}
        for f in sorted(lang_dir.iterdir()):
            if f.suffix.lower() not in EXTS:
                continue
            key = f.stem
            if key not in en:
                unknown.append(f.name)
                continue
            v = hashlib.md5(f.read_bytes()).hexdigest()[:8]
            clips[key] = [f'{f.name}?v={v}', 0, []]
        voice[lang_dir.name] = {'dir': f'assets/VO/{lang_dir.name}/', 'clips': clips}
    head = '// GENERATED from assets/VO/ by tools/i18n/build_locales.py - do not edit by hand\n'
    (ROOT / 'locales' / 'voice.js').write_text(
        head + 'window.I18N_VOICE = ' + json.dumps(voice, ensure_ascii=False, separators=(',', ':')) + ';\n', encoding='utf-8')
    n = sum(len(v) if isinstance(v, list) else 1 for v in en.values())
    print(f'locales.js: {n} English lines; voice.js: ' + (', '.join(f'{k}: {len(v["clips"])} clips' for k, v in voice.items()) or 'no clips'))
    if unknown:
        print('Clips with no matching key in locales.json: ' + ', '.join(unknown))


if __name__ == '__main__':
    main()
