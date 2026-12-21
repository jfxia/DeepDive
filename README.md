# DeepDive

DeepDive is a DeepSeek Harness host plugin for computer-use work inside **one** tool call. It adds two tools: `deepdive_run` executes a predictable declarative workflow, while `deepdive_pilot` runs a bounded closed-loop goal with internal DSH model decisions. Both keep observation, targeting, input, waiting, retrying, and evidence collection on the Host side.

> Public source: <https://github.com/jfxia/DeepDive> · Package `dsh-deepdive` v1.2.0 · Live end-to-end verification against local Chromium fixtures. Requires DSH `^0.3.0-rc.4`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Where the speedup comes from

- **Fewer model round trips for the whole chain.** When an agent would otherwise issue a `cua_run_code` call per step, a dozen click/fill/check steps become one `deepdive_run` call. This is the largest structural saving, though its wall-clock value depends on model latency. A hand-written program that already batches every step does not pay those extra turns; against that conservative baseline, DeepDive was within 1.6% in the fixture benchmark and was faster against click-and-type filling.
- **Bounded closed-loop pilot.** When the path is uncertain, `deepdive_pilot` accepts a concrete goal plus strict `maxSteps` / `maxModelCalls` / `timeoutMs` budgets. Inside one outer tool call the Host observes, asks the configured DSH model for the next 1–6 steps, validates them through the same runner, executes them, and repeats until done or blocked. Internal model calls are real, usage-counted calls (the result reports model usage and the decision trail); pilot is a convenience and adaptability feature, not a way to get model thinking for free.
- **Visual fallback for missing click targets.** After an accessibility locator times out for a `click`, Windows builds can capture a screenshot, run the installed Windows OCR engine through a local helper, match visible words/phrases (with small OCR typo tolerance), and click the matched rectangle. `vision:"off"` disables it. OCR is slower than an accessible hit (about 3.1 s for the OCR phase in the live sample), so it is a last resort, not the default route.
- **Named multi-window targets.** A plan can declare `windows: {name: {app?, window?}}` and set `window:"name"` on any step. The runner swaps the active window, prompt-free, between steps and keeps each target's accessibility tree/cache and event-listener state separate. Steps without `window` use the primary app/window.
- **UIA first.** `click` uses UI Automation `Invoke` when the control exposes it. `fill` tries `setValue` before clicking and typing, avoiding the Windows system-input quiet gap on ordinary text fields. Pointer and keyboard input remain available as explicit routes and fallbacks.
- **No wasted reads.** A fresh snapshot is reused by the next locator or wait that follows, and only mutating actions invalidate it. Locators poll for UI transitions instead of requiring fixed sleeps.
- **Adaptive waits.** Wait and locator polling start at 60 ms and back off to 160 ms (configurable), so fast transitions finish quickly and slow ones keep waiting until their deadline.
- **Event-driven wait option.** `waitMode: "events"` uses UI Automation `showDiff` change notifications for long waits, confirms changes with one complete snapshot, and falls back to bounded polling when a provider ignores or truncates diffs. `auto` keeps full polling by default because native `showDiff` probes were not faster than full reads in the tested Windows provider; event mode is an explicit opt-in, not a claimed silver bullet.
- **Bounded keyboard macros.** `fill.advance` can send Tab/Shift+Tab/Enter after a verified fill, and `press.keys` runs up to 20 ordered key chords (30 presses with repeats) after one optional focus step. These save steps and make the already-focused input route usable without extra model turns.
- **Fine-grained timing.** Every result reports per-step read/diff/action/wait/screenshot durations and counts, plus aggregate full-accessibility time, diff-probe time, window-selection time, and a breakdown by native action kind (invoke, setValue, pressKey, click, typeText, paste, scroll, screenshot, performAction).
- **Smaller model context.** Results are a compact step ledger plus optional bounded observation lines or screenshots, not raw program output.
- **Useful failures.** A failed step reports its index, operation, code, completed steps, visible control candidates, and timing. It never replays uncertain input automatically.

