#!/usr/bin/env python3
"""Build the crew sprite atlas from the Figma AI sprite sheets.

Input : art/figma/raw/<id>/sheet-*.png (one character per folder; one pose per grid cell; see SHEETS below)
Output: assets/images/sprites/<id>.png   (one packed 256-colour atlas per character)
        js/data/crew-atlas.json          (frame rectangles, pixels-per-metre and anchors per character)
        js/data/crew-sprites.js          (the same atlases as data URIs, loaded only for file:// play)

Every frame is cut from its cell, cleaned (the generator leaves a faint alpha haze), rescaled so all sheets share
one pixels-per-metre (measured from the helmet, which is the same size in every pose), and given anchors the game
needs: feet (ground pivot), hands and grip (pulley straps), muzzle (rope launcher), head and shoulders (canopy).

Run from the project root:  python3 tools/sprites/build_atlas.py [--debug <dir>]
Requires Pillow and numpy (build time only; the game never runs this).
"""
import base64
import json
import os
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
RAW = os.path.join(ROOT, 'art', 'figma', 'raw')
OUT_DIR = os.path.join(ROOT, 'assets', 'images', 'sprites')
OUT_JSON = os.path.join(ROOT, 'js', 'data', 'crew-atlas.json')
OUT_JS = os.path.join(ROOT, 'js', 'data', 'crew-sprites.js')

# Standing height by build (js/data/crew.json): a = tall and lean, b = medium, c = short and broad.
BUILD_HEIGHT = {'a': 1.05, 'b': 1.0, 'c': 0.93}
# Characters whose generated helmet marking (teal) is repainted in their own colour from crew.json.
RECOLOUR = {'op'}

TARGET_PPM = 110           # output pixels per metre (a standing figure is ~198 px tall)
PAD = 3                    # transparent border around every frame in the atlas
ATLAS_W = 2048

# Frames per sheet in reading order. Side views face screen-right. Tags: up = arms raised (hands at the top),
# aim = holds the launcher.
# Each sheet is scaled by an upright reference pose: (frame index, metres from the helmet top to the soles).
REFS = {'sheet-ground.png': (0, 1.80), 'sheet-air.png': (2, 1.86), 'sheet-frontback.png': (0, 1.80)}

SHEETS = [
    ('sheet-ground.png', 4, 3, [
        ('idle', ''), ('walk1', ''), ('walk2', ''), ('walk3', ''),
        ('wave', ''), ('cheer', ''), ('signal', ''), ('greet', ''),
        ('aim', 'aim'), ('fire', 'aim'), ('crouch', ''), ('land', ''),
    ]),
    ('sheet-air.png', 4, 2, [
        ('hang', 'up'), ('brake', 'up'), ('reach', 'up'), ('stepOff', 'up'),
        ('skydive', ''), ('canopy', 'up'), ('flare', ''), ('hangUp', 'up'),
    ]),
    ('sheet-frontback.png', 4, 2, [
        ('f_idle', ''), ('f_cheer', ''), ('f_wave', ''), ('f_hang', 'up'),
        ('b_idle', ''), ('b_walk', ''), ('b_hang', 'up'), ('b_canopy', 'up'),
    ]),
]


def runs(v):
    out, start = [], None
    for i, x in enumerate(v):
        if x and start is None:
            start = i
        if not x and start is not None:
            out.append((start, i - 1))
            start = None
    if start is not None:
        out.append((start, len(v) - 1))
    return out


def merge_runs(rs, n, min_gap=12):
    """Merge runs separated by tiny gaps (a raised fist can float a few px above its arm), then keep the n largest."""
    merged = []
    for r in rs:
        if merged and r[0] - merged[-1][1] <= min_gap:
            merged[-1] = (merged[-1][0], r[1])
        else:
            merged.append(r)
    merged.sort(key=lambda r: r[1] - r[0], reverse=True)
    return sorted(merged[:n])


def largest_component(mask):
    """Largest 4-connected component of a boolean mask -> (area, ys, xs)."""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    best = (0, None, None)
    for y0, x0 in zip(*np.nonzero(mask)):
        if seen[y0, x0]:
            continue
        q = deque([(y0, x0)])
        seen[y0, x0] = True
        ys, xs = [], []
        while q:
            y, x = q.popleft()
            ys.append(y)
            xs.append(x)
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if len(ys) > best[0]:
            best = (len(ys), np.array(ys), np.array(xs))
    return best


