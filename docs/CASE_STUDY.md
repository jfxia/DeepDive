# DeepDive in practice: Photoshop watermark cleanup

[简体中文](CASE_STUDY.zh.md) · [Technical reference](REFERENCE.md) · [README](../README.md)

A real DeepDive session cleaned a folder of 100 JPEG book illustrations by removing the visible `AI生成` / `WORKBUDDY` mark from the lower-right corner of every image. Photoshop was the editor; DeepDive was the desktop entry point and feedback loop. The finished workflow is included as a reusable skill: [examples/deepdive-photoshop-image-edit/SKILL.md](../examples/deepdive-photoshop-image-edit/SKILL.md) (also available as a packaged [.skill](../examples/deepdive-photoshop-image-edit.skill)).

DeepDive handled three jobs that generic shell automation could not:

1. `deepdive_run` launched Adobe Photoshop 2020 from the application selector returned by CUA and waited for the window to become usable.
2. Photoshop exposes almost no control tree beyond its title bar, so the few desktop steps that the declarative runner does not cover used the underlying `cua_run_code` channel: sending `Ctrl+O`, reading the native Open dialog to choose a script, viewing Photoshop's script-confirmation prompt, and closing the idle app afterward. The user approved running the local script.
3. DeepDive delivered the generated JSX to Photoshop and observed the window titles and output files while the batch ran. The 100 images were not repainted through simulated mouse strokes.

The editing work stayed inside Photoshop. A generated ExtendScript selected the watermark and invoked Photoshop's built-in **Content-Aware Fill** through the ActionManager. Two selection strategies proved useful:

- **Smooth background:** a tight rectangle around the two-line credit with a 2–3 px margin was enough.
- **Complex line art / repeated mark:** filling the whole rectangle could erase or invent roof edges, clothing folds, or foliage. Because all 100 files shared the same aligned watermark, the preprocessing script averaged each image's grayscale high-pass residual. Background content canceled out, leaving the common glyph shapes. The mask was grown by two pixels to absorb antialiasing and JPEG chroma bleed, then decomposed into 81 rectangles that Photoshop applied as one selection. This preserved original artwork between the letters while Photoshop synthesized only the covered strokes.

The rest of the pipeline was deterministic file handling around the desktop step. Originals were backed up byte-for-byte, non-ASCII names were mapped to ASCII working copies, Photoshop wrote to a trial directory, and outputs were inspected before any original was touched. All 100 results were valid 1000 × 1370 RGB JPEGs. A residual check correlated every output's high-pass signal with the original watermark template: the highest positive ratio was `+0.044` against a `0.08` review threshold, and the averaged residual heatmap showed no readable letter shapes. The lower-right crops were also reviewed visually, since a template score can only detect leftover shared text, not awkward synthesized texture.

## Packaged skill

The skill preserves both the working commands and the pitfalls:

| Resource | Purpose |
|---|---|
| [SKILL.md](../examples/deepdive-photoshop-image-edit/SKILL.md) | Trigger conditions, end-to-end workflow, selection choices, safety rules |
| `scripts/prepare_workspace.py` | Inventory, byte-exact backups, ASCII-named working copies |
| `scripts/build_repeat_mask.py` | Averaged high-pass glyph mask and rectangle decomposition |
| `scripts/content_aware_runner.jsx` | Photoshop-native batch fill and JPEG/PNG export |
| `scripts/verify_batch.py` | File validation, residual-template scan, visual QC sheets |
| `scripts/deliver_batch.py` | Preflight, hash-verified write-back, rollback copy |
| [references/desktop-and-jsx-cookbook.md](../examples/deepdive-photoshop-image-edit/references/desktop-and-jsx-cookbook.md) | CUA dialog handling, ActionManager snippets, ExtendScript pitfalls |

The split was deliberate: **DeepDive** crossed the desktop boundary and kept the operator in the loop; **Photoshop** owned the pixels; **deterministic scripts** owned backups, geometry, validation, and hashing. Capturing that split as a skill lets a later session start from a tested Photoshop workflow instead of rediscovering the dialog timing, selection geometry, and export settings.
