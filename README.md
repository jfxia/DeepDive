# DeepDive

English | [简体中文](README.zh.md)

DeepDive is a DeepSeek Harness host plugin for computer-use work inside **one** tool call. It adds two tools: `deepdive_run` executes a predictable declarative workflow, while `deepdive_pilot` runs a bounded closed-loop goal with internal DSH model decisions. Both keep observation, targeting, input, waiting, retrying, and evidence collection on the Host side.

> Public source: <https://github.com/jfxia/DeepDive> · Package `dsh-deepdive` · Verified end to end against local Chromium fixtures. Requires DSH `^0.4.0-rc.1`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Why it is efficient

- **Fewer model round trips for the whole chain.** When an agent would otherwise issue a `cua_run_code` call per step, a dozen click/fill/check steps become one `deepdive_run` call. This is the largest structural saving, though its wall-clock value depends on model latency. A hand-written program that already batches every step does not pay those extra turns; against that conservative baseline, DeepDive was within 1.6% in the fixture benchmark and was faster against click-and-type filling.
- **Accessibility first.** `click` uses UI Automation `Invoke` when the control exposes it. `fill` tries `setValue` before clicking and typing, avoiding the Windows system-input quiet gap on ordinary text fields. Pointer and keyboard input remain available as explicit routes and fallbacks.
- **No wasted reads.** A fresh snapshot is reused by the next locator or wait, and only mutating actions invalidate it. Locators poll for UI transitions instead of using fixed sleeps.
- **Adaptive waits.** Wait and locator polling start at 60 ms and back off to 160 ms (configurable), so fast transitions finish quickly and slow ones keep waiting until their deadline.
- **Event-driven waits when requested.** `waitMode: "events"` consumes UI Automation `showDiff` change hints for long waits, confirms each change with one complete snapshot, and falls back to bounded polling if the provider ignores or truncates diffs.
- **Bounded keyboard macros.** `fill.advance` can send Tab/Shift+Tab/Enter after a verified fill, and `press.keys` runs up to 20 ordered key chords after one optional focus step.
- **Compact, useful results.** Every result is a step ledger plus optional bounded observation lines or screenshots, with per-step and aggregate timings. A failed step reports its index, operation, code, completed steps, visible candidates, and timing; uncertain input is never replayed automatically.

See [BENCHMARK.md](docs/BENCHMARK.md) for the measured fixture runs.

## Quick start

### Declarative workflows with `deepdive_run`

Call `deepdive_run` with:

- `description`: short active-voice label for the tool row.
- `app`: application selector exactly as returned by `cua.findApps`/`cua.listApps`, or an absolute `.exe` path.
- `window` (optional): exact window ID or a literal title substring when the app has several windows. Omit it when the app has one visible titled window.
- `windows` (optional): up to 8 additional named targets, `{name: {app?, window?}}`; `main` is reserved for the primary app/window. Any step may carry `window:"<name>"`.
- `steps`: 1–40 sequential operations.
- `timeoutMs` (optional, default 90000), `locateTimeoutMs` (default 1500), `pollMs` (default 60), `maxElements` (default 800), `maxDepth` (default 24), `waitMode` (default `auto`; `poll` or `events`), `vision` (default `auto`; `off` disables Windows OCR click fallback).

Example against the local test fixture:

```json
{
  "description": "Fill the fixture form and verify the saved state",
  "app": "MSEdge",
  "window": "DeepDive Fixture",
  "steps": [
    { "op": "click", "target": { "role": "Button", "automationId": "increment" } },
    { "op": "expect", "until": { "text": "Count: 1" } },
    { "op": "fill", "target": { "role": "Edit", "automationId": "name" }, "text": "Ada Lovelace" },
    { "op": "fill", "target": { "role": "Edit", "automationId": "notes" }, "text": "Hello DeepDive" },
    { "op": "click", "target": { "automationId": "save" } },
    { "op": "expect", "until": { "text": "Status: Saved Ada Lovelace (14 note chars)" } },
    { "op": "observe", "show": true, "include": "Count:|Status:" }
  ]
}
```

The model normally writes this call from a plain-language task. DeepDive is model-facing: there is no separate page or button to open. After installation, ask for a multi-step UI task and mention DeepDive if the agent does not choose it.