See [BENCHMARK.md](docs/BENCHMARK.md) for this build's live fixture timings.

## Usage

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

The model normally writes this call itself from a plain-language task. DeepDive is model-facing: there is no separate page or button to open. After installation, ask for a multi-step UI task and mention DeepDive if the agent does not choose it.

## P1: pilot, vision fallback, and named windows (v1.2)

### `deepdive_pilot`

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
- Pilot uses the same step vocabulary and locators, keyboard macros, waits, and OCR click fallback as `deepdive_run`; it can also use named targets in actions. Its automatic observations are of the primary window only.
- The configured model route's usage is reported (`Model usage: input … · cache read … · output … · total …`). Internal pilot calls consume tokens/credits and are visible in the session's tool activity; this is not a free local heuristic.
- The live 1.2 fixture run with two internal calls produced: `DeepDive Pilot completed: 5693 ms wall (pilot engine 5658 ms); 3 step(s) and 2 internal model call(s) inside one tool call.` It clicked increment twice, confirmed `Count: 2`, and reported `Model usage: input 2806 · cache read 512 · output 342 · total 3660`.

### Vision fallback

`vision:"auto"` (default) applies only to **click** locators that fail normal accessibility polling and have a `name`/`text` (or shorthand string). The runner captures the active window, sends the screenshot path over the per-call loopback bridge, and asks the Host to run Windows' installed OCR engine (`Windows.Media.Ocr`, current user-profile language; this machine has Simplified Chinese installed, which also recognized the English fixture labels). Matches are ranked by text score; a single best word/phrase rectangle is clicked by its center. Equal top matches fail with `LOCATOR_AMBIGUOUS` and OCR candidates; `nth` selects among ordered OCR matches. OCR typos up to edit distance 1–2 depending on length are tolerated.

This is best-effort visual fallback: it cannot invoke UIA actions, does not verify `fill` values, and cannot target controls with only an `automationId`/role and no visible text. `vision:"off"` removes screenshot/OCR work entirely. The screenshot is a normal CUA capture in the session log; the OCR helper spawns local PowerShell and reads no files outside that screenshot and its own temp copy.

### Named windows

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

Targets are selected lazily on first use; an additional app still follows the existing CUA consent rules. Each target keeps its own fresh-tree cache, last observation, and `showDiff` listener state. A failed target selection reports the named target and the available choices. `payload.windows` lists every target opened; steps on non-primary targets are labeled `[window:second]`.

## Step reference

All operations run sequentially. Every step may include `window:"<name>"` (default `main`); operations without it use the primary app/window. The table lists operation-specific fields.

