Adds DeepDive to the workflow category.

- Repository: https://github.com/jfxia/DeepDive
- Plugin: `dsh-deepdive` 1.1.0, a DSH Host bundle (`dsh.bundle.patch` → `cordis.patch.yml`) with no runtime dependencies or install scripts.
- Entry file: `data/plugins/jfxia__DeepDive.yml`
- Storefront icon: https://raw.githubusercontent.com/jfxia/DeepDive/main/assets/market-icon.png
- Prebuilt tarball: https://github.com/jfxia/DeepDive/releases/download/v1.1.0/dsh-deepdive-1.1.0.tgz

## What it does

DeepDive registers the `deepdive_run` tool. The model provides one app window and a sequential plan of click, fill, press, wait, expect, observe, scroll, and screenshot operations. The Host executes that plan inside one `cua_run_code` program, prefers UI Automation Invoke and setValue, supports bounded keyboard macros (`press.keys`, `fill.advance`), offers opt-in event-driven waits with a polling fallback, reports per-step timing, retries locators against fresh accessibility snapshots, and returns a compact step ledger with optional bounded observation text and screenshots.

It does not implement its own permissions: all reads and input still go through the existing DSH Computer Use pipeline.

## Validation

- `npm test` — 26 tests pass (Node 24, no dependencies): happy path, UIA-first routing, setValue fallback, strict verification, focused typing, cache invalidation, keyboard macros, event-driven waits and fallback, per-step timing, ambiguity, windows, locked-session refusal, validation, logging identity, image forwarding, and failure formatting.
- `npm run check` — manifest, locale metadata, detail documents, SVG resources, and package closure validated.
- Live DSH Desktop 0.3.0-rc.4 runs on Windows: 7-step and 16-step workflows, P0 keyboard macros and event-driven waits, failure diagnostics, screenshot forwarding, and post-review regression. Benchmark and session-log integrity notes are in https://github.com/jfxia/DeepDive/blob/main/docs/BENCHMARK.md.
- Repository age: this is a new repository created alongside the submission; if the age gate is the only failing check, I will keep it open until it qualifies.

## Notes for review

- The plugin requires DSH `^0.3.0-rc.4`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly. Other compositions receive an explicit error.
- `fill` cannot verify masked or transformed fields unless the caller sets `verify:false`; such steps are labeled unverified. Supplied fill text is echoed in step summaries and session logs, so the model-facing schema, plugin descriptions, and README all warn against passwords and secrets.
- The repository includes localized metadata (`en`/`zh`), an original SVG icon and preview, a 180×180 raster storefront icon, and the full submission entry under `marketplace/`.

Thanks for reviewing.
