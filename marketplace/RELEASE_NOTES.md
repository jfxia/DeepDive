# DeepDive 1.2.0

DeepDive adds two Host tools to DeepSeek Harness: `deepdive_run` for predictable declarative workflows and `deepdive_pilot` for bounded closed-loop computer-use goals. Both keep observation, targeting, input, waiting, and evidence inside one outer tool call.

## What's new in 1.2.0 (P1)

- **Bounded `deepdive_pilot` tool:** goal plus strict `maxSteps`, `maxModelCalls`, and `timeoutMs` budgets. The Host observes, calls the configured DSH model for the next 1–6 validated steps, executes them with the same accessibility-first engine, and repeats inside one tool call. Results include summary, evidence, executed steps, decision trail, model usage, and timing. Costs one model call per decision; the final call must be a done decision. Blocked, invalid, and budget-exhausted runs report diagnostics without replaying failed input.
- **Vision fallback for missing click targets:** with `vision:"auto"` (default on Windows), a click locator with visible name/text that normal accessibility polling cannot find triggers a screenshot and Windows OCR. Successful matches are clicked at the OCR rectangle center; ambiguous matches report OCR candidates; `vision:"off"` disables the path. This is deliberately a fallback: the OCR phase took about 3.1 s in the live sample and only affects pointer clicks, not UIA patterns or fill verification.
- **Named multi-window targets:** declare up to eight additional targets in `windows: {name: {app?, window?}}` and set `window:"<name>"` on any step. Targets open lazily, keep independent accessibility caches and diff-listener state, and steps on non-primary windows are labeled in the ledger.
- **Observation control:** `observe.limit` (1–150) raises the returned-line cap for dense views and pilot observations.

## Carried forward from 1.1.0

- Opt-in event-driven waits (`waitMode:"events"`) using UIA `showDiff`, confirming every change with a full snapshot and falling back to bounded polling. `auto` stays on full polling because live Windows probes were not faster than full reads.
- Bounded keyboard macros: `press.keys` (up to 20 chords / 30 presses) and `fill.advance`.
- Fine-grained per-step and aggregate timing, app-selection time, and native action counts by kind.
- UIA-first routing, verified fills, adaptive locator/wait polling, ranked locators and ambiguity errors, compact evidence, screenshots, and structured failure diagnostics.
- Existing CUA app consent, system-input approval, session lock, and sandbox rules are unchanged.

## Install

- DSH Desktop: **Plugins → Add plugin** with `https://github.com/jfxia/DeepDive` or this release's `dsh-deepdive-1.2.0.tgz` asset.
- CLI: `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.2.0/dsh-deepdive-1.2.0.tgz`.

Requires DSH `^0.3.0-rc.4`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Verification

- 34 automated tests pass, including named multi-window switching, OCR coordinate fallback with a local bridge, pilot argument/decision/policy tests, and the in-program observe-decide-act loop.
- Package resource/metadata checks pass.
- Live Windows DSH Desktop 0.3.0-rc.4 validation: a seven-step run kept two independent fixture windows separate; OCR fallback clicked a control intentionally absent from the accessibility tree; `deepdive_pilot` reached `Count: 2` in 3 steps with 2 internal model calls (5693 ms wall).
- Benchmark, cost notes, and limits: see `docs/BENCHMARK.md` in the source repository.

## Notes and safety

Do not use `fill` for passwords or secrets: supplied text is echoed in step summaries and remains in session logs. Pilot sends the accessibility observation and recent pilot history to the configured DSH model route; internal calls consume tokens/credits and are usage-counted. The per-call pilot/OCR bridge binds only to `127.0.0.1` with a random token and closes when the call ends; no external network calls or telemetry are added. Drag, arbitrary coordinate work, and unbounded loops remain available through raw `cua_run_code`.