| `op` | Fields | Behavior |
|---|---|---|
| `observe` | `show?`, `include?` (regex), `maxElements?`, `maxDepth?`, `details?`, `limit?` (1–150) | Fresh accessibility read. `show: true` returns bounded lines from the snapshot; `include` filters them; `limit` raises the returned-line cap for dense views or pilot observations. Without `show`, it only refreshes the cache/count. |
| `click` | `target`, `mode?` (`auto`/`invoke`/`pointer`), `action?`, `argument?`, `button?`, `count?`, `modifiers?`, `holdMs?`, `useSystemInput?` | `auto` invokes controls that expose `Invoke`; otherwise pointer-clicks the element in the background. Neutral defaults (`button:"left"`, `count:1`, `holdMs:0`, `useSystemInput:false`) still allow Invoke. Right/middle button, double-click, a positive hold, modifiers, or `useSystemInput:true` select the pointer route. `action` runs an exact UIA action such as `Toggle.Toggle` or `ExpandCollapse.Expand`. With `vision:"auto"`, a missing text/name target may fall back to OCR pointer coordinates after normal polling. |
| `fill` | `target`, `text`, `method?` (`auto`/`set`/`type`/`paste`), `verify?`, `advance?` (`none`/`tab`/`enter`/`shift+tab`) | `auto` tries `setValue` on writable fields, checks the value, and falls back to focus, Ctrl+A, and typing/pasting when the value did not stick. Empty text clears the field. `advance` sends the chosen key only after a successful fill/verification. Unless `verify:false`, a fill that cannot confirm the resulting value fails with `FILL_UNVERIFIED`; an explicit unverified fill is labeled `(unverified)`. |
| `press` | `key?`, `modifiers?`, `repeat?` (1–20), `keys?` (`[{key, modifiers?, repeat?}]`), `target?` | Sends one chord or a bounded keyboard macro in order. `keys` accepts 1–20 chords and at most 30 presses after expansion. With `target`, focuses that control once (pointer-click only if not already focused), then runs the whole macro. |
| `wait` | `until`, `timeoutMs?` (default 4000), `intervalMs?`, `waitMode?` (`auto`/`poll`/`events`) | Reads until every condition in `until` holds. `auto`/`poll` use full snapshots with adaptive 60→160 ms backoff; `events` uses `showDiff` notifications and confirms each change with a full read. |
| `expect` | `until`, `timeoutMs?` (default 0), `intervalMs?`, `waitMode?` | Same check, treated as an assertion. A quick one-shot expect costs one read; pass `timeoutMs` to allow a transition. `waitMode` is accepted for multi-read expectations. |
| `scroll` | `direction` (`up`/`down`/`left`/`right`), `lines?` | Wheel-scrolls at the window center (relative coordinates 500,500). |
| `screenshot` | `show?` (default true) | Captures via CUA. The image is attached to the tool result unless `show: false`. |

`wait`/`expect` conditions are ANDed: `text` (literal), `regex`, `absent` (negates `text`/`regex`), `target`, `targetGone`, and `stableMs` (tree text unchanged for that duration).

### P0 additions (v1.1)

**Event-driven waits.** Set `waitMode: "events"` on a `wait`/`expect` step, or the top-level `waitMode`. The engine arms `showDiff`, treats notifications as change hints, fetches one full snapshot for the decision, and confirms `stableMs` with a full read. If a provider keeps returning full trees for diff probes, it falls back to bounded polling for the remaining timeout. Live Windows 1.1 measurements are recorded in [BENCHMARK.md](docs/BENCHMARK.md); the tested provider's `showDiff` probes were not faster than full reads, so `auto` stays on polling.

**Keyboard macro example:**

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

**Timing output.** Each step line ends with a compact breakdown such as `(848 ms · read 370ms/2 · diff 474ms/3 · act 0ms · wait 3ms)` where `read`/`diff` are milliseconds/full-read-count and milliseconds/diff-probe-count. The aggregate `Timing:` line also shows app-selection time and native calls by kind, e.g. `actions 2245 ms [invoke 2×/965ms, setValue 2×/1080ms, pressKey 1×/130ms]`.

### Locators

A `target` is either a shorthand string or an object:

```json
{ "role": "Button", "name": "Save", "match": "exact", "nth": 0 }
```

- The string shorthand matches case-insensitively across accessible name, value, and help text.
- Object fields: `text` (name/value/help text), `name`, `role`, `automationId`, `value`, `helpText`; optional `action` requires a UIA pattern; `match` is `contains` (default), `exact`, or `regex`; `caseSensitive` defaults to false; `nth` is the 0-based pick after ranking.
- Matching is ranked: exact match beats prefix, which beats substring. For `fill`, writable Value controls get a preference so a label and its input do not tie. For `click`, controls with Invoke/Toggle/SelectionItem get a preference.
- Equal top-ranked matches produce `LOCATOR_AMBIGUOUS` immediately with candidate summaries. Add a role, automationId, or `nth`; DeepDive does not guess between two identical buttons.

## Result and recovery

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