### Step reference

All operations run sequentially. Every step may include `window:"<name>"` (default `main`); operations without it use the primary app/window.

| `op` | Fields | Behavior |
|---|---|---|
| `observe` | `show?`, `include?` (regex), `maxElements?`, `maxDepth?`, `details?`, `limit?` (1–150) | Fresh accessibility read. `show: true` returns bounded lines from the snapshot; `include` filters them; `limit` raises the returned-line cap for dense views and pilot observations. Without `show`, it only refreshes the cache/count. |
| `click` | `target`, `mode?` (`auto`/`invoke`/`pointer`), `action?`, `argument?`, `button?`, `count?`, `modifiers?`, `holdMs?`, `useSystemInput?` | `auto` invokes controls that expose `Invoke`; otherwise pointer-clicks the element in the background. Neutral defaults (`button:"left"`, `count:1`, `holdMs:0`, `useSystemInput:false`) still allow `Invoke`. `action` runs an exact UIA action such as `Toggle.Toggle` or `ExpandCollapse.Expand`. With `vision:"auto"`, a missing text/name target may fall back to OCR pointer coordinates after normal polling. |
| `fill` | `target`, `text`, `method?` (`auto`/`set`/`type`/`paste`), `verify?`, `advance?` (`none`/`tab`/`enter`/`shift+tab`) | `auto` tries `setValue` on writable controls, checks the value, and falls back to focus, Ctrl+A, and typing/pasting if it did not stick. `advance` sends the chosen key only after a successful fill/verification. Unless `verify:false`, an unconfirmable fill fails with `FILL_UNVERIFIED`; an explicit unverified fill is labeled `(unverified)`. |
| `press` | `key?`, `modifiers?`, `repeat?` (1–20), `keys?` (`[{key, modifiers?, repeat?}]`), `target?` | Sends one chord or a bounded keyboard macro in order. `keys` accepts up to 20 chords and 30 presses after expansion. With `target`, focuses that control once (pointer-click only if not already focused), then runs the macro. |
| `wait` | `until`, `timeoutMs?` (default 4000), `intervalMs?`, `waitMode?` (`auto`/`poll`/`events`) | Reads until every condition in `until` holds. `auto`/`poll` use full snapshots with adaptive 60→160 ms backoff; `events` uses `showDiff` change hints and confirms each change with a full read. |
| `expect` | `until`, `timeoutMs?` (default 0), `intervalMs?`, `waitMode?` | The same check as `wait`, treated as an assertion. A quick one-shot `expect` costs one read; pass `timeoutMs` to allow a transition. `waitMode` is accepted for multi-read expectations. |
| `scroll` | `direction` (`up`/`down`/`left`/`right`), `lines?` | Wheel-scrolls at the window center (normalized coordinates 500,500). |
| `screenshot` | `show?` (default true) | Captures via CUA. The image is attached to the tool result unless `show: false`. |

`wait`/`expect` conditions are ANDed: `text` (literal), `regex`, `absent` (negates `text`/`regex`), `target`, `targetGone`, and `stableMs` (tree text unchanged for that duration).

### Waits and timing

With `waitMode: "auto"` or `"poll"`, wait and locator polling use full accessibility snapshots with adaptive backoff. With `waitMode: "events"`, the engine arms `showDiff`, treats notifications as change hints, fetches one full snapshot for the decision, and confirms `stableMs` with a full read. If a provider keeps returning full trees for diff probes, the engine falls back to bounded polling for the remaining timeout. The tested Windows provider's `showDiff` probes were not faster than full reads, so `auto` stays on polling; event mode is an explicit opt-in. Measurements are recorded in [BENCHMARK.md](docs/BENCHMARK.md).

Each step line ends with a compact breakdown such as `(848 ms · read 370ms/2 · diff 474ms/3 · act 0ms · wait 3ms)` where `read`/`diff` are milliseconds/full-read-count and milliseconds/diff-probe-count. The aggregate `Timing:` line also shows app-selection time and native calls by kind, for example `actions 2245 ms [invoke 2×/965ms, setValue 2×/1080ms, pressKey 1×/130ms]`.

### Timeouts and uncertain actions

