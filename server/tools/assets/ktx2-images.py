#!/usr/bin/env python3
"""Compressed copies of image assets, as Roblox's asset delivery makes them.

The web client asks for every image as a KTX2 texture (format ktx2, major
version 8, a fidelity that says which mip levels). Roblox serves those only
to signed-in accounts, so the asset store had only the PNG/JPEG and the
client decoded it to 4 bytes per pixel in its WASM heap and on the GPU (a
GOATED(ECH) join: ~250 MB of textures, and decoding them raised the heap's
high-water mark by ~200 MB for good, since WASM memory is never returned).
This makes the same files Roblox does: BC3 (DXT5) blocks, a mip chain,
each level zstd-compressed, with Roblox's key/value metadata, at most
1024 px a side (power-of-two sizes), one file per tier the client asks for
(TIERS). BC3 is 1 byte per pixel, and with tiers the client loads an image
at full size only where it is seen up close.

They are stored as representations of the image in assets/index.json
(reps[id]["ktx2/8//////AE="] ...) and served by gameserver/asset-store.mjs
and the site (sent with website/tools/site-sync.mjs).

  python3 tools/assets/ktx2-images.py [--ids 1,2,3] [--limit N] [--jobs N] [--force] [--etc2]

--etc2 makes the ETC2 (RGBA8) version of every tier instead, for GPUs without BC (iPhones before the 15 Pro, most phones): the
fidelity is the BC one's with 0x10 added to its last byte ("/////AE=" -> "/////BE="), which is what the engine asks for then.
Used for the images Roblox does not hand out as ETC2 without a login (tools/assets/etc2-reps.mjs gets the ones it does).

Needs Pillow and zstandard (pip install pillow zstandard), and etcpak for --etc2 (pip install etcpak).
"""
import argparse
import base64
import hashlib
import io
import json
import math
import multiprocessing
import os
import struct
import sys

from PIL import Image
import zstandard

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
ASSETS = os.path.join(ROOT, "assets")
INDEX = os.path.join(ASSETS, "index.json")
MAX_SIDE = 1024
VK_FORMAT_BC3_UNORM_BLOCK = 137
VK_FORMAT_ETC2_R8G8B8A8_UNORM_BLOCK = 151
SUPERCOMPRESSION_ZSTD = 2
# The data format descriptor of Roblox's BC3 textures, as they send it.
DFD = bytes.fromhex("3c00000000000000020038008201010003030000100000000000000000003f0f0000000000000000ffffffff40003f000000000000000000ffffffff")
# The data format descriptor of Roblox's ETC2 RGBA8 textures, as they send it (a file of asset 1028847 at fidelity /////BE=).
DFD_ETC2 = bytes.fromhex("3c0000000000000002003800a1010100030300001000000000000000000" "03f0f0000000000000000ffffffff40003f020000000000000000ffffffff")
IDENTIFIER = bytes([0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A])


def pow2(n):
    """The power of two nearest n (4 to MAX_SIDE)."""
    return max(4, min(MAX_SIDE, 2 ** round(math.log2(max(1, n)))))


