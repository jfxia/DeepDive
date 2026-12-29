Adds DeepDive to the workflow category.

- Repository: https://github.com/jfxia/DeepDive
- Plugin: `dsh-deepdive` 1.2.1, a DSH Host bundle (`dsh.bundle.patch` → `cordis.patch.yml`) with no runtime dependencies or install scripts.
- Entry file: `data/plugins/jfxia__DeepDive.yml`
- Storefront icon: https://raw.githubusercontent.com/jfxia/DeepDive/main/assets/market-icon.png
- Prebuilt tarball: https://github.com/jfxia/DeepDive/releases/download/v1.2.1/dsh-deepdive-1.2.1.tgz

## What it does

DeepDive registers `deepdive_run` and `deepdive_pilot`. The model can provide a sequential plan of click, fill, press, wait, expect, observe, scroll, and screenshot operations on named multi-window targets; the Host executes it inside one `cua_run_code` program, prefers UI Automation Invoke/setValue, supports keyboard macros, event-driven waits, OCR click fallback, and per-step timing. Alternatively `deepdive_pilot` takes a goal plus strict step/model-call/time budgets and runs a bounded observe-decide-act loop inside one outer tool call, using the configured DSH model for internal decisions and returning summary, evidence, decision trail, model usage, and timing.

It does not implement its own permissions: all reads and input still go through the existing DSH Computer Use pipeline.

## Validation

- `npm test` — 34 tests pass (Node 24, no dependencies): happy path, UIA-first routing, setValue fallback, strict verification, focused typing, cache invalidation, keyboard macros, event-driven waits and fallback, per-step timing, named multi-window switching, OCR coordinate fallback, pilot validation/policy/loop/blocked path, ambiguity, windows, locked-session refusal, validation, logging identity, image forwarding, and failure formatting.
- `npm run check` — manifest, locale metadata, detail documents, SVG resources, and package closure validated.
- DSH 0.4.0-rc.1 compatibility: `engines.dsh` is now `^0.4.0-rc.1`, and scroll uses the renamed CUA `normalized: true` coordinate option. The bundle was reloaded on the running 0.4.0-rc.1 Windows Desktop profile and verified with the test suite, package check, and a live tool smoke test.
- Previous live DSH Desktop 0.3.0-rc.4 runs on Windows: 7-step and 16-step workflows, P0 keyboard macros/event waits, P1 two-window independence, OCR click fallback on a target hidden from AX, and `deepdive_pilot` reaching Count:2 with 2 internal calls in 3 steps. Benchmark, cost notes, and limits are in https://github.com/jfxia/DeepDive/blob/main/docs/BENCHMARK.md.
- Repository age: this is a new repository created alongside the submission; if the age gate is the only failing check, I will keep it open until it qualifies.

## Notes for review

- The plugin requires DSH `^0.4.0-rc.1`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly. Other compositions receive an explicit error.
- `fill` cannot verify masked or transformed fields unless the caller sets `verify:false`; such steps are labeled unverified. Supplied fill text is echoed in step summaries and session logs, so the model-facing schema, plugin descriptions, and README all warn against passwords and secrets.
- Pilot sends the window accessibility observation and recent pilot history to the configured DSH model route; every decision is a real usage-counted model call. Its internal model calls, bridge, budgets, and blocked/failed behavior are documented in the README and benchmark.
- The per-call pilot/OCR bridge binds only to `127.0.0.1` with a random token and closes when the call finishes. OCR is Windows-only and is a best-effort click fallback, not a replacement for accessibility or fill verification.
- The repository includes localized metadata (`en`/`zh`), an original SVG icon and preview, a 180×180 raster storefront icon, and the full submission entry under `marketplace/`.

Thanks for reviewing.