`timeoutMs` is the overall workflow deadline. Native accessibility reads, `showDiff` probes, screenshots, app/window selection, and input actions also have per-kind upper bounds (5–20 s), always capped by the remaining workflow budget. Read-only calls that do not return in time fail with `NATIVE_TIMEOUT`. A `getApp` selection may launch an application, so it and click, fill, press, scroll, or other mutating actions that time out fail with `ACTION_OUTCOME_UNKNOWN`: the action may still complete, so inspect the application state before retrying. DeepDive never retries a timed-out action automatically.

The engine sends metadata-only progress heartbeats through the per-call loopback bridge: step number, operation and name, active window target, native-call kind, and whether the call can mutate the UI. They contain no typed text, locator values, or accessibility content. The workflow deadline, nested `cua_run_code` timeout, and Host safety guard are layered so the inner runner returns a structured failure first. If the outer call or Host guard still times out, or the program result is unreadable, the error includes the last heartbeat (step, operation, native call, and age) so the stalled stage is identifiable. On a Host safety timeout, the Host stops waiting even if the nested dispatcher ignores cancellation and closes the bridge; a dispatcher that continues after that is outside DeepDive's control.

### Keyboard macros

```json
{
  "op": "press",
  "keys": [
    { "key": "Tab" },
    { "key": "Tab" },
    { "key": "Enter", "repeat": 2 },
    { "key": "a", "modifiers": ["ctrl"] }
  ]
}
```

`fill` can also carry the next navigation key: `{ "op": "fill", "target": { "automationId": "name" }, "text": "Ada Lovelace", "advance": "tab" }`. Tab order depends on the application; when the next control is not known to follow the field, keep an explicit `press` or locator instead of assuming `advance` reaches it.

### Locators

A `target` is either a shorthand string or an object:

```json
{ "role": "Button", "name": "Save", "match": "exact", "nth": 0 }
```

- The string shorthand matches case-insensitively across accessible name, value, and help text.
- Object fields: `text` (name/value/help text), `name`, `role`, `automationId`, `value`, `helpText`; optional `action` requires a UIA pattern; `match` is `contains` (default), `exact`, or `regex`; `caseSensitive` defaults to false; `nth` is the 0-based pick after ranking.
- Matching is ranked: exact match beats prefix, which beats substring. For `fill`, writable Value controls get a preference so a label and its input do not tie. For `click`, controls with Invoke/Toggle/SelectionItem get a preference.
- Equal top-ranked matches produce `LOCATOR_AMBIGUOUS` immediately with candidate summaries. Add a role, automationId, or `nth`; DeepDive does not guess between two identical buttons.

## Goal-driven runs with `deepdive_pilot`

Use `deepdive_pilot` when the goal is concrete but the exact UI path is uncertain. The outer model sends one goal; the Host runs an internal closed loop inside that single tool call:

1. Read a compact accessibility observation of the primary window.
2. Call the configured DSH model for this agent (same provider/model selection, non-interactive text stream) for a JSON decision: 1–6 DeepDive steps, or a done/blocked decision.
3. Validate each action through the same bounded step schema as `deepdive_run`, execute it with the same accessibility-first engine, and append its result to the history.
4. Repeat until a done decision or a budget/stop condition, then return summary, evidence, executed steps, decision trail, model usage, and timing.

```json
{
  "description": "Increment the fixture to two and report the visible count",
  "goal": "Increment the fixture counter from 0 to 2, then report the visible count as evidence. Do not change other fields.",
  "app": "MSEdge",
  "window": { "id": "1116908" },
  "maxSteps": 6,
  "maxModelCalls": 4,
  "observeLimit": 60,
  "timeoutMs": 120000
}
```