def bc3(image):
    """BC3 blocks of an RGBA image (Pillow's DDS writer, header dropped)."""
    out = io.BytesIO()
    image.save(out, "DDS", pixel_format="DXT5")
    data = out.getvalue()
    expected = max(1, (image.width + 3) // 4) * max(1, (image.height + 3) // 4) * 16
    blocks = data[len(data) - expected:]
    if len(blocks) != expected:
        raise ValueError(f"BC3 level {image.size}: {len(blocks)} bytes, expected {expected}")
    return blocks


def etc2(image):
    """ETC2 RGBA8 blocks of an RGBA image (etcpak), padded to whole 4x4 blocks."""
    import etcpak
    bw, bh = max(1, (image.width + 3) // 4) * 4, max(1, (image.height + 3) // 4) * 4
    if (bw, bh) != image.size:
        canvas = Image.new("RGBA", (bw, bh))
        canvas.paste(image, (0, 0))
        image = canvas
    blocks = bytes(etcpak.compress_etc2_rgba(image.tobytes(), bw, bh))
    expected = (bw // 4) * (bh // 4) * 16
    if len(blocks) != expected:
        raise ValueError(f"ETC2 level {image.size}: {len(blocks)} bytes, expected {expected}")
    return blocks


def flagged(fidelity):
    """The ETC2 fidelity of a BC one: 0x10 added to the last of its 5 bytes."""
    raw = bytearray(base64.b64decode(fidelity))
    raw[4] |= 0x10
    return base64.b64encode(bytes(raw)).decode()


def kvd(entries):
    """KTX2 key/value data: sorted keys, 4-byte padding. Values end in two
    NULs, the pack ranges in one, as in Roblox's files."""
    out = b""
    for key in sorted(entries):
        ending = b"\0" if key.startswith("pack") else b"\0\0"
        body = key.encode() + b"\0" + str(entries[key]).encode() + ending
        entry = struct.pack("<I", len(body)) + body
        out += entry + b"\0" * (-len(entry) % 4)
    return out


# Fidelities the client asks images for: "/////A" + the tier. WebGPU starts
# at tier 1 and asks for higher ones as a texture needs them on screen
# (texture streaming); WebGL asks for everything (tier 9). As with Roblox's
# texture packs (fidelity = map set and tier << 6): tier 1 is 32 px and the
# levels below it, 2 is 256, 128 and 64 px, 3 is 512 px, 4 is 1024 px. Each
# tier's file says which levels every tier holds (pack_0 ... pack_3: "first
# level,count") and which one it is (packIndex); without that the client
# takes the first tier for the whole image and never asks for more.
PACKS = [(32, 1), (256, 64), (512, 512), (1024, 1024)]
TIERS = {"/////AE=": 0, "/////AI=": 1, "/////AM=": 2, "/////AQ=": 3, "/////Ak=": None}


def ktx2(datas, raws, sizes, meta, vk_format=VK_FORMAT_BC3_UNORM_BLOCK, dfd=None):
    """A KTX2 file of these levels (largest first): BC3 (or ETC2 with vk_format/dfd), zstd per level, smallest stored first."""
    DFD_ = dfd or DFD
    levels = len(datas)
    kv = kvd(meta)
    dfd_offset = 80 + 24 * levels
    kvd_offset = dfd_offset + len(DFD_)
    at = kvd_offset + len(kv)
    offsets = [0] * levels
    for level in reversed(range(levels)):
        offsets[level] = at
        at += len(datas[level])
    out = bytearray()
    out += IDENTIFIER
    out += struct.pack("<9I", vk_format, 1, sizes[0][0], sizes[0][1], 0, 0, 1, levels, SUPERCOMPRESSION_ZSTD)
    out += struct.pack("<4I2Q", dfd_offset, len(DFD_), kvd_offset, len(kv), 0, 0)
    for level in range(levels):
        out += struct.pack("<3Q", offsets[level], len(datas[level]), raws[level])
    out += DFD_
    out += kv
    for level in reversed(range(levels)):
        out += datas[level]
    assert len(out) == at
    return bytes(out)


def make_ktx2(source_bytes, use_etc2=False):
    """{fidelity: KTX2 bytes} for every tier, the transcoded size and the original size."""
    image = Image.open(io.BytesIO(source_bytes))
    image.load()
    image = image.convert("RGBA")
    original = image.size
    width, height = pow2(original[0]), pow2(original[1])
    count = int(math.log2(max(width, height))) + 1
    compressor = zstandard.ZstdCompressor(level=12)
    datas, raws, sizes = [], [], []
    base = image.resize((width, height), Image.LANCZOS)
    for level in range(count):
        size = (max(1, width >> level), max(1, height >> level))
        level_image = base if level == 0 else image.resize(size, Image.LANCZOS)
        raw = etc2(level_image) if use_etc2 else bc3(level_image)
        raws.append(len(raw))
        datas.append(compressor.compress(raw))
        sizes.append(size)
    # Average colours of the transcoded image (Roblox's metadata).
    sums = [0, 0, 0, 0]
    weighted = [0, 0, 0]
    pixels = list(base.get_flattened_data()) if hasattr(base, "get_flattened_data") else list(base.getdata())
    for r, g, b, a in pixels:
        sums[0] += r; sums[1] += g; sums[2] += b; sums[3] += a
        weighted[0] += r * a; weighted[1] += g * a; weighted[2] += b * a
    n = len(pixels)
    alpha_total = sums[3] or 1
    meta = {
        "RobloxOriginalHeight": original[1],
        "RobloxOriginalWidth": original[0],
        "acrVersion": 8,
        "avgAlpha": round(sums[3] / n),
        "avgBlue": round(sums[2] / n),
        "avgGreen": round(sums[1] / n),
        "avgRed": round(sums[0] / n),
        "colorSpace": "Gamma2RGB",
        "constantColor": 0,
        "contentHash": hashlib.md5(source_bytes).hexdigest(),
        "transcodedHeight": height,
        "transcodedWidth": width,
        "weightedAvgBlue": round(weighted[2] / alpha_total),
        "weightedAvgGreen": round(weighted[1] / alpha_total),
        "weightedAvgRed": round(weighted[0] / alpha_total),
    }
    side = max(width, height)
    # The packs this image has: (first level, count), largest-level pack last.
    packs = []
    for top, bottom in PACKS:
        if packs and side < bottom:
            break
        first = int(math.log2(side / min(top, side)))
        last = count - 1 if bottom == 1 else int(math.log2(side / bottom))
        packs.append((first, last - first + 1))
    pack_meta = {f"pack_{i}": f"{first},{n}" for i, (first, n) in enumerate(packs)}
    files = {}
    for fidelity, tier in TIERS.items():
        if tier is None:
            pick, extra = range(count), {}
        else:
            # A smaller image's higher tiers are its largest level.
            index = min(tier, len(packs) - 1)
            first, n = packs[index]
            pick, extra = range(first, first + n), {"packIndex": index, **pack_meta}
        files[flagged(fidelity) if use_etc2 else fidelity] = ktx2([datas[i] for i in pick], [raws[i] for i in pick], [sizes[i] for i in pick], {**meta, **extra},
                                                             *( (VK_FORMAT_ETC2_R8G8B8A8_UNORM_BLOCK, DFD_ETC2) if use_etc2 else () ))
    return files, (width, height), original


def convert(job):
    """(asset id, blob path) -> (asset id, files, size, original) or (asset id, error)."""
    asset_id, path, use_etc2 = job
    try:
        with open(path, "rb") as f:
            source = f.read()
        if not (source[:8] == b"\x89PNG\r\n\x1a\n" or source[:3] == b"\xff\xd8\xff"):
            return asset_id, None
        files, size, original = make_ktx2(source, use_etc2)
        return asset_id, (files, size, original)
    except Exception as error:  # a broken image stays a PNG
        return asset_id, str(error)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--ids", help="comma-separated image asset ids (default: every image in the store)")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    parser.add_argument("--force", action="store_true", help="remake ones already made")
    parser.add_argument("--etc2", action="store_true", help="make the ETC2 versions (for GPUs without BC) instead of BC3")
    args = parser.parse_args()
    with open(INDEX, encoding="utf8") as f:
        index = json.load(f)
    index.setdefault("reps", {})
    if args.ids:
        ids = [x.strip() for x in args.ids.split(",") if x.strip()]
    else:
        ids = [i for i, e in index["ids"].items() if e.get("assetTypeId") == 1]
    jobs = []
    skipped = 0
    for asset_id in ids:
        entry = index["ids"].get(asset_id)
        if not entry:
            continue
        wanted = [("ktx2/8/" + (flagged(f) if args.etc2 else f)) for f in TIERS]
        if not args.force and all(key in index["reps"].get(asset_id, {}) for key in (wanted if args.etc2 else wanted[:1])):
            skipped += 1
            continue
        jobs.append((asset_id, os.path.join(ASSETS, "blobs", entry["hash"]), args.etc2))
    if args.limit:
        jobs = jobs[:args.limit]
    made = failed = 0
    before = after = 0
    with multiprocessing.Pool(args.jobs) as pool:
        for asset_id, result in pool.imap_unordered(convert, jobs, chunksize=4):
            if result is None:
                skipped += 1
                continue
            if isinstance(result, str):
                print(f"{asset_id}: {result}", file=sys.stderr)
                failed += 1
                continue
            files, size, original = result
            for fidelity, data in files.items():
                digest = hashlib.md5(data).hexdigest()
                with open(os.path.join(ASSETS, "blobs", digest), "wb") as f:
                    f.write(data)
                index["reps"].setdefault(asset_id, {})["ktx2/8/" + fidelity] = {
                    "hash": digest, "size": len(data),
                    "specifier": {"format": "ktx2", "majorVersion": "8", "fidelity": fidelity},
                }
            made += 1
            before += original[0] * original[1] * 4
            after += size[0] * size[1] * 4 // 3  # BC3 with mips: 1 byte per pixel, a third more for mips
            if made % 200 == 0:
                print(f"{made} of {len(jobs)} made")
                # Another writer (Setup, site sync) may have changed the index meanwhile.
                save(index)
    save(index)
    print(f"made {made}, skipped {skipped}, failed {failed}; decoded size {before / 1048576:.0f} MB -> {after / 1048576:.0f} MB as BC3")


def save(index):
    with open(INDEX, encoding="utf8") as f:
        current = json.load(f)
    current.setdefault("reps", {})
    for asset_id, reps in index["reps"].items():
        for key, rep in reps.items():
            if key.startswith(("ktx2/8//////A", "ktx2/8//////B")):
                current["reps"].setdefault(asset_id, {})[key] = rep
    with open(INDEX + ".tmp", "w", encoding="utf8") as f:
        json.dump(current, f, indent=1)
    os.replace(INDEX + ".tmp", INDEX)


if __name__ == "__main__":
    main()
