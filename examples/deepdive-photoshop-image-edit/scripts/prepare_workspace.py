#!/usr/bin/env python3
"""Inventory images and create byte-exact backups and ASCII-named Photoshop inputs.

Requires Pillow. Non-ASCII paths should be supplied in a UTF-8 JSON config file
(see --config) so the command line itself can remain ASCII-only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from collections import Counter
from pathlib import Path

from PIL import Image

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--config", help="UTF-8 JSON with source, work and optional pick/names")
    ap.add_argument("--source", help="Directory containing the original images")
    ap.add_argument("--work", help="ASCII-only working directory inside the agent workspace")
    ap.add_argument("--names", nargs="*", help="Optional exact file names to include")
    args = ap.parse_args()
    cfg = {}
    if args.config:
        cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    source = Path(args.source or cfg["source"]).expanduser().resolve()
    work = Path(args.work or cfg["work"]).expanduser().resolve()
    names = args.names or cfg.get("names")
    if not source.is_dir():
        raise SystemExit(f"Source directory not found: {source}")
    if source == work or source in work.parents:
        raise SystemExit("Keep the work directory outside the source image directory.")
    files = sorted(
        (p for p in source.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS),
        key=lambda p: p.name,
    )
    if names:
        wanted = set(names)
        files = [p for p in files if p.name in wanted]
    if not files:
        raise SystemExit("No supported images selected.")

    originals = work / "originals"
    inputs = work / "input_ascii"
    (work / "review").mkdir(parents=True, exist_ok=True)
    (work / "logs").mkdir(exist_ok=True)
    originals.mkdir(exist_ok=True)
    inputs.mkdir(exist_ok=True)

    records = []
    for idx, src in enumerate(files):
        backup = originals / src.name
        if not backup.exists():
            shutil.copy2(src, backup)
        original_hash = sha256(backup)
        if sha256(src) != original_hash:
            raise SystemExit(f"Backup/source mismatch for {src.name}; use a fresh work directory.")
        ascii_path = inputs / f"{idx:03d}{src.suffix.lower()}"
        if not ascii_path.exists() or sha256(ascii_path) != original_hash:
            shutil.copyfile(backup, ascii_path)
        with Image.open(backup) as im:
            im.load()
            records.append(
                {
                    "index": idx,
                    "name": src.name,
                    "ext": src.suffix.lower(),
                    "ascii_input": ascii_path.name,
                    "format": im.format,
                    "mode": im.mode,
                    "width": im.width,
                    "height": im.height,
                    "bytes": backup.stat().st_size,
                    "sha256": original_hash,
                    "info_keys": list(im.info.keys()),
                    "exif_orientation": im.getexif().get(274, 1),
                }
            )

    manifest = {
        "source_dir": str(source),
        "work_dir": str(work),
        "count": len(records),
        "images": records,
    }
    (work / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Prepared {len(records)} images in {work}")
    print("Formats:", dict(Counter(r["format"] for r in records)))
    print("Modes:", dict(Counter(r["mode"] for r in records)))
    print("Sizes:", dict(Counter((r["width"], r["height"]) for r in records)))
    print("Originals are preserved byte-for-byte in:", originals)
    print("ASCII inputs for Photoshop:", inputs)


if __name__ == "__main__":
    main()