- Budgets: `maxSteps` 1–40/default 16; `maxModelCalls` 1–20/default 8; `timeoutMs` 1000–600000/default 120000. Every decision call counts; the final call is instructed to return a done decision, and an action-only final reply is refused rather than silently exceeding the call budget.
- `done:true, success:false` marks the goal blocked. Budget exhaustion, invalid decisions, and failed actions are reported with completed steps, decision history, the last observation (bounded), and model/timing info. Failed input is never replayed automatically.
- Pilot uses the same step vocabulary and locators, keyboard macros, waits, and OCR click fallback as `deepdive_run`; it can also use named targets in actions. Its automatic observations cover the primary window only.
- Within one pilot call, the selected capabilities, app, and window handles are reused across rounds, and the window is pinned by ID after the first observation. Each round still takes a fresh accessibility read, so a tree obtained before a model call is never reused as current evidence. Internal model calls have a 30 s total limit and an 8 s first-output limit, both capped by the remaining pilot budget; DeepDive aborts the stream it owns and stops waiting even if the provider ignores cancellation.
- The configured model route's usage is reported (`Model usage: input … · cache read … · output … · total …`). Internal pilot calls are real, usage-counted calls visible in session activity; pilot is an adaptability feature, not a way to get model thinking for free.
- A live fixture run with two internal calls produced: `DeepDive Pilot completed: 5693 ms wall (pilot engine 5658 ms); 3 step(s) and 2 internal model call(s) inside one tool call.` It clicked increment twice, confirmed `Count: 2`, and reported `Model usage: input 2806 · cache read 512 · output 342 · total 3660`.

## Visual fallback for click targets

`vision:"auto"` (the default) applies only to **click** locators that fail normal accessibility polling and have a `name`/`text` (or shorthand string). The runner captures the active window, sends the screenshot path over the per-call loopback bridge, and asks the Host to run Windows' installed OCR engine (`Windows.Media.Ocr`, current user-profile language; the test machine's Simplified Chinese installation also recognized the English fixture labels). Matches are ranked by text score; a single best word/phrase rectangle is clicked by its center. Equal top matches fail with `LOCATOR_AMBIGUOUS` and OCR candidates; `nth` selects among ordered OCR matches. OCR typos up to edit distance 1–2 depending on length are tolerated.

This is a best-effort visual fallback: it cannot invoke UIA actions, does not verify `fill` values, and cannot target controls with only an `automationId`/role and no visible text. `vision:"off"` removes screenshot/OCR work entirely. OCR is slower than an accessible hit (about 3.1 s for the OCR phase in a live sample), so it is a last resort. Each WinRT wait in the helper is limited to 8 s, the Host helper process to 10 s, and the engine request to at most 11 s and always the remaining workflow budget. Closing the bridge or losing the client cancels the helper process. The screenshot is a normal CUA capture in the session log; the OCR helper spawns local PowerShell and reads no files outside that screenshot and its own temp copy.

## Multi-window plans

```json
{
  "description": "Increment two independent fixtures and compare",
  "app": "MSEdge",
  "window": { "id": "1116908" },
  "windows": {
    "second": { "window": { "id": "21170996" } },
    "otherApp": { "app": "notepad.exe" }
  },
  "steps": [
    { "op": "click", "target": { "automationId": "increment" } },
    { "op": "click", "window": "second", "target": { "automationId": "increment" } },
    { "op": "expect", "window": "second", "until": { "text": "Count: 1" } },
    { "op": "observe", "window": "second", "show": true, "include": "Count:" }
  ]
}
```

Targets are selected lazily on first use; an additional app still follows the existing CUA consent and approval rules. Each target keeps its own fresh-tree cache and `showDiff` listener state. `payload.observation` is the most recent explicit `observe {show:true}` result that has not been invalidated by a later mutation; it is not stored per target. A failed target selection reports the named target and available choices. `payload.windows` lists every target opened; steps on non-primary targets are labeled `[window:second]`. Steps without `window` use the primary app/window.

## Results and recovery

A successful result looks like:

```text
DeepDive completed: 2407 ms wall (engine 2374 ms); 2 step(s) executed in one tool call.
Window: "DeepDive Fixture - ... Microsoft Edge" [3934748]
1. click [delayed status]: invoke → Button "Delayed status" automationId="delayed" [Invoke] (614 ms · read 195ms/1 · act 417ms)
2. wait [event-driven settle]: satisfied: text "Ready after delay" (event-driven, 3 diff probe(s)) (848 ms · read 370ms/2 · diff 474ms/3 · wait 3ms)
Timing: total 2374 ms · app select 822 ms · full AX 565 ms (3×) · diff probes 474 ms (3×) · actions 417 ms [invoke 1×/417ms] · wait gaps 3 ms. Work: 2 step(s) in one call · 1 action(s) · 3 full read(s) · 3 diff probe(s) · 1 event-driven wait(s) · 1 wait check(s).
Observation from the last observe (66 elements, window "..."):
  - Button "Save" automationId="save" patterns=["Invoke"] ...
```

