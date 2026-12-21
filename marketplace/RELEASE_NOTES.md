# DeepDive 1.1.0

DeepDive adds the `deepdive_run` tool to DeepSeek Harness: run a predictable multi-step computer-use workflow inside one tool call instead of one model round trip per action.

## What's new in 1.1.0 (P0)

- **Event-driven reads, opt-in:** `wait`/`expect` accept `waitMode: "events"` and use UI Automation `showDiff` change notifications, confirming each change with a full snapshot and falling back to bounded polling if a provider ignores or truncates diffs. `auto` stays on full polling because live Windows measurements showed no latency win for diff probes.
- **Keyboard macros:** `press` accepts `keys: [{key, modifiers?, repeat?}]` for up to 20 ordered chords / 30 presses after one optional focus step. `fill.advance` sends Tab, Shift+Tab, or Enter only after a successful fill/verification.
- **Fine-grained timing:** every step reports full-read, diff-probe, action, wait, and screenshot time; results include aggregate timings, action counts by native kind, and window-selection time.

## Highlights carried forward

- Sequential operations on one app window: click, fill, press, wait, expect, observe, scroll, screenshot.
- UIA-first routes: Invoke when available, setValue before typing, and a fast keyboard replacement path for already-focused fields.
- Adaptive locator/wait polling, fresh accessibility snapshots, ranked element locators, and ambiguity errors with visible candidates.
- Verified fills: cannot confirm means `FILL_UNVERIFIED`; `verify:false` steps are explicitly marked unverified.
- Compact step ledger, optional bounded observation text and screenshots, and structured failure diagnostics.
- Existing CUA app consent, system-input approval, session lock, and sandbox rules are unchanged.

## Install

- DSH Desktop: **Plugins → Add plugin** with `https://github.com/jfxia/DeepDive` or this release's `dsh-deepdive-1.1.0.tgz` asset.
- CLI: `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.1.0/dsh-deepdive-1.1.0.tgz`.

Requires DSH `^0.3.0-rc.4`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Verification

- 26 automated tests pass.
- Package resource/metadata checks pass.
- Live Windows DSH Desktop validation covered both P0 paths plus the earlier 7-step and 16-step workflows, failure diagnostics, screenshot forwarding, and post-review regression.
- Benchmark and limitations: see `docs/BENCHMARK.md` in the source repository.

## Notes

Do not use `fill` for passwords or secrets: supplied text is echoed in step summaries and remains in session logs. Drag, coordinate clicks, loops, and branching remain available through raw `cua_run_code`.
