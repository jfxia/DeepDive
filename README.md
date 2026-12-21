# DeepDive

DeepDive is a DeepSeek Harness host plugin that speeds up computer-use work by executing a complete, predictable desktop workflow inside **one** tool call. It adds the `deepdive_run` tool: the model supplies one app window and a short list of steps, and DeepDive keeps observation, targeting, input, waiting, retrying, and evidence collection on the Host side.

> Public source: <https://github.com/jfxia/DeepDive> · Package `dsh-deepdive` v1.0.0 · Live end-to-end verification against a local Chromium fixture. Requires DSH `^0.3.0-rc.4`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Where the speedup comes from

- **Fewer model round trips for the whole chain.** When an agent would otherwise issue a `cua_run_code` call per step, a dozen click/fill/check steps become one `deepdive_run` call. This is the largest structural saving, though its wall-clock value depends on model latency. A hand-written program that already batches every step does not pay those extra turns; against that conservative baseline, DeepDive was within 1.6% in the fixture benchmark and was faster against click-and-type filling.
- **UIA first.** `click` uses UI Automation `Invoke` when the control exposes it. `fill` tries `setValue` before clicking and typing, avoiding the Windows system-input quiet gap on ordinary text fields. Pointer and keyboard input remain available as explicit routes and fallbacks.
- **No wasted reads.** A fresh snapshot is reused by the next locator or wait that follows, and only mutating actions invalidate it. Locators poll for UI transitions instead of requiring fixed sleeps.
- **Adaptive waits.** Wait and locator polling start at 60 ms and back off to 160 ms (configurable), so fast transitions finish quickly and slow ones keep waiting until their deadline.
- **Smaller model context.** Results are a compact step ledger plus optional bounded observation lines or screenshots, not raw program output.
- **Useful failures.** A failed step reports its index, operation, code, completed steps, visible control candidates, and timing. It never replays uncertain input automatically.

See [BENCHMARK.md](docs/BENCHMARK.md) for this build's live fixture timings.

## Usage

Call `deepdive_run` with:

- `description`: short active-voice label for the tool row.
- `app`: application selector exactly as returned by `cua.findApps`/`cua.listApps`, or an absolute `.exe` path.
- `window` (optional): exact window ID or a literal title substring when the app has several windows. Omit it when the app has one visible titled window.
- `steps`: 1–40 sequential operations.
- `timeoutMs` (optional, default 90000), `locateTimeoutMs` (default 1500), `pollMs` (default 60), `maxElements` (default 800), `maxDepth` (default 24).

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

## Step reference

All operations run sequentially on one window.

| `op` | Fields | Behavior |
|---|---|---|
| `observe` | `show?`, `include?` (regex), `maxElements?`, `maxDepth?`, `details?` | Fresh accessibility read. `show: true` returns bounded lines from the snapshot; `include` filters them. Without `show`, it only refreshes the cache/count. |
| `click` | `target`, `mode?` (`auto`/`invoke`/`pointer`), `action?`, `argument?`, `button?`, `count?`, `modifiers?`, `holdMs?`, `useSystemInput?` | `auto` invokes controls that expose `Invoke`; otherwise pointer-clicks the element in the background. Neutral defaults (`button:"left"`, `count:1`, `holdMs:0`, `useSystemInput:false`) still allow Invoke. Right/middle button, double-click, a positive hold, modifiers, or `useSystemInput:true` select the pointer route. `action` runs an exact UIA action such as `Toggle.Toggle` or `ExpandCollapse.Expand`. |
| `fill` | `target`, `text`, `method?` (`auto`/`set`/`type`/`paste`), `verify?` | `auto` tries `setValue` on writable fields, checks the value, and falls back to focus, Ctrl+A, and typing/pasting when the value did not stick. Empty text clears the field. Unless `verify:false`, a fill that cannot confirm the resulting value fails with `FILL_UNVERIFIED`; an explicit unverified fill is labeled `(unverified)`. |
| `press` | `key`, `modifiers?`, `target?` | Sends one key chord. With `target`, pointer-clicks that control first to focus it. |
| `wait` | `until`, `timeoutMs?` (default 4000), `intervalMs?` | Polls fresh snapshots until every condition in `until` holds. |
| `expect` | `until`, `timeoutMs?` (default 0) | Same check, treated as an assertion. A quick one-shot expect costs one read; pass `timeoutMs` to allow a transition. |
| `scroll` | `direction` (`up`/`down`/`left`/`right`), `lines?` | Wheel-scrolls at the window center (relative coordinates 500,500). |
| `screenshot` | `show?` (default true) | Captures via CUA. The image is attached to the tool result unless `show: false`. |

`wait`/`expect` conditions are ANDed: `text` (literal), `regex`, `absent` (negates `text`/`regex`), `target`, `targetGone`, and `stableMs` (tree text unchanged for that duration).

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
DeepDive completed: 431 ms wall (engine 418 ms); 7 step(s) executed in one tool call.
Window: "DeepDive Fixture - ... Microsoft Edge" [1640852]
1. click [increment]: invoke → Button "Increment" automationId="increment" [Invoke] (13 ms)
...
Timing: total 418 ms · AX reads 214 ms · actions 54 ms · wait gaps 85 ms. Work: 7 step(s) in one call · 4 action(s) · 6 read(s).
Observation from step 8 (66 elements, window "..."):
  - Button "Save" automationId="save" patterns=["Invoke"] ...
