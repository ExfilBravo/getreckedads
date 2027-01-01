# Makes every icon size from the pictures scene.py draws, plus the hand-drawn 16 px ones.
# 16 px is the real toolbar size on a normal screen; shrinking the picture that far turns the
# X eyes to mush, so that size is drawn pixel by pixel below.
#
#   python tools/logo/icons.py        (needs numpy; the Python inside Blender has it)
#
# Reads .build/logo-masters/, writes src/static/icons/ and tools/logo/logo-1024.png.
import os
import struct
import zlib

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MASTERS = os.path.join(ROOT, ".build", "logo-masters")
ICONS = os.path.join(ROOT, "src", "static", "icons")

# One letter per pixel; "." is see-through. Lower case is the lighter or shaded neighbour.
COLOURS = {
    "R": "f5391c", "r": "ff6a4d", "W": "fbf9f5", "w": "dcdbe2", "K": "1b1e36", "k": "4a4d66", "X": "14172c", "P": "ff5f7a", "p": "d63a58",
    "G": "787883", "g": "93939e", "F": "d0d0d7", "f": "b2b2bc", "E": "25252e", "O": "4b4b55",
}
ON_16 = """
.rrrrrrr........
rRRRRRRRr.rrrrr.
RWRWRRRRK.RRRRRR
RRRRRRRRRKRRRRRR
kWWWWWWWKWWWWWWk
kWXXWXXWWXXWXXWk
kWWXXXWWWWXXXWWk
kWWWXWWWWWWXWWWk
kWWXXXWWWWXXXWWk
kWXXWXXWWXXWXXWk
kWWWWWWWWWWWWWWk
kWWXXXXXWWWWWWWk
kWWWWWWXXXXXXWWk
kWWWWWWWPPPWWWWk
kwwwwwwwPPPwwwwk
.kkkkkkkkpkkkkk.
"""
OFF_16 = """
.gggggggggggggg.
gGGGGGGGGGGGGGGG
GFGFGGGGGGGGGGGG
GGGGGGGGGGGGGGGG
OFFFFFFFFFFFFFFO
OFFFEEFFFFEEFFFO
OFFEEFEFFEEFEFFO
OFFEEEEFFEEEEFFO
OFFEEEEFFEEEEFFO
OFFFEEFFFFEEFFFO
OFFFFFFFFFFFFFFO
OFFFEFFFFFFEFFFO
OFFFFEEEEEEFFFFO
OFFFFFFFFFFFFFFO
OffffffffffffffO
.OOOOOOOOOOOOOO.
"""
# size: (picture, space around it, sharpening)
ON = {32: ("small", 0.0, 0.3), 48: ("medium", 0.01, 0.2), 64: ("medium", 0.01, 0.12), 96: ("medium", 0.015, 0.06), 128: ("medium", 0.015, 0.0), 256: ("big", 0.015, 0.0)}
OFF = {32: ("off-small", 0.0, 0.3), 64: ("off", 0.01, 0.12), 128: ("off", 0.015, 0.0)}


def drawn(art):
    rows = art.split()
    assert len(rows) == 16 and all(len(r) == 16 for r in rows)
    a = np.zeros((16, 16, 4))
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch != ".":
                a[y, x] = [int(COLOURS[ch][i:i + 2], 16) / 255 for i in (0, 2, 4)] + [1]
    return a


# ------------------------------------------------------------------ PNG in and out
def paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = np.abs(p - a), np.abs(p - b), np.abs(p - c)
    return np.where((pa <= pb) & (pa <= pc), a, np.where(pb <= pc, b, c))


def read_png(path):
    d = open(path, "rb").read()
    i, data = 8, b""
    while i < len(d):
        n, kind = struct.unpack(">I4s", d[i:i + 8])
        if kind == b"IHDR":
            w, h, depth, colour = struct.unpack(">IIBB", d[i + 8:i + 18])
        elif kind == b"IDAT":
            data += d[i + 8:i + 8 + n]
        i += 12 + n
    assert (depth, colour) == (8, 6), "expected 8-bit RGBA"
    raw = np.frombuffer(zlib.decompress(data), np.uint8).reshape(h, 1 + w * 4)
    out = np.zeros((h + 1, w + 1, 4), np.int32)  # a spare row and column of zeros
    for y in range(h):
        f, line, up = raw[y, 0], raw[y, 1:].reshape(w, 4).astype(np.int32), out[y]
        row = out[y + 1]
        if f == 0:
            row[1:] = line
        elif f == 1:
            row[1:] = np.cumsum(line, axis=0) & 255
        elif f == 2:
            row[1:] = (line + up[1:]) & 255
        else:
            r, u = [0] * 4 + line.ravel().tolist(), up.ravel().tolist()  # plain numbers: much faster here
            for i in range(4, len(r)):
                a, b, c = r[i - 4], u[i], u[i - 4]
                if f == 3:
                    guess = (a + b) >> 1
                else:
                    pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - c - c)
                    guess = a if pa <= pb and pa <= pc else b if pb <= pc else c
                r[i] = (r[i] + guess) & 255
            row[:] = np.array(r).reshape(w + 1, 4)
    return out[1:, 1:] / 255.0