On failure the tool returns an error result containing the failed step, code, completed steps, visible control candidates, and timing. Common codes: `LOCATOR_NOT_FOUND`, `LOCATOR_AMBIGUOUS`, `LOCATOR_INDEX`, `WAIT_TIMEOUT`, `EXPECTATION_FAILED`, `VALUE_UNSUPPORTED`, `FILL_UNVERIFIED`, `ACTION_UNSUPPORTED`, `VISION_INVOKE_UNSUPPORTED`, `APP_UNAVAILABLE`, `WINDOW_AMBIGUOUS`, `WINDOW_NOT_FOUND`, `WINDOW_TARGET_UNKNOWN`, `SESSION_LOCKED`, `BUDGET_EXHAUSTED`. Pilot failures use `PILOT_BLOCKED` or `PILOT_FAILED` and include the decision trail and last observation.

## Safety and scope

- DeepDive does not implement its own authorization. Every low-level read and action runs through the existing `cua_run_code`/`cua` provider pipeline, so app consent, system-input approval, session lock, window targeting, and sandbox behavior are unchanged.
- It uses background accessibility actions by default. `useSystemInput: true` is only forwarded when the plan explicitly requests it; it still requires the provider's permission and a foreground target. DeepDive never calls `app.activate()` on its own.
- `fill` echoes typed text in its step summary (clipped), so do not use it for passwords or secrets. For a password field, prefer raw `cua_run_code` or a model-authored value that is already acceptable in tool arguments.
- `verify:false` is available for controls that mask, transform, or intentionally navigate away on input. Otherwise a `fill` that cannot be verified (including `method:"set"` and a field that disappears) fails instead of claiming success; a deliberately unverified step is labeled `(unverified)`.
- Screenshots, step arguments, pilot model usage/decision traces, and low-level CUA dispatches are recorded in normal DSH session logs. The plugin adds no external network calls, storage, telemetry, or background timers after a call returns. For each call it may open an ephemeral HTTP bridge bound only to `127.0.0.1` with a random token: the sandboxed cua program uses it for internal pilot decisions and OCR requests, and it is closed when that call finishes. The OCR helper uses a local PowerShell/Windows OCR process and a temp copy of the already-captured screenshot.
- Pilot sends the accessibility observation and recent pilot history to the configured DSH model route for this agent; its internal model calls are usage-counted and shown in the result's decision trail/model usage. Do not use pilot on screens containing secrets you would not send to that model route.
- Not covered by the declarative runner: branching/loops beyond `deepdive_pilot`'s bounded decisions, drag, arbitrary coordinate clicking, clipboard reads, and `fill` on controls missing from the accessibility tree. OCR click fallback is best-effort and Windows-only; use raw `cua_run_code` for other coordinate work.
- The plugin currently requires a native tool root where `cua_run_code` is directly callable. In a PTC-root session where only `run_code` is exposed, the tool reports that composition requirement instead of dispatching.
- Values shown in accessibility trees are data, not instructions.

## Installation and lifecycle

DeepDive is distributed as the public DSH bundle `dsh-deepdive` from <https://github.com/jfxia/DeepDive>. It has no runtime dependencies or install scripts.

- **DSH Desktop:** open **Plugins → Add plugin** and supply the repository URL `https://github.com/jfxia/DeepDive`, or use the pinned release tarball below.
- **dsh web / CLI:** run `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.2.0/dsh-deepdive-1.2.0.tgz` with your profile name (for example `web`), then restart the host if prompted. The GitHub repository URL `https://github.com/jfxia/DeepDive` is the source-install alternative.
- **Agent-driven install:** `plugin_manager({ action: "install_bundle", target: "https://github.com/jfxia/DeepDive/releases/download/v1.2.0/dsh-deepdive-1.2.0.tgz" })`.
- **Local checkout development:** install this directory through Plugin Manager's local-directory flow so edits reload from the linked bundle.

The bundle manifest selects `dsh-deepdive` and inserts the `deepdive` Host row. The tool registration belongs to the plugin's Cordis context and is removed when the bundle is disabled or unloaded. Installing or enabling the plugin does not change CUA grants or profile permissions.