def helmet(rgba):
    """The helmet is the largest white blob (the vest stripes are thin)."""
    r, g, b, a = [rgba[..., i].astype(int) for i in range(4)]
    white = (a > 160) & (r > 175) & (g > 175) & (b > 175) & ((np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) < 45)
    # The teal stripe splits the shell in front and back views: count it as helmet too.
    teal = (a > 160) & (g > 120) & (b > 120) & (r < 130) & (g - r > 50)
    area, ys, xs = largest_component(white | teal)
    if area == 0:
        raise SystemExit('no helmet found in a frame')
    return area, float(ys.mean()), float(xs.mean())


def body_height(rgba):
    """Pixels from the top of the helmet to the soles."""
    r, g, b, a = [rgba[..., i].astype(int) for i in range(4)]
    white = (a > 160) & (r > 175) & (g > 175) & (b > 175) & ((np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) < 45)
    teal = (a > 160) & (g > 120) & (b > 120) & (r < 130) & (g - r > 50)
    _, ys, _ = largest_component(white | teal)
    soles = np.nonzero((a > 128).any(axis=1))[0].max()
    return float(soles - ys.min())


def strip_halo(rgba, depth=16):
    """Peel off the light-grey glow the generator sometimes paints outside the dark pixel-art outline: starting
    from the transparent background, remove pale, unsaturated pixels layer by layer, stopping at the outline."""
    r, g, b, a = [rgba[..., i].astype(int) for i in range(4)]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    lum = (r * 299 + g * 587 + b * 114) // 1000
    # Opaque pale greys, or any washed-out pixel the generator left semi-transparent (white glow).
    pale = (a > 0) & ((mx - mn) < 30) & (((lum > 70) & (lum < 236)) | (a < 210))
    # A soft (semi-transparent) washed-out pixel is glow wherever it sits, even in the gap between the legs where
    # peeling from outside never reaches: the pixel art itself is drawn opaque.
    empty = (a == 0) | ((a < 200) & ((mx - mn) < 34) & (lum > 85))
    for _ in range(depth):
        near = np.zeros_like(empty)
        near[1:] |= empty[:-1]; near[:-1] |= empty[1:]; near[:, 1:] |= empty[:, :-1]; near[:, :-1] |= empty[:, 1:]
        peel = pale & near & ~empty
        if not peel.any():
            break
        empty |= peel
    rgba[empty] = 0
    return rgba


def clean(rgba):
    a = rgba[..., 3]
    a[a < 28] = 0
    rgba[a == 0, :3] = 0
    return rgba


def cut_sheet(path, cols, rows):
    im = np.array(Image.open(path).convert('RGBA'))
    im = clean(im)
    occ = im[..., 3] > 96
    rr = merge_runs(runs(occ.any(axis=1)), rows, min_gap=3)
    cells = []
    for (y0, y1) in rr:
        band = occ[y0:y1 + 1]
        cc = merge_runs(runs(band.any(axis=0)), cols)
        if len(cc) != cols:
            raise SystemExit(f'{os.path.basename(path)}: expected {cols} figures in a row, found {len(cc)}')
        for (x0, x1) in cc:
            sub = im[y0:y1 + 1, x0:x1 + 1]
            m = sub[..., 3] > 40
            ys, xs = np.nonzero(m)
            cell = strip_halo(sub[ys.min():ys.max() + 1, xs.min():xs.max() + 1].copy())
            m2 = cell[..., 3] > 40
            ys2, xs2 = np.nonzero(m2)
            cells.append(cell[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1].copy())
    if len(cells) != cols * rows:
        raise SystemExit(f'{os.path.basename(path)}: expected {cols * rows} frames, found {len(cells)}')
    return cells


