# Crew sprite art (Figma AI)

The 16 crew members (the rescuer `op` plus 15 divers) are comic, cartoon-style 3D-render sprites generated with Figma
AI image generation (regenerated from the first pixel-art run at the player's request: 64 sheets, 16 × 4). Each
character has four source sheets in `raw/<id>/`:

| Sheet | Grid | Size | Frames |
|---|---|---|---|
| `sheet-ground.png` | 4 × 3 | 2048 × 1536 | idle, walk ×3, wave, cheer, signal, greet, aim, fire, crouch, land |
| `sheet-air.png` | 4 × 2 | 2048 × 1024 | hang, brake, reach, step off, skydive, canopy, flare, hang up |
| `sheet-frontback.png` | 4 × 2 | 2048 × 1024 | front: idle, cheer, wave, hang · back: idle, walk, hang, canopy |
| `sheet-react.png` | 4 × 3 | 1280 × 960 | comic reactions: oops, facepalm, shrug, nervous, surprised, dizzy, frantic, thumbs up, laugh, slump, point, victory |

Side views face right; the game mirrors them for the other direction.

The prompt text below is from the first (pixel-art) run; the comic run kept the same layout and pose
instructions and changed the style to a comic, cartoon 3D render.

- **Figma file:** “Last Light Rescue – Sprites”, https://www.figma.com/design/Ef3gwkuHf9dJdz8UpsEXkg (SwiftChat drafts).
- **Model:** Figma AI image generation, default model.
- **Credits:** generations were charged to the SwiftChat team's Figma AI credits. That covers 48 kept sheets and
  4 retries (one checkerboard drawn as background, one opaque grey background, two with merged rows), plus 2 calls that failed without an image.
- **Identity:** each character's look comes from `js/data/crew.json` (build, skin, hair, helmet marking colour).

## Building the atlases

The game never reads these sheets directly. `tools/sprites/build_atlas.py` runs locally (Python 3 with Pillow and NumPy)
and writes what the game ships:

```sh
python3 tools/sprites/build_atlas.py            # all characters
python3 tools/sprites/build_atlas.py --debug /some/dir   # also writes annotated atlas previews
```

For each character it:

1. cuts the frames out of the sheets;
2. removes the generator's pale glow around each figure;
3. scales every frame to the same body height (build a/b/c gives tall/medium/short);
4. finds the foot, head, hand and launcher-muzzle anchors;
5. packs the frames into one 2048 × 512, 256-colour PNG in `assets/images/sprites/<id>.png`.

It also writes the frame data to `js/data/crew-atlas.json` and the file:// fallback to `js/data/crew-sprites.js`.
Commit all three outputs: the game needs them to run, and it never needs this tool.

## Prompt template

All three sheets for a character use the same character paragraph. Only the identity details change, taken from
`crew.json`. Below is the ground sheet prompt for Avi; the air and front/back sheets swap in their own pose list.

> Game sprite sheet, high-quality 3D pixel art (HD-2D style: crisp chunky pixels with soft 3D volumetric shading, rim
> light from upper left, like a pixel sprite rendered from a voxel model). One original character repeated in a strict
> 4 columns x 3 rows grid of equal cells, every cell the SAME character at the SAME scale, full body, side view facing
> RIGHT, feet resting on the same baseline near the bottom of each cell, centred, generous empty margin around each
> figure, nothing touching cell edges.
>
> Character (must match exactly): an adult sea-rescue team member, a man, tall and lean. Navy blue fitted wetsuit /
> flight suit, bright orange life vest with two horizontal white reflective stripes, black chest harness straps with a
> silver buckle and black leg loops, white rounded helmet with a horizontal blue (#2b8cff) band all round as its
> marking, small navy-blue backpack, dark boots, dark gloves, light-medium tan skin, short dark brown hair visible at the
> temples under the helmet, clean-shaven face. Realistic proportions (about 7 heads tall), not chibi.
>
> Poses, left to right, top to bottom: Row 1: idle; three walking poses. Row 2: wave; cheer; signal (pointing); greet.
> Row 3: aiming a compact orange-and-grey rope launcher; the same with recoil; deep crouch; landing.
>
> Transparent background: no background colour, no floor, no shadows, no grid lines, no borders, no text, no labels,
> no numbers. Clean pixel edges, no anti-aliasing blur into the background.

From Bea onwards, the prompts also say “real PNG alpha transparency, NOT a drawn checkerboard pattern”. Air sheets also
ask for “a clear empty gap between the top row and the bottom row”. Both lines prevent problems found in earlier
generations.