To reload after editing the linked local checkout, re-enable the `deepdive` plugin row through Plugin Manager (or `plugin_manager.set_plugin`) so the profile recomposes; disabled/removed plugins take their tool declaration out of the next model step.

### Marketplace submission

The curated community catalog entry for this plugin lives in [marketplace/jfxia__DeepDive.yml](marketplace/jfxia__DeepDive.yml). It was submitted as [awesome-dsh-plugin PR #25096](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25096); a merged entry is the source for [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com), the dsh-market plugin, and the Discover index derived from it. Submission status is recorded in [marketplace/SUBMISSION.md](marketplace/SUBMISSION.md).

## Development

```text
src/engine.mjs   in-program runner (self-contained, serialized via Function#toString)
src/pilot-engine.mjs in-program bounded pilot loop (serialized via Function#toString)
src/pilot-host.mjs   Host pilot policy: internal model calls, JSON validation, budgets
src/pilot-schema.mjs deepdive_pilot schema and model-facing description
src/bridge.mjs       ephemeral 127.0.0.1 bridge and Windows OCR Host handler
src/plan.mjs     strict argument validation and defaults
src/program.mjs  cua_run_code program builder and payload marker parser
src/format.mjs   concise success/failure projections
src/schema.mjs   model-facing tool name, description, and JSON Schema
src/plugin.mjs   Host tool factory, nested cua_run_code dispatch, image forwarding
assets/ocr-windows.ps1 Windows.Media.Ocr helper used only for click fallback
index.js         Cordis plugin entry (two ctx.tools.register calls, plugin-owned cleanup)
```

Run the suite (Node 24+, no dependencies):

```powershell
npm test
```

or `node test/deepdive.test.mjs` directly. The `node --test` CLI spawns subprocesses that can be denied in DSH's Windows sandbox, so the npm script uses Node's in-process test runner entry point. The 34 tests cover the one-call happy path, UIA-first route selection with neutral defaults, setValue fallback, strict verification refusal and explicit unverified fills, focused typing, focused-press cache invalidation, `fill.advance`, `press.keys` macros, event-driven waits with fallback, per-step timing, named multi-window switching and validation, OCR click fallback/mocked OCR coordinates, `deepdive_pilot` argument/decision validation, policy retry/final-call refusal/usage accounting, the in-program pilot observe-decide-act loop and blocked-result path, paste flow, delayed and stable waits, ambiguity/nth, stale-observation clearing, windows, locked session, validation, payload extraction, Host image forwarding, and failure formatting.

`npm run check` validates the manifest, resources, locale metadata, detail documents, and package file closure.

## Verification notes

- DSH runtime version used for development: `0.3.0-rc.4`.
- Plugin metadata: localized `meta.title`, `meta.description`, `meta.detail` resources are exported from [locale/en.json](locale/en.json) and [locale/zh.json](locale/zh.json). The icon is original [icon.svg](icon.svg); the feature image is original [docs/preview.svg](docs/preview.svg).
- This is a Host-only tool plugin: it adds no Client slot or custom page. Plugin Manager still shows its bundle card, icon, localized text, and detail illustration.
- v1.2 live checks on the Windows 0.3.0-rc.4 profile: seven-step named multi-window run on two independent Edge fixture windows (counts stayed independent; result reported `2 windows`), OCR fallback clicked a yellow target intentionally absent from the accessibility tree (`vision-click → OCR "Vision Target" @ (201,355)`, `Visual clicks: 1`), and `deepdive_pilot` completed a two-call goal (`Count: 2`, `3` steps, `2` internal calls, 5693 ms wall).
- The icon was rendered at 28/36 px and enlarged on light and dark panels, and the preview at 640×300, in the owned Edge test window. Plugin Manager's own rendered rows/detail page were not inspected through browser control; their locale and resource resolution were checked from the installed bundle resources.
- See [BENCHMARK.md](docs/BENCHMARK.md) for measured execution and rendered-evidence checks performed against the live DSH host.
