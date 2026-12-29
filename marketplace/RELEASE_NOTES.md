# DeepDive 1.2.1

Compatibility release for **DSH 0.4.0-rc.1**.

## What's fixed in 1.2.1

- Updated `engines.dsh` to `^0.4.0-rc.1`, so DSH 0.4.0-rc.1 accepts the bundle instead of refusing it as incompatible.
- Followed the DSH 0.4 Computer Use coordinate migration: `scroll` now sends `normalized: true` at window thousandths `(500,500)` instead of the removed `relative: true` option.
- Re-verified the bundled tools on a real DSH 0.4.0-rc.1 Windows Desktop profile, including package validation and a live `deepdive_run` scroll/tool smoke test.

DSH 0.3.x is no longer declared compatible by this release; 1.2.0 remains the previous release for that runtime.

## Carried forward from 1.2.0 (P1)

- **Bounded `deepdive_pilot`:** goal plus `maxSteps`, `maxModelCalls`, and `timeoutMs` budgets; internal model decisions executed with the same accessibility-first engine inside one outer tool call. Results include summary, evidence, steps, decision trail, model usage, and timing.
- **OCR click fallback:** `vision:"auto"` uses Windows OCR for click locators missing from the accessibility tree, with ambiguity reporting and `vision:"off"` opt-out. It is a slower last-resort path, not a replacement for accessibility or fill verification.
- **Named multi-window targets:** `windows` map plus per-step `window:"<name>"`, lazy target selection, independent accessibility caches and listener state.
- **From 1.1.0:** opt-in event-driven waits, keyboard macros (`press.keys`, `fill.advance`), fine-grained timing, UIA-first actions, verified fills, adaptive waits, structured failures, and compact evidence.

## Install

- DSH Desktop: **Plugins → Add plugin** with `https://github.com/jfxia/DeepDive` or this release's `dsh-deepdive-1.2.1.tgz` asset.
- CLI: `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.2.1/dsh-deepdive-1.2.1.tgz`.

Requires DSH `^0.4.0-rc.1`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Verification

- 34 automated tests pass, including the updated normalized-coordinate scroll expectation.
- Package resource/metadata checks pass with the DSH 0.4 requirement.
- Live Windows DSH Desktop 0.4.0-rc.1 validation: the linked bundle reloads and both registered tools execute against the local fixture (details in `docs/BENCHMARK.md`).

## Notes and safety

Do not use `fill` for passwords or secrets: supplied text is echoed in step summaries and remains in session logs. Pilot sends the accessibility observation and recent pilot history to the configured DSH model route; internal calls consume tokens/credits and are usage-counted. The per-call pilot/OCR bridge binds only to `127.0.0.1` with a random token and closes when the call ends; no external network calls or telemetry are added.
