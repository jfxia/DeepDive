#!/usr/bin/env python3
"""Build a glyph-shaped selection mask for a watermark repeated on aligned images.

For every original, compute grayscale minus GaussianBlur(7); averaging across
the batch cancels different backgrounds and exposes the common light overlay.
Keep raw positive strokes (do NOT morphologically open them), grow a safety
margin, then encode the mask as merged rectangles usable by Photoshop.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter


def parse_box(values):
    return tuple(int(v) for v in values)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--roi", nargs=4, type=int, required=True, metavar=("X0", "Y0", "X1", "Y1"),
                    help="Region to average. Include the mark and a little clean margin.")
    ap.add_argument("--bounds", nargs=4, type=int, default=None, metavar=("X1", "Y1", "X2", "Y2"),
                    help="Hard crop around the repeated mark to exclude unrelated features.")
    ap.add_argument("--core-threshold", type=float, default=3.5)
    ap.add_argument("--strong-threshold", type=float, default=8.0)
    ap.add_argument("--support-radius", type=int, default=3)
    ap.add_argument("--dilate", type=int, default=2, help="Safety margin in pixels around raw strokes.")
    args = ap.parse_args()

    work = Path(args.work).resolve()
    manifest = json.loads((work / "manifest.json").read_text(encoding="utf-8"))
    x0, y0, x1, y1 = args.roi
    rw, rh = x1 - x0, y1 - y0
    if rw <= 0 or rh <= 0:
        raise SystemExit("Invalid ROI.")

    def highpass(im: Image.Image) -> np.ndarray:
        g = im.convert("L")
        return np.array(g.crop((x0, y0, x1, y1)), dtype=np.float32) - np.array(
            g.filter(ImageFilter.GaussianBlur(7)).crop((x0, y0, x1, y1)), dtype=np.float32
        )

    acc = np.zeros((rh, rw), dtype=np.float64)
    for rec in manifest["images"]:
        with Image.open(work / "originals" / rec["name"]) as im:
            if im.size != (manifest["images"][0]["width"], manifest["images"][0]["height"]):
                raise SystemExit("Repeated-mask mode requires aligned images of identical dimensions.")
            acc += highpass(im)
    avg = (acc / manifest["count"]).astype(np.float32)
    np.save(work / "avg_highpass.npy", avg)
    core = avg > args.core_threshold
    strong = avg > args.strong_threshold
    support = Image.fromarray(np.uint8(strong) * 255).filter(
        ImageFilter.MaxFilter(2 * args.support_radius + 1)
    )
    raw = core & (np.array(support) > 0)
    if args.bounds:
        bx1, by1, bx2, by2 = args.bounds
        allow = np.zeros((rh, rw), dtype=bool)
        allow[max(0, by1 - y0):min(rh, by2 - y0), max(0, bx1 - x0):min(rw, bx2 - x0)] = True
        raw &= allow
    grown = Image.fromarray(np.uint8(raw) * 255)
    for _ in range(args.dilate):
        grown = grown.filter(ImageFilter.MaxFilter(3))
    roi_mask = np.array(grown) > 0
    ys, xs = np.nonzero(roi_mask)
    if not len(xs):
        raise SystemExit("Mask is empty; loosen thresholds or verify aligned watermarks.")

    # Save the mask in full-image coordinates for inspection.
    H = manifest["images"][0]["height"]
    W = manifest["images"][0]["width"]
    full = np.zeros((H, W), dtype=np.uint8)
    full[y0:y1, x0:x1] = np.uint8(roi_mask) * 255
    Image.fromarray(full).convert("RGB").save(work / "watermark_mask.png")
    box_h, box_w = min(rh, ys.max() + 8 - max(0, ys.min() - 8)), min(rw, xs.max() + 8 - max(0, xs.min() - 8))
    cy0, cx0 = max(0, int(ys.min()) - 8), max(0, int(xs.min()) - 8)
    preview = Image.fromarray(full[y0 + cy0:y0 + cy0 + box_h, x0 + cx0:x0 + cx0 + box_w])
    scale = max(1, min(5, 900 // preview.width))
    preview.resize((preview.width * scale, preview.height * scale), Image.Resampling.NEAREST).save(
        work / "review" / "watermark_mask_preview.png"
    )

    # Decompose the binary mask into axis-aligned rectangles: per-row runs,
    # merging equal runs vertically.
    rects = []  # [x1, y1, x2, y2], max coordinates exclusive
    for ry in range(rh):
        idx = np.flatnonzero(np.diff(np.r_[False, roi_mask[ry], False].astype(np.int8)))
        for a, b in zip(idx[::2], idx[1::2]):
            ax1, ax2, yy = int(a) + x0, int(b) + x0, int(ry) + y0
            for r in rects[::-1]:
                if r[0] == ax1 and r[2] == ax2 and r[3] == yy:
                    r[3] += 1
                    break
            else:
                rects.append([ax1, yy, ax2, yy + 1])
    (work / "rects.json").write_text(json.dumps(rects), encoding="utf-8")
    info = {
        "roi": [x0, y0, x1, y1],
        "bounds": args.bounds,
        "core_threshold": args.core_threshold,
        "strong_threshold": args.strong_threshold,
        "support_radius": args.support_radius,
        "dilate": args.dilate,
        "mask_pixels": int(roi_mask.sum()),
        "mask_bbox_full_image": [int(xs.min()) + x0, int(ys.min()) + y0, int(xs.max()) + x0 + 1, int(ys.max()) + y0 + 1],
        "rectangles": len(rects),
    }
    (work / "watermark_mask_info.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
    print(json.dumps(info, indent=2))
    print("Wrote rects.json, watermark_mask.png and review/watermark_mask_preview.png")


if __name__ == "__main__":
    main()
