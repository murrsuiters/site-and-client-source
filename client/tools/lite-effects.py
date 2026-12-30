#!/usr/bin/env python3
"""The light client's pictures for effects, from the full client's own files: client/web/lite/fx.

Browsers can't read .dds, so the particle pictures (client/engine/webclient/content/textures/particles) become .webp under their own names,
and the 25 pictures of moving water's bumps (PlatformContent/pc/textures/water) two sheets, the full size and all the smaller ones.

  python3 client/tools/lite-effects.py

Needs Pillow and texture2ddecoder (pip install pillow texture2ddecoder).
"""
import os
import struct

from PIL import Image
import texture2ddecoder

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
CLIENT = os.path.join(ROOT, "client", "engine", "webclient")
OUT = os.path.join(ROOT, "client", "web", "lite", "fx")
WATER = 256  # pixels a side (a phone makes them half that)


def picture(path):
    data = open(path, "rb").read()
    height, width = struct.unpack_from("<2I", data, 12)
    if data[84:88] != b"DXT5":
        raise ValueError(f"{path}: {data[84:88]}")
    return Image.frombytes("RGBA", (width, height), texture2ddecoder.decode_bc3(data[128:], width, height), "raw", "BGRA")


os.makedirs(OUT, exist_ok=True)
folder = os.path.join(CLIENT, "content", "textures", "particles")
for name in sorted(os.listdir(folder)):
    if name.endswith("_main.dds"):
        picture(os.path.join(folder, name)).save(os.path.join(OUT, name.replace(".dds", ".webp")), quality=90, exact=True)


def level(path, k):
    """One of the smaller sizes the file itself holds: they get rougher (red), so they are not what halving would make."""
    data = open(path, "rb").read()
    at, side = 128, WATER
    for _ in range(k):
        at += max(1, side // 4) ** 2 * 16
        side //= 2
    whole = max(4, side)
    red, up, _, right = Image.frombytes("RGBA", (whole, whole), texture2ddecoder.decode_bc3(data[at:at + (whole // 4) ** 2 * 16], whole, whole), "raw", "BGRA").crop((0, 0, side, side)).split()
    return right, up, red


# Water's bumps: right (kept in alpha), up (green) and how rough it is (red: 41 all over in the big ones), as grey pictures side by side.
big = Image.new("L", (WATER * 5 * 2, WATER * 5))  # the full size: right, up
small = Image.new("L", (192 * 5 * 3, 128 * 5), 128)  # each its smaller sizes: 128 at the left, 64 and less below each other
for i in range(25):
    file = os.path.join(CLIENT, "PlatformContent", "pc", "textures", "water", f"normal_{i + 1:02d}.dds")
    x, y = i % 5, i // 5
    for k, grey in enumerate(level(file, 0)[:2]):
        big.paste(grey, ((k * 5 + x) * WATER, y * WATER))
    for size in range(1, 9):
        side = WATER >> size
        for k, grey in enumerate(level(file, size)):
            small.paste(grey, ((k * 5 + x) * 192 + (128 if size > 1 else 0), y * 128 + (128 - side * 2 if size > 1 else 0)))
big.convert("RGB").save(os.path.join(OUT, "water-big.webp"), quality=75, method=6)
small.convert("RGB").save(os.path.join(OUT, "water-small.webp"), quality=85, method=6)
