# Last Light Rescue

An original 3D browser game about perimeter. A rescue team parachutes onto five low coral islands at sunset. The lead
rescuer works out how much rope gets everyone home, fires a rope launcher from post to post around the outside of the
island group, and the team rides pulley sliders back to the lighthouse before the tide covers each island. Three
missions: Palm Ridge (54 units), Kite Point (64) and Twin Steps (76).

The world is Three.js. The crew are 16 comic, cartoon-style characters generated with Figma AI and drawn as
camera-facing cards in the 3D scene. Each has a set of comic reactions (oops, facepalm, shrug, frantic, victory, …)
used when a shot misses, the tide wins or a mission is won. Everything runs offline: no CDN, no remote fonts, no network calls.

## Play

- **Double-click** `dist/tools/start.command` (macOS/Linux). It serves the game on 127.0.0.1 and opens your browser.
- Or run `python3 tools/serve.py` from the project root and open the address it prints.
- Or open `dist/index.html` straight from disk. The crew sprites then load from `js/data/crew-sprites.js`, because
  browsers won't upload image files into WebGL from `file://`.

The shipped game is the `dist/` folder. Copy that folder anywhere; it needs nothing else.

### Controls

| Action | Mouse / touch | Keyboard |
|---|---|---|
| Type rope length | keypad | `0`–`9` |
| Erase / clear | Erase / Clear | `Backspace` / `Delete` |
| Load rope | Load rope | `Enter` |
| Fire the next leg | Fire | `Space` |
| Look at the chart between shots | tap the minimap | — |
| Pause, settings | pause button | `Esc` |
| Skip a cutscene | Skip | — |

Settings cover sound, music, effects, ambience, speech volume, captions, reduced motion, a relaxed tide and a map view.
The map view is a 2D chart that plays the whole game without 3D. It is also offered automatically when WebGL can't start.

URL options for testing: `?map` (map view), `?nowebgl` (simulate no WebGL), `?tier=low|high` (graphics tier), `?test`
(exposes `window.__LLR` hooks for the end-to-end tests; it never exposes answers).

## Develop

Requires Node 22+ and Python 3 with Pillow and numpy (Pillow and numpy only for the sprite tool).

```sh
npm install
npm run dev          # Vite dev server at http://127.0.0.1:5173
npm test             # unit tests (route rules, controller, deadlines, choreography, sequences)
npm run test:e2e     # Playwright end-to-end runs (Chromium, Firefox, WebKit)
npm run build        # locales → typecheck → bundle → offline check → size report, into dist/
```

`npm run build` fails if any shipped file names an outside host (`tools/check-offline.mjs`). It writes the size
report to `docs/qa/size-report.json`.

### Layout

```
index.html            entry page (static boot screen, then the game bundle)
css/                  fonts.css, game.css (design system, HUD, desk, dialogs, responsive rules)
js/main.ts            boot: WebGL probe, world, controller, director
js/director.ts        orchestration: screens, sequences, captions, audio, input
js/game/              pure rules: route validation, rope model, clock, tide, scoring, save, controller FSM
js/world/             3D: environment, sea, islands, plane, canopy, sprites (crew), ropes, camera layout
js/camera/rig.ts      perspective and orthographic cameras, cuts, moves, chart-matched survey framing
js/ui/                chart (SVG), desk (keypad, cards), HUD, captions, screens, motion helpers (GSAP)
js/data/              missions.json, teaching.json, crew.json, crew-atlas.json, crew-sprites.js
locales/locales.json  every English string, by key (locales.js / voice.js are generated)
assets/               fonts/, images/ (sprites/), VO/ (recorded lines go here by key)
art/figma/raw/        Figma AI sprite sheets per character (source art, not shipped)
tools/                serve.py, start.command, sprites/build_atlas.py, i18n/build_locales.py, checks
tests/                unit/ (Vitest) and e2e/ (Playwright)
```

## Change a deadline

Deadlines live in `js/data/missions.json`, one array per mission, in seconds of active play: five islands in pickup
order, then the Base gate. To give Palm Ridge's third island (Jay) 15 more seconds:

```json
"deadlinesSec": [90, 105, 135, 140, 150, 165]
```

