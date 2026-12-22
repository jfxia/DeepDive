#!/usr/bin/env python3
"""Generate a self-contained Photoshop Content-Aware Fill JSX job."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--work", required=True)
    ap.add_argument("--rects", help="JSON list of [x1,y1,x2,y2], usually rects.json")
    ap.add_argument("--box", action="append", default=[], help="x1,y1,x2,y2 (repeatable)")
    ap.add_argument("--ids", help="Comma-separated image indexes; default all")
    ap.add_argument("--output-subdir", default="trials_ps")
    ap.add_argument("--script-name", default="photoshop_run.jsx")
    ap.add_argument("--quality", type=int, default=12)
    ap.add_argument("--no-color-adaptation", action="store_true")
    args = ap.parse_args()

    work = Path(args.work).resolve()
    try:
        work.as_posix().encode("ascii")
    except UnicodeEncodeError as exc:
        raise SystemExit("Use an ASCII-only staging path (for example D:/repo/.work_batch).") from exc
    manifest = json.loads((work / "manifest.json").read_text(encoding="utf-8"))
    rects = []
    if args.rects:
        rp = Path(args.rects)
        if not rp.is_absolute():
            rp = work / rp
        rects.extend(json.loads(rp.read_text(encoding="utf-8")))
    for item in args.box:
        rects.append([int(v) for v in item.split(",")])
    if not rects:
        raise SystemExit("Pass --rects rects.json or at least one --box x1,y1,x2,y2.")
    norm = []
    for box in rects:
        if len(box) != 4 or box[2] <= box[0] or box[3] <= box[1]:
            raise SystemExit(f"Invalid rectangle: {box}")
        norm.append([int(v) for v in box])
    ids = set(range(manifest["count"]))
    if args.ids:
        ids = {int(v) for v in args.ids.split(",") if v.strip()}
    outdir = work / args.output_subdir
    outdir.mkdir(parents=True, exist_ok=True)
    (work / "logs").mkdir(exist_ok=True)
    jobs = []
    for rec in manifest["images"]:
        if rec["index"] not in ids:
            continue
        ext = rec["ext"]
        if ext not in {".jpg", ".jpeg", ".png"}:
            raise SystemExit(f"Runner supports JPEG/PNG only; got {ext}")
        jobs.append(
            {
                "id": f"{rec['index']:03d}",
                "input": (work / "input_ascii" / rec["ascii_input"]).as_posix(),
                "output": (outdir / f"{rec['index']:03d}{ext}").as_posix(),
                "rects": norm,
            }
        )
    if not jobs:
        raise SystemExit("No jobs selected.")
    config = {
        "jobs": jobs,
        "quality": max(0, min(12, args.quality)),
        "colorAdaptation": not args.no_color_adaptation,
        "log": (work / "logs" / "content_aware_run.txt").as_posix(),
    }
    template = (Path(__file__).resolve().parent / "content_aware_runner.jsx").read_text(encoding="utf-8")
    output = work / args.script_name
    output.write_text("var PS_JOB = " + json.dumps(config, ensure_ascii=True) + ";\n" + template, encoding="ascii")
    (work / "job_plan.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    print(f"Generated {output}")
    print(f"Jobs: {len(jobs)} | rectangles per job: {len(norm)} | output: {outdir}")
    print("Open this JSX in Photoshop to run the job.")


if __name__ == "__main__":
    main()
