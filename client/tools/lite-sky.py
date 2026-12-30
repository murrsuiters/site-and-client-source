"""Roblox's own sky (what a place without sky pictures shows), from the client's files, as client/web/lite/sky/*.webp for the lite client."""
from pathlib import Path
from PIL import Image
root = Path(__file__).resolve().parents[2]
out = root / "client/web/lite/sky"
out.mkdir(parents=True, exist_ok=True)
for side in ("rt", "lf", "up", "dn", "bk", "ft"):
    Image.open(root / f"client/engine/webclient/PlatformContent/pc/textures/sky/sky512_{side}.tex").convert("RGB").resize((512, 512), Image.LANCZOS).save(out / f"{side}.webp", quality=88, method=6)
