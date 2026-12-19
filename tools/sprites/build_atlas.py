#!/usr/bin/env python3
"""Build the crew sprite atlas from the Figma AI sprite sheets.

Input : art/figma/raw/<id>/sheet-*.png (one character per folder; one pose per grid cell; see SHEETS below)
Output: assets/images/sprites/<id>.webp  (one packed full-colour atlas per character, lossy WebP with alpha)
        js/data/crew-atlas.json          (frame rectangles, pixels-per-metre and anchors per character)
        js/data/crew-sprites.js          (the same atlases as data URIs, loaded only for file:// play)

Every frame is cut from its cell and cleaned (only the figure is kept: stray marks such as speed lines go), rescaled
so all sheets share one pixels-per-metre (measured from the helmet top to the soles of a reference pose), and given
the anchors the game needs: feet (ground pivot), hands and grip (pulley straps), muzzle (rope launcher), head and
shoulders (canopy). Edge colours are bled into the transparent border so smooth, mipmapped filtering never shows a
dark fringe around a figure.

Run from the project root:  python3 tools/sprites/build_atlas.py [--debug <dir>] [ids…]
Requires Pillow (with WebP) and numpy (build time only; the game never runs this).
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
EXT = 'webp'
WEBP_QUALITY = 74
WEBP_ALPHA_QUALITY = 85

# Standing height by build (js/data/crew.json): a = tall and lean, b = medium, c = short and broad.
BUILD_HEIGHT = {'a': 1.05, 'b': 1.0, 'c': 0.93}

MAX_PPM = 150                  # output pixels per metre at most (a standing figure is then ~270 px tall) ...
ATLAS_W, ATLAS_H = 2048, 1024  # ... lowered in steps until every frame fits one atlas of this size
PAD = 4                        # transparent border around every frame in the atlas

# Each sheet is scaled by an upright reference pose: (frame index, metres from the helmet top to the soles).
REFS = {'sheet-ground.png': (0, 1.80), 'sheet-air.png': (2, 1.86), 'sheet-frontback.png': (0, 1.80), 'sheet-react.png': (2, 1.80)}

# Frames per sheet in reading order. Side views face screen-right. Tags: up = arms raised (hands at the top),
# aim = holds the launcher.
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
    # Comic reactions: feedback for wrong answers, near misses and wins.
    ('sheet-react.png', 4, 3, [
        ('oops', ''), ('facepalm', ''), ('shrug', ''), ('nervous', ''),
        ('surprised', ''), ('dizzy', ''), ('frantic', ''), ('thumbsUp', ''),
        ('laugh', ''), ('slump', ''), ('point', ''), ('victory', ''),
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


def white_mask(rgba):
    r, g, b, a = [rgba[..., i].astype(int) for i in range(4)]
    return (a > 160) & (r > 175) & (g > 175) & (b > 175) & ((np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) < 45)


def helmet(rgba):
    """The helmet is the largest white blob (the vest stripes are thin)."""
    area, ys, xs = largest_component(white_mask(rgba))
    if area == 0:
        raise SystemExit('no helmet found in a frame')
    return area, float(ys.mean()), float(xs.mean())


def body_height(rgba):
    """Pixels from the top of the helmet to the soles."""
    _, ys, _ = largest_component(white_mask(rgba))
    soles = np.nonzero((rgba[..., 3] > 128).any(axis=1))[0].max()
    return float(soles - ys.min())


def grow(mask, n=1):
    out = mask.copy()
    for _ in range(n):
        g = out.copy()
        g[1:] |= out[:-1]
        g[:-1] |= out[1:]
        g[:, 1:] |= out[:, :-1]
        g[:, :-1] |= out[:, 1:]
        out = g
    return out


def keep_figure(rgba):
    """Keep the figure (the largest solid blob) and whatever touches it; drop detached marks such as speed lines."""
    solid = rgba[..., 3] > 40
    _, ys, xs = largest_component(solid[::4, ::4])
    if ys is None:
        return rgba
    main = np.zeros_like(solid)
    main[ys * 4, xs * 4] = True
    main &= solid
    prev = -1
    while True:  # flood the full-resolution mask from the coarse seed
        main = grow(main, 4) & solid
        n = int(main.sum())
        if n == prev:
            break
        prev = n
    rgba[~grow(main, 2)] = 0
    return rgba


def bleed(rgba, n=8):
    """Copy edge colours outwards into transparent pixels (alpha stays 0) so filtering never pulls in black."""
    rgb = rgba[..., :3].astype(np.float32)
    have = rgba[..., 3] > 8
    for _ in range(n):
        acc = np.zeros_like(rgb)
        cnt = np.zeros(have.shape, np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            sh = np.roll(have, (dy, dx), axis=(0, 1))
            acc += np.roll(rgb, (dy, dx), axis=(0, 1)) * sh[..., None]
            cnt += sh
        fill = ~have & (cnt > 0)
        rgb[fill] = acc[fill] / cnt[fill][:, None]
        have = have | fill
    out = rgba.copy()
    soft = rgba[..., 3] <= 8
    out[soft, :3] = np.clip(rgb[soft], 0, 255).astype(np.uint8)
    return out


def clean(rgba):
    a = rgba[..., 3]
    a[a < 16] = 0
    rgba[a == 0, :3] = 0
    return rgba


def components(mask):
    """All 4-connected components of a boolean mask -> [(area, ys, xs)], largest first."""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    out = []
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
        out.append((len(ys), np.array(ys), np.array(xs)))
    out.sort(key=lambda c: c[0], reverse=True)
    return out


def cut_by_blobs(im, cols, rows):
    """Fallback when rows overlap vertically (a raised hand reaching above the row's feet): one blob per figure,
    sorted into the grid by centre."""
    S = 4
    occ = im[..., 3] > 40
    small = grow(occ[::S, ::S], 2)
    blobs = [c for c in components(small) if c[0] > 400][:cols * rows]
    if len(blobs) != cols * rows:
        return None
    blobs.sort(key=lambda c: c[1].mean())
    cells = []
    for r in range(rows):
        row = sorted(blobs[r * cols:(r + 1) * cols], key=lambda c: c[2].mean())
        for _, ys, xs in row:
            m = np.zeros_like(small)
            m[ys, xs] = True
            full = np.kron(m, np.ones((S, S), dtype=bool))[:im.shape[0], :im.shape[1]]
            sub = im.copy()
            sub[~full] = 0
            y0, y1, x0, x1 = ys.min() * S, (ys.max() + 1) * S, xs.min() * S, (xs.max() + 1) * S
            cell = keep_figure(sub[y0:y1, x0:x1].copy())
            ys2, xs2 = np.nonzero(cell[..., 3] > 40)
            cells.append(cell[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1].copy())
    return cells


def cut_sheet(path, cols, rows):
    im = np.array(Image.open(path).convert('RGBA'))
    im = clean(im)
    occ = im[..., 3] > 96
    rr = merge_runs(runs(occ.any(axis=1)), rows, min_gap=3)
    if len(rr) != rows or any(len(merge_runs(runs(occ[y0:y1 + 1].any(axis=0)), cols)) != cols for y0, y1 in rr):
        cells = cut_by_blobs(im, cols, rows)
        if cells is None:
            raise SystemExit(f'{path}: could not split into {cols}x{rows} figures')
        return cells
    cells = []
    for (y0, y1) in rr:
        band = occ[y0:y1 + 1]
        cc = merge_runs(runs(band.any(axis=0)), cols)
        if len(cc) != cols:
            raise SystemExit(f'{path}: expected {cols} figures in a row, found {len(cc)}')
        for (x0, x1) in cc:
            sub = im[y0:y1 + 1, x0:x1 + 1]
            m = sub[..., 3] > 40
            ys, xs = np.nonzero(m)
            cell = keep_figure(sub[ys.min():ys.max() + 1, xs.min():xs.max() + 1].copy())
            ys2, xs2 = np.nonzero(cell[..., 3] > 40)
            cells.append(cell[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1].copy())
    if len(cells) != cols * rows:
        raise SystemExit(f'{path}: expected {cols * rows} frames, found {len(cells)}')
    return cells


# Frames that hang under the 3D pulley: the bar or triangle handle the model drew above the fists is erased, so the
# fists themselves hold the trolley's straps.
BAR_FRAMES = {'hang', 'brake', 'stepOff', 'hangUp', 'f_hang', 'b_hang'}


def find_hands(rgba, ppm):
    """Raised hands from the arms: each navy sleeve's top is a cuff, and the arm's top end within a fist of it is the
    fist (glove colours vary too much between renders to find by colour).
    -> ([[x, y], [x, y]] fist centres, y just above the fists) or None."""
    a = rgba[..., 3] > 128
    r, g, b = [rgba[..., i].astype(int) for i in range(3)]
    navy = a & (b > r + 32) & (b > g + 16) & (b > 50) & (g < 100) & (r < 80)
    rows = np.nonzero(navy.any(axis=1))[0]
    if len(rows) == 0:
        return None
    fist = 0.17 * ppm
    w = a.shape[1]
    # Arms are narrow columns; a blue-grey handle bar drawn across the fists is one wide run: step down past it.
    groups, y = [], int(rows.min())
    for y in range(int(rows.min()), int(rows.min() + 0.6 * ppm), 3):
        band = navy[y:y + max(8, int(0.25 * ppm))]
        cols_on = np.nonzero(band.any(axis=0))[0]
        groups = []
        for c in cols_on:
            if groups and c - groups[-1][-1] <= 3:
                groups[-1].append(c)
            else:
                groups.append([c])
        groups = [gp for gp in groups if len(gp) >= 3]
        if groups and max(len(gp) for gp in groups) < 0.45 * w:
            break
    if not groups:
        return None
    groups.sort(key=len, reverse=True)
    groups = sorted(groups[:2], key=lambda gp: gp[0])
    hands, wrists = [], []
    for gp in groups:
        wy = y + int(np.nonzero(navy[y:, gp[0]:gp[-1] + 1].any(axis=1))[0].min())
        # The fist is the top end of the arm: the first opaque row in the arm's columns within a fist of the cuff.
        y0 = max(0, int(wy - 1.3 * fist))
        col = a[y0:wy + 1, gp[0]:gp[-1] + 1]
        t = y0 + int(np.nonzero(col.any(axis=1))[0].min()) if col.any() else wy
        hy = t + 0.45 * fist
        ys, xs = np.nonzero(a[t:int(hy) + 1, gp[0]:gp[-1] + 1])
        hx = float(xs.mean() + gp[0]) if len(xs) else float((gp[0] + gp[-1]) / 2)
        hands.append([hx, hy])
        wrists.append(wy)
    if len(hands) == 1:
        hands = [hands[0], list(hands[0])]
    return hands, float(min(wrists) - 1.1 * fist)


def strip_bar(rgba, ppm):
    """Erase everything above the fists (the drawn handle) and trim the empty rows."""
    found = find_hands(rgba, ppm)
    if not found:
        return rgba
    cut = int(found[1])
    if cut <= 0:
        return rgba
    rgba = rgba.copy()
    rgba[:cut] = 0
    rgba = keep_figure(rgba)
    ys = np.nonzero(rgba[..., 3] > 40)[0]
    return rgba[ys.min():ys.max() + 1]


def anchors(rgba, tag, ppm):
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
    found = find_hands(rgba, ppm) if tag == 'up' else None
    if found:
        hands = found[0]
        out['hands'] = hands
        # The pivot under the pulley: exactly between the two fists.
        out['grip'] = [(hands[0][0] + hands[1][0]) / 2, (hands[0][1] + hands[1][1]) / 2]
    elif tag == 'up':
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
        # The launcher is the orange mass in front of the body: its rightmost (screen-right = forward) point, then
        # along that row to the end of the barrel's grey tip.
        oy, ox = np.nonzero(orange[:, int(w * 0.45):])
        if len(ox):
            i = np.argmax(ox)
            mx, my = int(ox[i] + int(w * 0.45)), int(oy[i])
            while mx + 1 < w and a[my, mx + 1]:
                mx += 1
            out['muzzle'] = [float(mx), float(my)]
    # Shoulders: about a third of a helmet below the helmet centre.
    out['shoulder'] = [hx, hy + 0.09 * h]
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
    return places, y + shelf


def build_character(cid, look, debug):
    folder = os.path.join(RAW, cid)
    height_k = BUILD_HEIGHT[look['build']]
    cut = []
    for name, cols, rows, frames in SHEETS:
        cells = cut_sheet(os.path.join(folder, name), cols, rows)
        ref_i, ref_m = REFS[name]
        cut.append((frames, cells, body_height(cells[ref_i]) / (ref_m * height_k)))

    ppm = MAX_PPM
    while True:
        out_frames = []
        for frames, cells, ppm_src in cut:
            k = ppm / ppm_src
            for (fname, tag), cell in zip(frames, cells):
                img = Image.fromarray(cell)
                w, h = max(1, round(img.width * k)), max(1, round(img.height * k))
                arr = clean(np.array(img.resize((w, h), Image.LANCZOS)))
                if fname in BAR_FRAMES:
                    arr = strip_bar(arr, ppm)
                out_frames.append((fname, tag, arr))
        places, used = pack(out_frames)
        if used <= ATLAS_H or ppm <= 60:
            break
        ppm -= 5

    atlas = np.zeros((ATLAS_H, ATLAS_W, 4), dtype=np.uint8)
    meta = {'size': [ATLAS_W, ATLAS_H], 'ppm': ppm, 'file': f'assets/images/sprites/{cid}.{EXT}', 'frames': {}}
    for i, (fname, tag, arr) in enumerate(out_frames):
        px, py = places[i]
        h, w = arr.shape[:2]
        atlas[py:py + h, px:px + w] = arr
        entry = {'x': px, 'y': py, 'w': w, 'h': h}
        for key, val in anchors(arr, tag, ppm).items():
            entry[key] = [[round(q[0], 1), round(q[1], 1)] for q in val] if key == 'hands' else [round(val[0], 1), round(val[1], 1)]
        meta['frames'][fname] = entry

    atlas = bleed(atlas)
    img = Image.fromarray(atlas)
    path = os.path.join(OUT_DIR, f'{cid}.{EXT}')
    img.save(path, 'WEBP', quality=WEBP_QUALITY, alpha_quality=WEBP_ALPHA_QUALITY, method=6)
    print(f'{cid:>4}: {ATLAS_W}x{ATLAS_H}, {len(out_frames)} frames, {ppm} px/m, {os.path.getsize(path) // 1024} KB')

    if debug:
        bg = Image.new('RGBA', img.size, (40, 44, 52, 255))
        bg.alpha_composite(Image.open(path).convert('RGBA'))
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
    args = sys.argv[1:]
    debug = None
    if '--debug' in args:
        debug = args[args.index('--debug') + 1]
        os.makedirs(debug, exist_ok=True)
        args = [a for a in args if a not in ('--debug', debug)]
    with open(os.path.join(ROOT, 'js', 'data', 'crew.json')) as f:
        crew = json.load(f)
    looks = {'op': crew['operator'], **crew['divers']}
    os.makedirs(OUT_DIR, exist_ok=True)

    # Rebuilding some characters keeps the others' entries.
    meta = {'ppm': MAX_PPM, 'fallback': 'op', 'chars': {}}
    if args and os.path.exists(OUT_JSON):
        with open(OUT_JSON) as f:
            meta['chars'] = {k: v for k, v in json.load(f).get('chars', {}).items() if v.get('file', '').endswith(EXT)}
    for cid, look in looks.items():
        if args and cid not in args:
            continue
        if not all(os.path.exists(os.path.join(RAW, cid, s[0])) for s in SHEETS):
            print(f'{cid:>4}: sheets not generated yet, uses the fallback')
            continue
        meta['chars'][cid] = build_character(cid, look, debug)
    if 'op' not in meta['chars']:
        raise SystemExit('the fallback character (op) is required')
    meta['chars'] = {k: meta['chars'][k] for k in looks if k in meta['chars']}

    with open(OUT_JSON, 'w') as f:
        json.dump(meta, f, separators=(',', ':'))
        f.write('\n')
    # file:// pages cannot upload image files into WebGL (they count as cross-origin), so the same atlases also
    # ship as data URIs in a small classic script that the game loads only when opened from disk.
    with open(OUT_JS, 'w') as f:
        f.write('// Generated by tools/sprites/build_atlas.py. Crew sprite atlases as data URIs for file:// play.\n')
        f.write('window.LLR_SPRITES = {\n')
        for cid in meta['chars']:
            with open(os.path.join(OUT_DIR, f'{cid}.{EXT}'), 'rb') as img:
                f.write(f'  "{cid}": "data:image/{EXT};base64,{base64.b64encode(img.read()).decode()}",\n')
        f.write('};\n')
    # Atlases of the old format go.
    for name in os.listdir(OUT_DIR):
        if name.endswith('.png'):
            os.remove(os.path.join(OUT_DIR, name))
    total = sum(os.path.getsize(os.path.join(OUT_DIR, f'{c}.{EXT}')) for c in meta['chars'])
    print(f'{len(meta["chars"])} characters, {total // 1024} KB of atlases -> {os.path.relpath(OUT_DIR, ROOT)}/')


if __name__ == '__main__':
    main()
