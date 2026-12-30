#!/usr/bin/env python3
"""Roblox's 2022 material textures for the lite client: client/web/lite/m/<layer>.webp (colour; alpha = how much
the part's colour shows) and <layer>-n.webp (red and green of the normal, blue: how rough, alpha: 1 - how metallic, or for terrain's
materials how high the grain stands).

  pip install pillow zstandard texture2ddecoder
  python3 client/tools/lite-materials.py [cache folder]

From assets/ where the store holds the pack, from Roblox (no login) otherwise.
"""
import gzip, json, os, struct, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
import texture2ddecoder as decoder, zstandard
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
CACHE = sys.argv[1] if len(sys.argv) > 1 else "/tmp/lite-materials"
OUT = os.path.join(ROOT, "client", "web", "lite", "m")
# Layer -> texture pack: parts and terrain tops share one; "Side" is terrain's own steep face.
PACKS = dict(Wood=9920625499, WoodPlanks=9920626896, Marble=9873292869, Slate=9920600052, Concrete=9920484334, Granite=9920550720, Brick=9920482992, Pebble=9920581197,
             Cobblestone=9919719550, Rock=10129366149, Sandstone=9920596353, CorrodedMetal=9920589512, Metal=9920574966, Fabric=9920517963, Grass=9920552044,
             LeafyGrass=9920558145, Sand=9920591862, Snow=9920620451, Mud=9920578676, Ground=9920554695, Asphalt=9930003180, Salt=9920590478, Ice=9920556429,
             Glacier=9920518995, Limestone=9920561624, Basalt=9920482224, Pavement=9920580094, CrackedLava=9920485426,
             GrassSide=9932815429, SlateSide=9920614301, SandSide=9920592389, SandstoneSide=9920628394, SnowSide=9920621070, IceSide=9920556887,
             GlacierSide=9920520478, LimestoneSide=9920562806, AsphaltSide=9930005889, Foil=9873266399, DiamondPlate=10237721036,
             Cardboard=14108654559, Carpet=14108663921, CeramicTiles=17429458668, ClayRoofTiles=18147685875, RoofShingles=91579661064923, Leather=14108671010,
             Plaster=14108672569, Rubber=14108675388)
TERRAIN = set("Grass Slate Concrete Brick Sand WoodPlanks Rock Glacier Snow Sandstone Mud Basalt Ground Asphalt Cobblestone Ice LeafyGrass Salt Limestone Pavement".split())
COLOUR, BUMPS, SHINE = "AMA=", "IMA=", "QMA="  # 512 pixels
store = json.load(open(os.path.join(ROOT, "server", "assets", "index.json")))["reps"]


def fetch(pack, fidelity):
    for turn in range(6):  # (Roblox answers 503 now and then)
        try:
            return ask(pack, fidelity)
        except (urllib.error.URLError, TimeoutError) as error:
            if turn == 5:
                raise
            time.sleep(1 + turn)


def ask(pack, fidelity):
    held = store.get(str(pack), {}).get(f"ktx2/8/{fidelity}")
    if held:
        return open(os.path.join(ROOT, "server", "assets", "blobs", held["hash"]), "rb").read()
    path = os.path.join(CACHE, f"{pack}-{fidelity[:3]}.ktx2")
    if not os.path.exists(path):
        body = {"assets": [{"requestId": "0", "asset": {"assetId": pack}, "version": {"stable": {}}, "assetType": "TexturePack",
                            "representation": {"priorityList": [{"format": "ktx2", "majorVersion": "8", "fidelity": fidelity}], "doNotFallbackToBaseline": True}}]}
        request = urllib.request.Request("https://assetdelivery.roblox.com/v3/assets/batch", json.dumps(body).encode(), {"Content-Type": "application/json", "User-Agent": "Roblox/WinInet"})
        answer = json.load(urllib.request.urlopen(request, timeout=30))["assets"][0]
        if not answer.get("location"):
            return None
        data = urllib.request.urlopen(answer["location"], timeout=30).read()
        os.makedirs(CACHE, exist_ok=True)
        open(path, "wb").write(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)
    return open(path, "rb").read()


def decode(b):
    kind, _, w, h = struct.unpack_from("<4I", b, 12)
    offset, length, size = struct.unpack_from("<3Q", b, 80)
    data = zstandard.ZstdDecompressor().decompress(b[offset:offset + length], max_output_size=size)
    f = decoder.decode_bc1 if kind in (131, 132, 133, 134) else decoder.decode_bc3 if kind in (137, 138) else decoder.decode_bc7
    return Image.frombytes("RGBA", (w, h), f(data, w, h), "raw", "BGRA")


def make(job):
    name, pack, fidelity, suffix = job
    path = os.path.join(OUT, f"{name}{suffix}.webp")
    if os.path.exists(path) and os.path.getsize(path):
        return
    b = fetch(pack, fidelity)
    if not b and suffix:  # no bumps: flat, for its roughness
        image = Image.new("RGBA", (512, 512), (0, 128, 0, 128))
    elif not b:
        return print(name, pack, suffix or "colour", "not given")
    else:
        image = decode(b)
    if suffix:  # x is kept in alpha, y in green; metal and roughness in the red and green of a third picture
        r, g, _, a = image.split()
        s = fetch(pack, SHINE)
        metal, rough, embers, grain = decode(s).split() if s else (Image.new("L", image.size, v) for v in (0, 200, 0, 255))
        if name == "CrackedLava":  # (it has no metal: where it glows is kept there)
            metal = embers
        elif name.removesuffix("Side") in TERRAIN:  # (nor have these: how high their grain stands, for look.js, "laid")
            metal = grain.point(lambda v: 255 - v)
        image = Image.merge("RGBA", (a, g, rough, metal.point(lambda v: 255 - v)))
    image.save(path + ".part", "WEBP", quality=80, alpha_quality=70 if suffix else 100, method=4, exact=True)
    os.replace(path + ".part", path)  # (never a half-written file)


os.makedirs(OUT, exist_ok=True)
with ThreadPoolExecutor(4) as pool:
    list(pool.map(make, [(name, pack, *kind) for name, pack in PACKS.items() for kind in ((COLOUR, ""), (BUMPS, "-n"))]))
