"""Draw the 180x180 opaque marketplace tile for DeepDive with Pillow only."""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "market-icon.png"
S = 4
SIZE = 180
W = SIZE * S


def hex_rgb(value):
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float64)


def gradient(w, h, c0, c1, x0, y0, x1, y1):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    t = ((xx - x0) * (x1 - x0) + (yy - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2)
    t = np.clip(t, 0, 1)[..., None]
    rgb = hex_rgb(c0) * (1 - t) + hex_rgb(c1) * t
    return np.concatenate([rgb, np.full((h, w, 1), 255.0)], axis=2).astype(np.uint8)


def cubic(p0, p1, p2, p3, steps=48):
    points = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        points.append((x, y))
    return points


# 1. Rounded tile with the same deep-blue water palette as the preview.
tile_mask = Image.new("L", (W, W), 0)
ImageDraw.Draw(tile_mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=34 * S, fill=255)
tile = gradient(W, W, "#0C2237", "#0F3143", 0, 0, W, W)
canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))
canvas.paste(Image.fromarray(tile, "RGBA"), (0, 0), tile_mask)

# 2. Build the DeepDive drop in the original 36x36 coordinate space, scaled up.
scale = 3.72
offset_x = 90 - 18 * scale
offset_y = 90 - 18 * scale


def pt(x, y):
    return ((offset_x + x * scale) * S, (offset_y + y * scale) * S)


outline = []
outline += cubic((18, 3.2), (24.7, 8.4), (29.6, 14), (29.6, 20.3))
outline += cubic((29.6, 20.3), (29.6, 26.5), (24.8, 31.2), (18, 32.8))
outline += cubic((18, 32.8), (11.2, 31.2), (6.4, 26.5), (6.4, 20.3))
outline += cubic((6.4, 20.3), (6.4, 14), (11.3, 8.4), (18, 3.2))
drop_mask = Image.new("L", (W, W), 0)
dm = ImageDraw.Draw(drop_mask)
dm.polygon([pt(x, y) for x, y in outline], fill=255)
for points in [
    [(12.2, 15.3), (18, 20.7), (23.8, 15.3)],
    [(12.2, 21.3), (18, 26.7), (23.8, 21.3)],
]:
    line_width = int(2.8 * scale * S)
    coords = [pt(x, y) for x, y in points]
    dm.line(coords, fill=0, width=line_width, joint="curve")
    radius = line_width / 2
    for cx, cy in coords:
        dm.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=0)

# Per-pixel blue-to-teal gradient on the drop, clipped by its cut-out mask.
yy, xx = np.mgrid[0:W, 0:W].astype(np.float64)
t = np.clip((xx + yy) / (2.0 * W), 0, 1)[..., None]
rgb = hex_rgb("#2C86C3") * (1 - t) + hex_rgb("#36D7B7") * t
drop_rgba = np.concatenate([rgb, np.full((W, W, 1), 255.0)], axis=2).astype(np.uint8)
drop_rgba[..., 3] = np.asarray(drop_mask, dtype=np.uint8)
canvas = Image.alpha_composite(canvas, Image.fromarray(drop_rgba, "RGBA"))

# 3. Small depth ripples in the corners for a market-tile finish.
decor = Image.new("RGBA", (W, W), (0, 0, 0, 0))
dd = ImageDraw.Draw(decor)
dd.arc([-44 * S, 132 * S, 78 * S, 250 * S], 270, 360, fill=(78, 223, 229, 38), width=2 * S)
dd.arc([132 * S, -54 * S, 244 * S, 54 * S], 90, 180, fill=(78, 223, 229, 32), width=2 * S)
canvas = Image.alpha_composite(canvas, decor)

# 4. Downsample for clean anti-aliased edges and save as an opaque PNG.
result = canvas.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
OUT.parent.mkdir(parents=True, exist_ok=True)
result.save(OUT, format="PNG", optimize=True)
print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {result.size[0]}x{result.size[1]}, {result.mode})")