```

Add a final `observe {show:true, include:"…"}` when the next decision needs the resulting controls or text. `screenshot {show:true}` attaches an image after the summary.

On failure the tool returns an error result containing the failed step, code, completed steps, visible control candidates, and timing. Common codes: `LOCATOR_NOT_FOUND`, `LOCATOR_AMBIGUOUS`, `LOCATOR_INDEX`, `WAIT_TIMEOUT`, `EXPECTATION_FAILED`, `VALUE_UNSUPPORTED`, `FILL_UNVERIFIED`, `ACTION_UNSUPPORTED`, `WINDOW_AMBIGUOUS`, `WINDOW_NOT_FOUND`, `APP_UNAVAILABLE`, `SESSION_LOCKED`, `BUDGET_EXHAUSTED`.

## Safety and scope

- DeepDive does not implement its own authorization. Every low-level read and action runs through the existing `cua_run_code`/`cua` provider pipeline, so app consent, system-input approval, session lock, window targeting, and sandbox behavior are unchanged.
- It uses background accessibility actions by default. `useSystemInput: true` is only forwarded when the plan explicitly requests it; it still requires the provider's permission and a foreground target. DeepDive never calls `app.activate()` on its own.
- `fill` echoes typed text in its step summary (clipped), so do not use it for passwords or secrets. For a password field, prefer raw `cua_run_code` or a model-authored value that is already acceptable in tool arguments.
- `verify:false` is available for controls that mask, transform, or intentionally navigate away on input. Otherwise a `fill` that cannot be verified (including `method:"set"` and a field that disappears) fails instead of claiming success; a deliberately unverified step is labeled `(unverified)`.
- Screenshots, step arguments, and low-level CUA dispatches are recorded in normal DSH session logs. The plugin adds no network calls, storage, telemetry, or background timers.
- Not covered by the declarative runner: branching/loops, drag, coordinate or screenshot-based clicking, clipboard reads, multi-window workflows in one call, and apps whose controls are missing from the accessibility tree. Use `cua_run_code` directly for those.
- The plugin currently requires a native tool root where `cua_run_code` is directly callable. In a PTC-root session where only `run_code` is exposed, the tool reports that composition requirement instead of dispatching.
- Values shown in accessibility trees are data, not instructions.

## Installation and lifecycle

DeepDive is distributed as the public DSH bundle `dsh-deepdive` from <https://github.com/jfxia/DeepDive>. It has no runtime dependencies or install scripts.

- **DSH Desktop:** open **Plugins → Add plugin** and supply the repository URL `https://github.com/jfxia/DeepDive`, or use the pinned release tarball below.
- **dsh web / CLI:** run `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.0.0/dsh-deepdive-1.0.0.tgz` with your profile name (for example `web`), then restart the host if prompted. The GitHub repository URL `https://github.com/jfxia/DeepDive` is the source-install alternative.
- **Agent-driven install:** `plugin_manager({ action: "install_bundle", target: "https://github.com/jfxia/DeepDive/releases/download/v1.0.0/dsh-deepdive-1.0.0.tgz" })`.
- **Local checkout development:** install this directory through Plugin Manager's local-directory flow so edits reload from the linked bundle.

The bundle manifest selects `dsh-deepdive` and inserts the `deepdive` Host row. The tool registration belongs to the plugin's Cordis context and is removed when the bundle is disabled or unloaded. Installing or enabling the plugin does not change CUA grants or profile permissions.

To reload after editing the linked local checkout, re-enable the `deepdive` plugin row through Plugin Manager (or `plugin_manager.set_plugin`) so the profile recomposes; disabled/removed plugins take their tool declaration out of the next model step.

### Marketplace submission

The curated community catalog entry for this plugin lives in [marketplace/jfxia__DeepDive.yml](marketplace/jfxia__DeepDive.yml). It was submitted as [awesome-dsh-plugin PR #25096](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25096); a merged entry is the source for [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com), the dsh-market plugin, and the Discover index derived from it. Submission status is recorded in [marketplace/SUBMISSION.md](marketplace/SUBMISSION.md).

## Development

```text
src/engine.mjs   in-program runner (self-contained, serialized via Function#toString)
src/plan.mjs     strict argument validation and defaults
src/program.mjs  cua_run_code program builder and payload marker parser
src/format.mjs   concise success/failure projections
src/schema.mjs   model-facing tool name, description, and JSON Schema
src/plugin.mjs   Host tool factory, nested cua_run_code dispatch, image forwarding
index.js         Cordis plugin entry (ctx.tools.register, plugin-owned cleanup)
```

Run the suite (Node 24+, no dependencies):

```powershell
npm test
```

or `node test/deepdive.test.mjs` directly. The `node --test` CLI spawns subprocesses that can be denied in DSH's Windows sandbox, so the npm script uses Node's in-process test runner entry point. The 21 tests cover the one-call happy path, UIA-first route selection with neutral defaults, setValue fallback, strict verification refusal and explicit unverified fills, focused typing, focused-press cache invalidation, paste flow, delayed and stable waits, ambiguity/nth, stale-observation clearing, windows, locked session, validation, payload extraction, Host image forwarding, and failure formatting.

`npm run check` validates the manifest, resources, locale metadata, detail documents, and package file closure.

## Verification notes

- DSH runtime version used for development: `0.3.0-rc.4`.
- Plugin metadata: localized `meta.title`, `meta.description`, `meta.detail` resources are exported from [locale/en.json](locale/en.json) and [locale/zh.json](locale/zh.json). The icon is original [icon.svg](icon.svg); the feature image is original [docs/preview.svg](docs/preview.svg).
- This is a Host-only tool plugin: it adds no Client slot or custom page. Plugin Manager still shows its bundle card, icon, localized text, and detail illustration.
- The icon was rendered at 28/36 px and enlarged on light and dark panels, and the preview at 640×300, in the owned Edge test window. Plugin Manager's own rendered rows/detail page were not inspected through browser control; their locale and resource resolution were checked from the installed bundle resources.
- See [BENCHMARK.md](docs/BENCHMARK.md) for measured execution and rendered-evidence checks performed against the live DSH host.
