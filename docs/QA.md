# QA evidence

Everything here was measured on one machine: an Apple M5 Mac running macOS, with headless browsers driven by
Playwright. Results describe that machine. **No physical phone or tablet was tested.** Phone sizes were checked with
viewport and touch emulation only.

## How to re-run

```sh
npm run build          # locales, type checks, bundle, offline check, size report
npm test               # 60 unit tests
npx playwright test    # end-to-end: Chromium (all tests), Firefox and WebKit (tests tagged @cross)
node tools/qa/frame-times.mjs   # needs `npx vite preview --port 4173` running
```

## Unit tests (Vitest): 60 passed

- **Routes:** every mission has exactly one winning total in 1–999, and no total leaves a negative balance.
  Edge lists and remainders are checked for Palm Ridge (54), Kite Point (64) and Twin Steps (76).
- **Deadlines:** for every deadline, 1 ms before is safe and the deadline itself and anything after time out. A Base
  timeout after all five have joined reports the gate closing. Each warning (20 s) and pulse (8 s) fires once.
- **Controller:** load and fire rules, hidden-edge reveal and reset, misses, hints, checkpoints and restore.
- **Sequences:** time-ordered steps, and skipping reaches the same end state as playing.

## End-to-end tests (Playwright)

The tests play through the real UI of the production build, pressing only what a player could press.

**Chromium, all 17 tests passed** (`docs/qa/e2e-chromium.txt`):

- **Winning run:** 54, 64 and 76 win all three missions with no misses and reach the recap. No request leaves the
  machine and no page error occurs.
- **Wrong totals:** 49 and 63 (Palm Ridge), 60 and 70 (Kite Point), 64 and 55 (Twin Steps) each fail, count one miss
  and show a hint, and the right total then wins.
- **Short shot:** a total of 4 fails at the first gap with everyone still on the platform.
- **Bad entries:** an empty entry and 0 are refused without a miss, and leading zeros collapse.
- **Tide clock:** the tide runs while aiming, stops in the pause menu and resumes from the menu's buttons (by click).
- **Tide timeouts:**
  - Before the first pickup, the tide retry and the untimed practice option appear.
  - After all five have joined, a Base timeout says the gate closed.
- **No WebGL:** the map view is offered and plays.
- **Save and restart:** a corrupt save is reported and replaced. Ten restarts keep the listener count steady, and
  Escape pauses and resumes.
- **Lost WebGL context:** the clock freezes and the game recovers.
- **Layout:** at 1920×1080, 1366×768, 1024×768, 844×390, 667×375 and 390×844 in the 3D view, every desk and HUD
  control is on screen and none overlap. Screenshots are in `docs/qa/captures/`.

**Firefox 162 and WebKit, all 8 cross-browser tests passed** (`docs/qa/e2e-cross.txt`): the winning run, tide and pause,
the first-pickup tide timeout, and the no-WebGL map view.

## Bugs found by this testing and fixed

| Bug | Effect | Fix |
|---|---|---|
| The chart kept the previous mission's progress | **Next mission** crashed; missions 2 and 3 could not be reached | Progress resets with each new route |
| Dialog listeners were disposed after the new card's buttons registered | Pause, settings and confirm buttons ignored mouse and touch; only Escape worked | Old listeners are released before the new card is built |
| A sprite in the island group had no raycast camera | A page error in the aim camera's view check | The raycaster now has the camera |
| Intro steps sharing a timestamp ran out of order | The intro crashed | Steps are ordered by time, with a regression test |
| Phone layouts | Captions squeezed to one word per line; the HUD title overlapped the timer (390×844, 667×375); the keypad's Load button was cut off | Responsive CSS for portrait and short landscape; the layout test now checks every HUD pill |

## Size

Production build, from `docs/qa/size-report.json`:

- **Played over http:** about 2.6 MB transferred with gzip. This includes 16 crew sprite atlases (2.3 MB) and the game
  script (about 255 KB gzipped).
- **Opened from `file://`:** the atlases are also packed as a 3 MB script (`js/data/crew-sprites.js`), because browsers
  block image files from `file://` in WebGL. It is loaded only in that case.

## Offline

`tools/check-offline.mjs` scans every file in `dist/` for external URLs and fails the build if it finds one. It passes.
The winning end-to-end run records every network request made during all three missions, and none left 127.0.0.1.

## Frame times

From `tools/qa/frame-times.mjs`, saved to `docs/qa/frame-times.json`. Headless Chromium on an Apple M5 (ANGLE Metal),
display-locked at 60 Hz. It samples 8 s of the intro cinematic and 6 s of aiming plus the first rope slide.

| Viewport, quality | Intro: mean fps, p99, worst frame | Aim and slide: mean fps, p99, worst frame |
|---|---|---|
| 1920×1080, high | 59.4 fps, 16.8 ms, 66.7 ms (2 frames over 33 ms) | 60 fps, 16.8 ms, 16.8 ms |
| 1366×768, high | 59.3 fps, 16.8 ms, 66.7 ms (2 frames over 33 ms) | 60 fps, 16.8 ms, 16.8 ms |
| 1366×768, low | 59.9 fps, 16.8 ms, 33.3 ms | 60 fps, 16.8 ms, 16.8 ms |
| 844×390, low | 59.6 fps, 16.8 ms, 50.0 ms (1 frame over 33 ms) | 60 fps, 16.8 ms, 16.8 ms |

Gameplay held a steady 60 fps. The intro has one or two single-frame hitches, most likely where a camera cut first
shows new scenery (the cabin, then the canopy reveal) and its shaders compile. A faster GPU hides this; a phone GPU will
not, and it was not measured.

## Not verified

- Physical phones and tablets, and real touch hardware.
- Low-end GPUs: frame times come from an Apple M5 only.
- Screen readers beyond the ARIA roles and live regions the tests read.
- Audio quality by ear: sound effects are synthesised, and there are no voice-over clips.
- The crew sprites have a faint 1–2 px pale fringe on a few front and back frames, visible only up close.