def write_png(path, a):
    a = np.round(np.clip(a, 0, 1) * 255).astype(np.int32)
    a[a[..., 3] == 0] = 0
    h, w = a.shape[:2]
    p = np.zeros((h + 1, w + 1, 4), np.int32)
    p[1:, 1:] = a
    left, up, corner = p[1:, :-1], p[:-1, 1:], p[:-1, :-1]
    ways = [(a - g) & 255 for g in (0, left, up, (left + up) >> 1, paeth(left, up, corner))]
    rows = b""
    for y in range(h):  # the filter that leaves the smallest numbers packs best
        k = min(range(5), key=lambda i: int(np.minimum(ways[i][y], 256 - ways[i][y]).sum()))
        rows += bytes([k]) + ways[k][y].astype(np.uint8).tobytes()

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))
    print(f"{os.path.relpath(path, ROOT)}  {os.path.getsize(path) / 1024:.1f} KB")


# ------------------------------------------------------------------ resizing
def to_light(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_screen(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 0, None) ** (1 / 2.4) - 0.055)


def fit(a, n, space=0.0, sharpen=0.0):
    """trim to the drawing, centre it in an n x n square and average in real light, not in screen values."""
    ys, xs = np.where(a[..., 3] > 0.06)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    side = max(y1 - y0, x1 - x0) * (1 + 2 * space)
    flat = np.pad(np.dstack([to_light(a[..., :3]) * a[..., 3:], a[..., 3]]), ((1, 2), (1, 2), (0, 0)))
    k = max(2, min(8, 2048 // n))  # samples per pixel, each way
    t = ((np.arange(n * k) + 0.5) / (n * k) - 0.5) * side + 0.5
    H, W = flat.shape[:2]
    Y, X = np.clip(t + (y0 + y1) / 2, 0, H - 2.001), np.clip(t + (x0 + x1) / 2, 0, W - 2.001)
    yi, xi = Y.astype(int), X.astype(int)
    fy, fx = (Y - yi)[:, None, None], (X - xi)[None, :, None]
    r = (flat[np.ix_(yi, xi)] * (1 - fy) * (1 - fx) + flat[np.ix_(yi + 1, xi)] * fy * (1 - fx)
         + flat[np.ix_(yi, xi + 1)] * (1 - fy) * fx + flat[np.ix_(yi + 1, xi + 1)] * fy * fx)
    r = r.reshape(n, k, n, k, 4).mean(axis=(1, 3))
    alpha = r[..., 3:]
    c = to_screen(r[..., :3] / np.maximum(alpha, 1e-4))
    if sharpen:
        q = np.pad(np.dstack([c * alpha, alpha]), ((1, 1), (1, 1), (0, 0)), mode="edge")
        blur = sum(q[1 + dy:n + 1 + dy, 1 + dx:n + 1 + dx] * (2 - abs(dy)) * (2 - abs(dx)) for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 16
        c = c + (c - blur[..., :3] / np.maximum(blur[..., 3:], 1e-3)) * sharpen * 1.6
    return np.dstack([np.clip(c, 0, 1), alpha[..., 0]])


if __name__ == "__main__":
    os.makedirs(ICONS, exist_ok=True)
    pictures = {name: read_png(os.path.join(MASTERS, name + ".png")) for name in {p for p, _, _ in (*ON.values(), *OFF.values())}}
    write_png(os.path.join(ICONS, "icon-16.png"), drawn(ON_16))
    write_png(os.path.join(ICONS, "icon-off-16.png"), drawn(OFF_16))
    for prefix, sizes in (("icon", ON), ("icon-off", OFF)):
        for n, (name, space, sharpen) in sizes.items():
            write_png(os.path.join(ICONS, f"{prefix}-{n}.png"), fit(pictures[name], n, space, sharpen))
    write_png(os.path.join(ROOT, "tools", "logo", "logo-1024.png"), fit(pictures["big"], 1024, 0.02))