def anchors(rgba, tag):
    a = rgba[..., 3] > 128
    h, w = a.shape
    ys, xs = np.nonzero(a)
    top, bottom = ys.min(), ys.max()
    out = {}
    band = a[max(0, bottom - max(3, int(0.03 * h))):bottom + 1]
    fx = np.nonzero(band.any(axis=0))[0]
    out['feet'] = [float((fx.min() + fx.max()) / 2), float(bottom)]
    _, hy, hx = helmet(rgba)
    out['head'] = [hx, hy]
    if tag == 'up':
        # The two fists are the topmost blobs: split the top band into left and right clusters.
        tb = a[top:top + max(6, int(0.07 * h))]
        cols_on = np.nonzero(tb.any(axis=0))[0]
        groups = []
        for c in cols_on:
            if groups and c - groups[-1][-1] <= 3:
                groups[-1].append(c)
            else:
                groups.append([c])
        groups.sort(key=len, reverse=True)
        groups = sorted(groups[:2], key=lambda g: g[0])
        hands = []
        for g in groups:
            cx = (g[0] + g[-1]) / 2
            col = a[:, g[0]:g[-1] + 1].any(axis=1)
            gy = np.nonzero(col)[0].min()
            hands.append([float(cx), float(gy + 0.6 * (g[-1] - g[0] + 1))])
        if len(hands) == 1:
            hands = [hands[0], list(hands[0])]
        out['hands'] = hands
        out['grip'] = [(hands[0][0] + hands[1][0]) / 2, min(hands[0][1], hands[1][1])]
    if tag == 'aim':
        r, g, b = [rgba[..., i].astype(int) for i in range(3)]
        orange = a & (r > 190) & (g > 70) & (g < 170) & (b < 110)
        # The launcher is the orange mass in front of the body: take its rightmost (screen-right = forward) tip.
        oy, ox = np.nonzero(orange[:, int(w * 0.45):])
        if len(ox):
            i = np.argmax(ox)
            out['muzzle'] = [float(ox[i] + int(w * 0.45)), float(oy[i])]
    # Shoulders: about a third of a helmet below the helmet centre.
    out['shoulder'] = [hx, hy + 0.09 * h]
    return out


def recolour_marking(rgba, hex_colour):
    """Repaint the generator's teal helmet marking in this person's colour, keeping its shading."""
    r, g, b, a = [rgba[..., i].astype(float) for i in range(4)]
    teal = (a > 40) & (g > 120) & (b > 120) & (r < 130) & (g - r > 50)
    if not teal.any():
        return rgba
    target = np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)], dtype=float)
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    ref = np.median(lum[teal]) or 1.0
    k = np.clip(lum / ref, 0.45, 1.6)[..., None]
    out = rgba.copy()
    out[teal, :3] = np.clip(target[None, :] * k[teal], 0, 255).astype(np.uint8)
    return out


def pack(frames):
    order = sorted(range(len(frames)), key=lambda i: -frames[i][2].shape[0])
    x = y = shelf = 0
    places = {}
    for i in order:
        h, w = frames[i][2].shape[:2]
        if x + w + 2 * PAD > ATLAS_W:
            x, y, shelf = 0, y + shelf, 0
        places[i] = (x + PAD, y + PAD)
        x += w + 2 * PAD
        shelf = max(shelf, h + 2 * PAD)
    H = 1 << (y + shelf - 1).bit_length()
    return places, H