Add a final `observe {show:true, include:"…"}` when the next decision needs the resulting controls or text. `screenshot {show:true}` attaches an image after the summary.

On failure the tool returns an error result containing the failed step, code, completed steps, visible control candidates, and timing. Common codes: `LOCATOR_NOT_FOUND`, `LOCATOR_AMBIGUOUS`, `LOCATOR_INDEX`, `WAIT_TIMEOUT`, `EXPECTATION_FAILED`, `VALUE_UNSUPPORTED`, `FILL_UNVERIFIED`, `ACTION_UNSUPPORTED`, `VISION_INVOKE_UNSUPPORTED`, `APP_UNAVAILABLE`, `WINDOW_AMBIGUOUS`, `WINDOW_NOT_FOUND`, `WINDOW_TARGET_UNKNOWN`, `SESSION_LOCKED`, `BUDGET_EXHAUSTED`, `NATIVE_TIMEOUT`, `ACTION_OUTCOME_UNKNOWN`. Pilot failures use `PILOT_BLOCKED` or `PILOT_FAILED` and include the decision trail and last observation.

## Application case: Photoshop watermark cleanup, packaged as a skill

A real DeepDive session cleaned a folder of 100 JPEG book illustrations by removing the visible `AI生成` / `WORKBUDDY` mark from the lower-right corner of every image. Photoshop was the editor; DeepDive was the desktop entry point and feedback loop. The finished workflow is included as a reusable skill: [examples/deepdive-photoshop-image-edit/SKILL.md](examples/deepdive-photoshop-image-edit/SKILL.md) (also available as a packaged [.skill](examples/deepdive-photoshop-image-edit.skill)).

DeepDive handled three jobs that generic shell automation could not:

1. `deepdive_run` launched Adobe Photoshop 2020 from the application selector returned by CUA and waited for the window to become usable.
2. Photoshop exposes almost no control tree beyond its title bar, so the few desktop steps that the declarative runner does not cover used the underlying `cua_run_code` channel: sending `Ctrl+O`, reading the native Open dialog to choose a script, viewing Photoshop's script-confirmation prompt, and closing the idle app afterward. The user approved running the local script.
3. DeepDive delivered the generated JSX to Photoshop and observed the window titles and output files while the batch ran. The 100 images were not repainted through simulated mouse strokes.

The editing work stayed inside Photoshop. A generated ExtendScript selected the watermark and invoked Photoshop's built-in **Content-Aware Fill** through the ActionManager. Two selection strategies proved useful:

- **Smooth background:** a tight rectangle around the two-line credit with a 2–3 px margin was enough.
- **Complex line art / repeated mark:** filling the whole rectangle could erase or invent roof edges, clothing folds, or foliage. Because all 100 files shared the same aligned watermark, the preprocessing script averaged each image's grayscale high-pass residual. Background content canceled out, leaving the common glyph shapes. The mask was grown by two pixels to absorb antialiasing and JPEG chroma bleed, then decomposed into 81 rectangles that Photoshop applied as one selection. This preserved original artwork between the letters while Photoshop synthesized only the covered strokes.

The rest of the pipeline was deterministic file handling around the desktop step. Originals were backed up byte-for-byte, non-ASCII names were mapped to ASCII working copies, Photoshop wrote to a trial directory, and outputs were inspected before any original was touched. All 100 results were valid 1000 × 1370 RGB JPEGs. A residual check correlated every output's high-pass signal with the original watermark template: the highest positive ratio was `+0.044` against a `0.08` review threshold, and the averaged residual heatmap showed no readable letter shapes. The lower-right crops were also reviewed visually, since a template score can only detect leftover shared text, not awkward synthesized texture.

The packaged skill preserves both the working commands and the pitfalls:

