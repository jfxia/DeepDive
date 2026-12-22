#!/usr/bin/env python3
"""Preflight and copy QC-approved Photoshop outputs to their final destination."""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from pathlib import Path

from PIL import Image


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--output-subdir", default="trials_ps")
    ap.add_argument("--destination-dir", help="Defaults to the source directory (overwrite originals).")
    ap.add_argument("--ids", help="Optional comma-separated subset for a trial delivery.")
    args = ap.parse_args()
    work = Path(args.work).resolve()
    manifest = json.loads((work / "manifest.json").read_text(encoding="utf-8"))
    source_dir = Path(manifest["source_dir"])
    dest_dir = Path(args.destination_dir).resolve() if args.destination_dir else source_dir
    outdir = work / args.output_subdir
    todo = []
    selected = {int(v) for v in args.ids.split(",") if v.strip()} if args.ids else None
    for rec in manifest["images"]:
        if selected is not None and rec["index"] not in selected:
            continue
        idx, src, backup = rec["index"], source_dir / rec["name"], work / "originals" / rec["name"]
        out = outdir / f"{idx:03d}{rec['ext']}"
        assert backup.is_file() and out.is_file(), f"Missing backup/output at {idx}"
        assert sha256(backup) == rec["sha256"], f"Backup changed at {idx}"
        assert sha256(src) == rec["sha256"], f"Original changed since inventory at {idx}"
        with Image.open(out) as im:
            if im.size != (rec["width"], rec["height"]) or im.format != rec["format"]:
                raise SystemExit(f"Output metadata mismatch at {idx}")
            im.verify()
        todo.append((idx, src, out))
    dest_dir.mkdir(parents=True, exist_ok=True)
    report = []
    for idx, src, out in todo:
        dst = dest_dir / src.name
        if dst.exists() and sha256(dst) != sha256(out):
            # The only existing destination we overwrite is the verified original.
            assert dst == src and sha256(dst) == manifest["images"][idx]["sha256"]
        shutil.copyfile(out, dst)
        digest = sha256(dst)
        assert digest == sha256(out)
        report.append({"index": idx, "name": dst.name, "path": str(dst), "sha256": digest, "bytes": dst.stat().st_size})
    (work / "delivery_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Delivered and hash-verified: {len(report)}/{len(todo)} files to {dest_dir}")
    print("Rollback originals remain in:", work / "originals")


if __name__ == "__main__":
    main()