def build_character(cid, look, debug):
    folder = os.path.join(RAW, cid)
    height_k = BUILD_HEIGHT[look['build']]
    out_frames = []
    for name, cols, rows, frames in SHEETS:
        cells = cut_sheet(os.path.join(folder, name), cols, rows)
        ref_i, ref_m = REFS[name]
        ppm_src = body_height(cells[ref_i]) / (ref_m * height_k)
        k = TARGET_PPM / ppm_src
        for (fname, tag), cell in zip(frames, cells):
            img = Image.fromarray(cell)
            w, h = max(1, round(img.width * k)), max(1, round(img.height * k))
            arr = clean(np.array(img.resize((w, h), Image.LANCZOS)))
            if cid in RECOLOUR:
                arr = recolour_marking(arr, look['marking'])
            out_frames.append((fname, tag, arr, anchors(arr, tag)))

    places, H = pack(out_frames)
    atlas = np.zeros((H, ATLAS_W, 4), dtype=np.uint8)
    meta = {'size': [ATLAS_W, H], 'file': f'assets/images/sprites/{cid}.png', 'frames': {}}
    for i, (fname, tag, arr, anc) in enumerate(out_frames):
        px, py = places[i]
        h, w = arr.shape[:2]
        atlas[py:py + h, px:px + w] = arr
        entry = {'x': px, 'y': py, 'w': w, 'h': h}
        for key, val in anc.items():
            entry[key] = [[round(q[0], 1), round(q[1], 1)] for q in val] if key == 'hands' else [round(val[0], 1), round(val[1], 1)]
        meta['frames'][fname] = entry

    img = Image.fromarray(atlas)
    # Pixel art keeps well in a 256-colour palette (alpha included): about a fifth of the RGBA size, no blur.
    pal = img.quantize(256, method=Image.Quantize.FASTOCTREE)
    path = os.path.join(OUT_DIR, f'{cid}.png')
    pal.save(path, optimize=True)
    print(f'{cid:>4}: {ATLAS_W}x{H}, {len(out_frames)} frames, {os.path.getsize(path) // 1024} KB')

    if debug:
        bg = Image.new('RGBA', img.size, (40, 44, 52, 255))
        bg.alpha_composite(pal.convert('RGBA'))
        d = ImageDraw.Draw(bg)
        for fname, e in meta['frames'].items():
            d.rectangle([e['x'], e['y'], e['x'] + e['w'], e['y'] + e['h']], outline=(90, 90, 90))
            d.text((e['x'] + 2, e['y'] + 2), fname, fill=(255, 255, 0))
            def dot(q, c):
                X, Y = e['x'] + q[0], e['y'] + q[1]
                d.ellipse([X - 4, Y - 4, X + 4, Y + 4], outline=c, width=2)
            dot(e['feet'], (0, 255, 0))
            dot(e['head'], (0, 200, 255))
            for hnd in e.get('hands', []):
                dot(hnd, (255, 0, 255))
            if 'muzzle' in e:
                dot(e['muzzle'], (255, 60, 60))
        bg.save(os.path.join(debug, f'atlas-{cid}.png'))
    return meta


def main():
    debug = None
    if '--debug' in sys.argv:
        debug = sys.argv[sys.argv.index('--debug') + 1]
        os.makedirs(debug, exist_ok=True)
    with open(os.path.join(ROOT, 'js', 'data', 'crew.json')) as f:
        crew = json.load(f)
    looks = {'op': crew['operator'], **crew['divers']}
    os.makedirs(OUT_DIR, exist_ok=True)

    meta = {'ppm': TARGET_PPM, 'fallback': 'op', 'chars': {}}
    for cid, look in looks.items():
        if not all(os.path.exists(os.path.join(RAW, cid, s[0])) for s in SHEETS):
            print(f'{cid:>4}: sheets not generated yet, uses the fallback')
            continue
        meta['chars'][cid] = build_character(cid, look, debug)
    if 'op' not in meta['chars']:
        raise SystemExit('the fallback character (op) is required')

    with open(OUT_JSON, 'w') as f:
        json.dump(meta, f, separators=(',', ':'))
        f.write('\n')
    # file:// pages cannot upload image files into WebGL (they count as cross-origin), so the same atlases also
    # ship as data URIs in a small classic script that the game loads only when opened from disk.
    with open(OUT_JS, 'w') as f:
        f.write('// Generated by tools/sprites/build_atlas.py. Crew sprite atlases as data URIs for file:// play.\n')
        f.write('window.LLR_SPRITES = {\n')
        for cid in meta['chars']:
            with open(os.path.join(OUT_DIR, f'{cid}.png'), 'rb') as img:
                f.write(f'  "{cid}": "data:image/png;base64,{base64.b64encode(img.read()).decode()}",\n')
        f.write('};\n')
    total = sum(os.path.getsize(os.path.join(OUT_DIR, f'{c}.png')) for c in meta['chars'])
    print(f'{len(meta["chars"])} characters, {total // 1024} KB of atlases -> {os.path.relpath(OUT_DIR, ROOT)}/')


if __name__ == '__main__':
    main()