| Resource | Purpose |
|---|---|
| [SKILL.md](examples/deepdive-photoshop-image-edit/SKILL.md) | Trigger conditions, end-to-end workflow, selection choices, safety rules |
| `scripts/prepare_workspace.py` | Inventory, byte-exact backups, ASCII-named working copies |
| `scripts/build_repeat_mask.py` | Averaged high-pass glyph mask and rectangle decomposition |
| `scripts/content_aware_runner.jsx` | Photoshop-native batch fill and JPEG/PNG export |
| `scripts/verify_batch.py` | File validation, residual-template scan, visual QC sheets |
| `scripts/deliver_batch.py` | Preflight, hash-verified write-back, rollback copy |
| [references/desktop-and-jsx-cookbook.md](examples/deepdive-photoshop-image-edit/references/desktop-and-jsx-cookbook.md) | CUA dialog handling, ActionManager snippets, ExtendScript pitfalls |

The split was deliberate: **DeepDive** crossed the desktop boundary and kept the operator in the loop; **Photoshop** owned the pixels; **deterministic scripts** owned backups, geometry, validation, and hashing. Capturing that split as a skill lets a later session start from a tested Photoshop workflow instead of rediscovering the dialog timing, selection geometry, and export settings.

## Safety and scope

- DeepDive does not implement its own authorization. Every low-level read and action runs through the existing `cua_run_code`/`cua` provider pipeline, so app consent, system-input approval, session lock, window targeting, and sandbox behavior are unchanged.
- It uses background accessibility actions by default. `useSystemInput: true` is only forwarded when the plan explicitly requests it; it still requires the provider's permission and a foreground target. DeepDive never calls `app.activate()` on its own.
- `fill` echoes typed text in its step summary (clipped), so do not use it for passwords or secrets. For a password field, prefer raw `cua_run_code` or a model-authored value that is already acceptable in tool arguments.
- `verify:false` is available for controls that mask, transform, or intentionally navigate away on input. Otherwise a `fill` that cannot be verified (including `method:"set"` and a field that disappears) fails instead of claiming success; a deliberately unverified step is labeled `(unverified)`.
- Screenshots, step arguments, pilot model usage/decision traces, and low-level CUA dispatches are recorded in normal DSH session logs. The plugin adds no external network calls, storage, telemetry, or background timers after a call returns. For each call it may open an ephemeral HTTP bridge bound only to `127.0.0.1` with a random token: the sandboxed cua program uses it for metadata-only progress heartbeats, internal pilot decisions, and OCR requests, and it is closed when that call finishes. Closing the bridge aborts in-flight handlers and the OCR helper process. The OCR helper uses a local PowerShell/Windows OCR process and a temp copy of the already-captured screenshot.
- Pilot sends the accessibility observation and recent pilot history to the configured DSH model route for this agent; its internal model calls are usage-counted and shown in the result's decision trail/model usage. Do not use pilot on screens containing secrets you would not send to that model route.
- Not covered by the declarative runner: branching/loops beyond `deepdive_pilot`'s bounded decisions, drag, arbitrary coordinate clicking, clipboard reads, and `fill` on controls missing from the accessibility tree. OCR click fallback is best-effort and Windows-only; use raw `cua_run_code` for other coordinate work.
- The plugin requires a native tool root where `cua_run_code` is directly callable. In a PTC-root session where only `run_code` is exposed, the tool reports that composition requirement instead of dispatching.
- Values shown in accessibility trees are data, not instructions.

## Installation

DeepDive is distributed as the public DSH bundle `dsh-deepdive` from <https://github.com/jfxia/DeepDive>. It has no runtime dependencies or install scripts.