Rules, checked when the game loads (`js/game/route.ts`): exactly six numbers, strictly increasing. The clock only runs
while the keypad or the Fire button can be used, so a deadline is "seconds of thinking and aiming", not wall time.
Timeout wins at `elapsed >= deadline`. Run `npm test`. The unit tests rebuild every mission and fail on a bad table.

## Add a mission

1. **Shape** (`js/data/missions.json`). Append an object:

   ```json
   {
     "id": "coral-bay",
     "name": "Coral Bay",
     "points": [[14, 10], [14, 4], [9, 4], [9, 0], [0, 0], [0, 10]],
     "occupants": ["base", "Ira", "relay", "Max", "Ana", "Tej"],
     "hiddenEdges": [3],
     "guides": [],
     "deadlinesSec": [90, 110, 130, 150, 170, 190]
   }
   ```

   - `points` is the outline in rope units (1 unit = 15 m in the world, `METRES_PER_UNIT` in `js/game/route.ts`). It must be a simple polygon with integer
     side lengths.
   - Edge *k* runs from point *k−1* to point *k*, and the last edge closes back to point 0.
   - `occupants` gives one entry per point: point 0 is `"base"`, the rest are diver names from
     `js/data/crew.json` (exactly five, each used once) or `"relay"`.
   - `hiddenEdges` lists one-based edges shown as "?" on the chart.
   - `guides` are optional dashed interior measurements as point-index pairs.
   - Posts must be at least 3 units apart.
2. **Teaching notes** (`js/data/teaching.json`). Add an entry under the same id with:
   - `theme`: `palm`, `kite` or `twin`, which picks the island palette and layout style
   - `surveyKey` and `goalKey`: locale keys for the survey cue and the goal line
   - `relations`: how each hidden edge follows from the others, e.g. `{"edge": 3, "from": "e1", "minus": []}`
   - `diagnosis`: wrong totals mapped to targeted hint keys
   - `ladderTitleKey`
3. **Text** (`locales/locales.json`). Add every new key in English, then run `npm run locales`.
4. **Crew.** Divers need an entry in `js/data/crew.json`. A diver without sprite sheets in `art/figma/raw/<Name>/`
   uses the lead rescuer's sprites until their own exist (see below).
5. Run `npm test` and `npm run build`, then play it. The route validator explains any rule a new shape breaks.

The rope total is never stored. It is always the sum of the outside edges, so the chart, the keypad check, the
hints and the recap can't disagree.

## Crew sprites

Each character has four Figma AI sheets (transparent PNG, one pose per grid cell) in `art/figma/raw/<id>/`:
- `sheet-ground.png`: 4×3 cells: idle, walk ×3, wave, cheer, signal, greet, aim, fire, crouch, land
- `sheet-air.png`: 4×2 cells: hang, brake, reach, step off, skydive, canopy, flare, hang up
- `sheet-frontback.png`: 4×2 cells: front idle, cheer, wave, hang; back idle, walk, hang, canopy
- `sheet-react.png`: 4×3 cells of comic reactions: oops, facepalm, shrug, nervous, surprised, dizzy, frantic,
  thumbs up, laugh, slump, point, victory

Rebuild the atlases after adding or replacing a sheet:

```sh
python3 tools/sprites/build_atlas.py --debug /tmp/atlas-debug   # needs Pillow (with WebP) and numpy
```

The tool:
- cuts and cleans each pose
- scales every sheet to one pixels-per-metre (by build: tall, medium, short)
- finds the feet, hands, grip and muzzle anchors
- packs one full-colour WebP (with alpha) per character into `assets/images/sprites/`
- writes `js/data/crew-atlas.json` and `js/data/crew-sprites.js`

The prompts used are in `art/figma/README.md`.

## Known limits

See `docs/qa/` for the test evidence. Not verified: physical phones and tablets (tested in desktop browsers with
phone-sized viewports and touch emulation), and screen readers beyond the automated ARIA checks. Every spoken line has a voice-over clip, recorded locally with the open-source Kokoro-82M model
(`tools/vo/`, see `docs/CREDITS.md`); no system text-to-speech and no online voice service is used. To re-record after
changing a line in `locales/locales.json`: `(cd tools/vo && npm install)` once, then `node tools/vo/build_vo.mjs` (only changed lines) and `npm run locales`.
The clips have not been checked by ear by a person yet.
