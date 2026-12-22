#!/usr/bin/env python3
"""Validate Photoshop outputs, quantify residual repeated-watermark signal, and build QC sheets."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--output-subdir", default="trials_ps")
    ap.add_argument("--residual-flag", type=float, default=0.08,
                    help="Flag positive correlation ratio above this value.")
    ap.add_argument("--roi", nargs=4, type=int, default=None)
    ap.add_argument("--ids", help="Optional comma-separated subset for a quick trial.")
    args = ap.parse_args()
    work = Path(args.work).resolve()
    manifest = json.loads((work / "manifest.json").read_text(encoding="utf-8"))
    outdir = work / args.output_subdir
    review = work / "review"
    review.mkdir(exist_ok=True)
    W0, H0 = manifest["images"][0]["width"], manifest["images"][0]["height"]
    info_path = work / "watermark_mask_info.json"
    info = json.loads(info_path.read_text(encoding="utf-8")) if info_path.exists() else {}
    roi = tuple(args.roi) if args.roi else tuple(info.get("roi", (int(W0 * .78), int(H0 * .86), W0, H0)))
    x0, y0, x1, y1 = roi
    avg_path = work / "avg_highpass.npy"
    template = np.load(avg_path) if avg_path.exists() else None
    if template is not None and template.shape != (y1 - y0, x1 - x0):
        template = None
    selected = {int(v) for v in args.ids.split(",") if v.strip()} if args.ids else None
    expected = [r for r in manifest["images"] if selected is None or r["index"] in selected]
    rows, valid_paths = [], {}
    bad = []
    accum = []
    for rec in expected:
        idx = rec["index"]
        p = outdir / f"{idx:03d}{rec['ext']}"
        if not p.exists():
            bad.append((idx, "missing"))
            continue
        try:
            with Image.open(p) as im:
                fmt, mode, size = im.format, im.mode, im.size
                im.load()
                if size != (rec["width"], rec["height"]):
                    bad.append((idx, f"size {size}"))
                if fmt != rec["format"]:
                    bad.append((idx, f"format {fmt} expected {rec['format']}"))
            rows.append({"index": idx, "format": fmt, "mode": mode, "size": list(size), "bytes": p.stat().st_size})
            valid_paths[idx] = p
        except Exception as exc:
            bad.append((idx, f"unreadable {exc}"))
        if template is not None:
            with Image.open(p) as im:
                g = im.convert("L")
                hp = np.array(g.crop((x0, y0, x1, y1)), dtype=np.float32) - np.array(
                    g.filter(ImageFilter.GaussianBlur(7)).crop((x0, y0, x1, y1)), dtype=np.float32
                )
            accum.append(hp)
            mask = template > 2.0
            denom = float((template[mask] * template[mask]).sum())
            score = float((hp[mask] * template[mask]).sum() / denom) if denom else 0.0
            rows[-1]["residual_ratio"] = score
    print(f"Valid: {len(valid_paths)}/{len(expected)} | invalid: {len(bad)}")
    if bad:
        print("Problems:", bad)
    if template is not None and accum:
        mean_hp = np.mean(accum, axis=0)
        print(f"Mean residual high-pass signal: min={mean_hp.min():.2f} max={mean_hp.max():.2f} mean={mean_hp.mean():.3f}")
        vis = np.clip((mean_hp + 4) * 255 / 28, 0, 255).astype(np.uint8)
        scale = max(1, min(4, 1000 // max(1, vis.shape[1])))
        Image.fromarray(vis).resize((vis.shape[1] * scale, vis.shape[0] * scale), Image.Resampling.NEAREST).save(
            review / "qc_mean_residual_highpass.png"
        )
        scores = sorted([(r["residual_ratio"], r["index"]) for r in rows if "residual_ratio" in r], reverse=True)
        print("Highest positive residual ratios:", [(f"{s:.3f}", i) for s, i in scores[:8]])
        flagged = [(s, i) for s, i in scores if s > args.residual_flag]
        print("Flagged for manual inspection (positive threshold %.2f):" % args.residual_flag, [(f"{s:.3f}", i) for s, i in flagged])
        print("Also inspect complex line art/texture visually even when the scan is clean.")
    else:
        print("No repeated-watermark template available; use visual QC sheets.")

    # ROI crop sheets, 20 per page, four columns.
    try:
        font = ImageFont.truetype(r"C:\Windows\Fonts\arial.ttf", 18)
    except Exception:
        font = ImageFont.load_default()
    cw = 360
    ch = max(120, min(320, int(round(cw * (y1 - y0) / max(1, x1 - x0)))))
    ids = sorted(valid_paths)
    pages = 0
    for page in range(0, len(ids), 20):
        chunk = ids[page:page + 20]
        pages += 1
        rows_n = (len(chunk) + 3) // 4
        canvas = Image.new("RGB", (4 * (cw + 8) + 8, rows_n * (ch + 32) + 8), (30, 30, 30))
        draw = ImageDraw.Draw(canvas)
        for k, idx in enumerate(chunk):
            r, c = divmod(k, 4)
            px, py = 8 + c * (cw + 8), 8 + r * (ch + 32)
            draw.text((px + 2, py), f"{idx:03d}", font=font, fill=(255, 220, 80))
            with Image.open(valid_paths[idx]) as im:
                part = im.convert("RGB").crop((x0, y0, x1, y1)).resize((cw, ch), Image.Resampling.LANCZOS)
            canvas.paste(part, (px, py + 26))
        canvas.save(review / f"qc_output_pages_{pages:02d}.jpg", quality=94)
    (work / "verification_report.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print(f"Review sheets: {pages} page(s) in {review}")
    if bad or len(valid_paths) != len(expected):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