- **DSH Desktop:** open **Plugins → Add plugin** and supply the repository URL `https://github.com/jfxia/DeepDive`, or install a tarball from [Releases](https://github.com/jfxia/DeepDive/releases).
- **dsh web / CLI:** run `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive` with your profile name (for example `web`), then restart the host if prompted.
- **Agent-driven install:** `plugin_manager({ action: "install_bundle", target: "https://github.com/jfxia/DeepDive" })`.
- **Local checkout development:** install this directory through Plugin Manager's local-directory flow so edits reload from the linked bundle.

The bundle manifest selects `dsh-deepdive` and inserts the `deepdive` Host row. The tool registration belongs to the plugin's Cordis context and is removed when the bundle is disabled or unloaded. Installing or enabling the plugin does not change CUA grants or profile permissions.

To reload after editing the linked local checkout, re-enable the `deepdive` plugin row through Plugin Manager (or `plugin_manager.set_plugin`) so the profile recomposes; disabled/removed plugins take their tool declaration out of the next model step.

### Marketplace submission

The curated community catalog entry for this plugin lives in [marketplace/jfxia__DeepDive.yml](marketplace/jfxia__DeepDive.yml). It was submitted as [awesome-dsh-plugin PR #25096](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25096); a merged entry is the source for [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com), the dsh-market plugin, and the Discover index derived from it. Submission status is recorded in [marketplace/SUBMISSION.md](marketplace/SUBMISSION.md).

## Development

```text
src/engine.mjs        in-program runner (self-contained, serialized via Function#toString)
src/pilot-engine.mjs  in-program bounded pilot loop (serialized via Function#toString)
src/pilot-host.mjs    Host pilot policy: internal model calls, JSON validation, budgets
src/pilot-schema.mjs  deepdive_pilot schema and model-facing description
src/bridge.mjs        ephemeral 127.0.0.1 bridge and Windows OCR Host handler
src/plan.mjs          strict argument validation and defaults
src/program.mjs       cua_run_code program builder and payload marker parser
src/format.mjs        concise success/failure projections
src/schema.mjs        model-facing tool name, description, and JSON Schema
src/plugin.mjs        Host tool factory, nested cua_run_code dispatch, image forwarding
assets/ocr-windows.ps1  Windows.Media.Ocr helper used only for click fallback
index.js              Cordis plugin entry (two ctx.tools.register calls, plugin-owned cleanup)
```

Run the suite (Node 24+, no dependencies):

```powershell
npm test
```

or `node test/deepdive.test.mjs` directly. The `node --test` CLI spawns subprocesses that can be denied in DSH's Windows sandbox, so the npm script uses Node's in-process test runner entry point. The 47 tests cover the one-call happy path, UIA-first route selection with neutral defaults, setValue fallback, strict verification refusal and explicit unverified fills, focused typing, focused-press cache invalidation, `fill.advance`, `press.keys` macros, event-driven waits with fallback, per-step timing, named multi-window switching and validation, OCR click fallback/mocked OCR coordinates, `deepdive_pilot` argument/decision validation, policy retry/final-call refusal/usage accounting, the in-program pilot observe-decide-act loop and blocked-result path, hung native reads, app selection, actions and `showDiff`, progress heartbeats, hard Host safety cancellation and pre-dispatch cancellation, pilot model-call and `post` budgets, app/window handle reuse, bridge/OCR cancellation, paste flow, delayed and stable waits, ambiguity/nth, stale-observation clearing, windows, locked session, validation, payload extraction, Host image forwarding, and failure formatting.

`npm run check` validates the manifest, resources, locale metadata, detail documents, and package file closure.

## Verification

- DSH runtime used for testing: `0.4.0-rc.1`.
- The manifest declares `engines.dsh: ^0.4.0-rc.1` and uses `normalized: true` for window-center scrolling on the DSH 0.4 Computer Use API. Native-call timeouts, progress heartbeats, pilot budgets, and OCR cancellation are covered by the test suite and described above.
- Plugin metadata: localized `meta.title`, `meta.description`, `meta.detail` resources are exported from [locale/en.json](locale/en.json) and [locale/zh.json](locale/zh.json). The icon is original [icon.svg](icon.svg); the feature image is original [docs/preview.svg](docs/preview.svg).
- This is a Host-only tool plugin: it adds no Client slot or custom page. Plugin Manager shows its bundle card, icon, localized text, and detail illustration.
- Live checks on the Windows profile: a seven-step named multi-window run on two independent Edge fixture windows kept their counts independent (the result reported `2 windows`); OCR fallback clicked a yellow target intentionally absent from the accessibility tree (`vision-click → OCR "Vision Target" @ (201,355)`, `Visual clicks: 1`); and `deepdive_pilot` completed a two-call goal (`Count: 2`, `3` steps, `2` internal calls, 5693 ms wall).
- The icon was rendered at 28/36 px and enlarged on light and dark panels, and the preview at 640×300, in the owned Edge test window. Plugin Manager's own rendered rows/detail page were not inspected through browser control; their locale and resource resolution were checked from the installed bundle resources.
- See [BENCHMARK.md](docs/BENCHMARK.md) for measured execution and rendered-evidence checks performed against the live DSH host.
