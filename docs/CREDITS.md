# Credits

Everything below ships inside the game folder and loads by relative path. The game makes no network requests.

| What | Where | Licence |
|---|---|---|
| three.js 0.187.0 (3D rendering) | bundled into `js/game.js` | MIT |
| GSAP 3.15.1 (UI and camera motion) | bundled into `js/game.js` | GSAP Standard “no charge” licence |
| Barlow Condensed 800 | `assets/fonts/` | SIL Open Font License 1.1 (`OFL-barlow-condensed.txt`) |
| DM Sans 500 and 700 | `assets/fonts/` | SIL Open Font License 1.1 (`OFL-dm-sans.txt`) |
| Crew sprites (16 characters) | `assets/images/sprites/` | Generated for this game with Figma AI; see `art/figma/README.md` |

Built procedurally in code, with no texture or model files:
- the islands, reef, lagoon and sea
- the aircraft and its cabin, and the parachutes
- the anchor towers, the lighthouse, the rope and the pulley
- all sound effects (Web Audio)

There are no voice-over recordings. Captions carry every line, and the game plays a clip automatically if one is added
under `assets/VO/en/`.
