# DeepDive benchmark and verification

Measured on 2026-12-21 in the running DSH Desktop profile (`0.3.0-rc.4`, Windows) against the self-contained Chromium fixture in [test/fixtures/fixture.html](../test/fixtures/fixture.html), opened in a new Edge window created for this test. All timings are wall-clock milliseconds from the live DSH process. No model latency is included in the timings below; the point of the baseline is to isolate tool execution.

The first table is the v1.0.0 baseline. The v1.1.0 P0 additions were measured later in a different desktop state and are reported separately; the two data sets are not pooled.

## Workflow

Each sample runs the same task and checks every state transition:

1. Reset the fixture.
2. Activate **Increment** and confirm `Count: 1`.
3. Replace **Name** with `Ada Lovelace`.
4. Replace **Notes** with `Hello DeepDive`.
5. Activate **Save** and confirm `Status: Saved Ada Lovelace (14 note chars)`.

Three executions were compared:

| Runner | What it does | Shape |
|---|---|---|
| **DeepDive, no final observe** | Declarative plan; `click` uses UIA Invoke, `fill` uses setValue with verification, `expect` uses the cached snapshot or a fresh read | 7 steps in 1 tool call; 5 actions, 6 accessibility reads |
| **DeepDive + final observe** | Same plan plus `observe {show:true, include:"Text .*Count:\|Text .*Status:"}` to return explicit evidence | 8 steps in 1 tool call; 5 actions, 7 reads |
| **Raw, efficient** | Hand-written, already-batched `cua_run_code` program using the same UIA Invoke + setValue routes and a read after every action | one raw program; 5 actions, 6 reads |
| **Raw, click + type** | Hand-written, already-batched `cua_run_code` program using pointer focus + Ctrl+A + typeText for the two text fields | one raw program; 9 actions, 6 reads |

The raw baselines are already optimized in the sense that matters most here: they put the entire workflow into one `cua_run_code` program. They show that DeepDive's declarative runner stayed within 1.6% of a bespoke UIA-first program on this fixture, not that it beats every hand-written program. They are not a simulation of a per-click model loop.

## Samples

Raw samples were collected in `cua_run_code` with `performance.now()` inside the program. DeepDive samples are the host wall time reported in its result (`wall`, with the in-program `engine` time in parentheses).

| Sample | DeepDive (no observe) | Raw efficient | Raw click + type |
|---:|---:|---:|---:|
| 1 | 3429 ms (3415) | 3392 ms | 4113 ms |
| 2 | 3433 ms (3418) | 3360 ms | 4084 ms |
| 3 | 3398 ms (3382) | 3370 ms | 4098 ms |
| 4 | — | 3382 ms | — |
| **Median** | **3429 ms** | **3376 ms** | **4098 ms** |

Additional single sample with final evidence: DeepDive **3619 ms wall** (3602 engine), 8 steps, 5 actions, 7 reads.

### Reading the result

- DeepDive without an extra evidence read finished within **53 ms (1.6%) of the hand-written UIA-first program** at the median. The per-action native latency dominates this fixture: raw Invoke and setValue calls each took about 430–480 ms and each fresh accessibility read about 120 ms in this window.
- Adding the final `observe {show:true}` costs one extra read (about 120 ms) and returns only the matched evidence lines instead of the full tree. That sample was 3619 ms, still 479 ms (11.7%) faster than the already-batched click+type baseline.
- Against conventional click + Ctrl+A + typeText filling, DeepDive without observe saved **669 ms (16.3%)** at the median, because two setValue calls replaced two click/select/type sequences (each about 0.65–0.80 s on this window). This is a real native-input saving, not an artifact of skipping verification: DeepDive verifies each setValue result.
- **The larger, structural reduction is model turns.** The seven-step workflow is one `deepdive_run` call instead of one model response per click, field, and check. An unpipelined interaction would need at least seven tool calls/model turns for these steps; the raw baseline would need the model to author and debug a program. DeepDive replaces that with one declarative call. Exact end-to-end savings depend on model latency and were not measured here.

## DeepDive 1.1.0 P0 measurements

These live samples were taken with the P0 build while the user's other Edge window was visible and active, so absolute times are higher and noisier than the quiet v1.0.0 table above. They are useful for phase attribution and relative sanity checks, not as a replacement for repeated quiet-host measurements.

### Keyboard macros, event wait, and fine-grained timing

A 9-step plan exercised the new paths: reset, focus Name, fill Name with `advance:"tab"`, fill Notes, `press.keys:[Tab, Enter]`, expect Save, click Delayed status, wait for the delayed status in `waitMode:"events"`, and observe final evidence.

- Wall time **6429 ms**, engine **6402 ms**.
- Fine-grained attribution: app select **713 ms**; full accessibility **2814 ms (11 reads)**; diff probes **195 ms (1 probe)**; native actions **2614 ms**; wait gaps **4 ms**.
- Native action breakdown reported by the result: `invoke 2×/909ms`, `pressKey 4×/714ms`, `click 1×/488ms`, `setValue 1×/461ms`, `typeText 1×/42ms`.
- The `fill [name + advance]` step took 1036 ms including its verification read, focused typing, and Tab advance. The `keyboard macro [Tab, Enter]` step took **296 ms** for two native key presses and was returned as one step with per-kind timing.
- The event-driven wait took **819 ms**: three full reads (621 ms), one diff probe (195 ms), and 3 ms idle gap. It observed the fixture's 450 ms delay transition and the following `expect` confirmed the saved state.
- This run shows why the P0 timing breakdown matters: on this busier desktop, full accessibility reads and native actions each took about two-fifths of engine time, while plugin orchestration was a small remainder.

### Event-driven wait versus full polling

The same delayed-status control sets `Status: Working` immediately and `Status: Ready after delay` after the fixture's 450 ms timer. Engine-level samples on this host:

| Wait step | Sample durations | Reads / probes |
|---|---:|---|
| Full polling | 716 ms, 641 ms | 3 full reads each; 649 ms / 581 ms reading; 67 ms / 60 ms idle gaps |
| Event mode (`showDiff`) | 819 ms, 783 ms, 848 ms across engine iterations | Final optimized sample: 2 full reads (370 ms) + 3 diff probes (474 ms) + 3 ms idle gap |

In a separate raw-`cua` pair, tight full polling took 988 ms and event watching took 922 ms (about 7% faster in that pair). Diff responses were 30–317 bytes versus roughly 9.4 KB for a full tree, so event mode clearly reduces transferred/parsed bytes when notifications stay small. But the native `showDiff` probe itself took about 158 ms in the engine samples, close to a full read, and a detected change needs a confirming full snapshot. Event mode was therefore **not consistently faster** in end-to-end wait latency. `auto` stays on the measured-fast full-poll path; `waitMode:"events"` is an explicit opt-in, and providers that ignore or truncate notifications fall back to bounded polling automatically.

These samples are too few and too load-dependent to claim a general speedup for event mode. They do establish the correctness of notification watching, the full-snapshot confirmation, fallback behavior, and the new per-phase accounting.

## DeepDive 1.2.0 P1 measurements

These are single live samples from the linked P1 build on the same Windows DSH 0.3.0-rc.4 profile, with two Edge fixture windows owned by the test and the user's other Edge window still open. They validate behavior and expose cost; they are not a controlled benchmark. The P0 results above remain historical measurements of that build.

### Named multi-window switching

Two independent copies of the fixture were opened in Edge window IDs `1116908` (primary) and `21170996` (named target `second`). A 7-step plan invoked Increment once in the primary, twice in `second`, confirmed `Count: 1` in the primary and `Count: 2` in `second`, and observed both windows.

- Wall **4810 ms**, engine **4742 ms**; 7 steps, 3 Invoke actions, 7 full accessibility reads.
- `payload.windows` listed `main` and `second`; every non-primary step was labeled `[window:second]`; counts stayed independent (primary = 1, second = 2) and `stats.windowsUsed = 2`.
- Phase totals: app select **2302 ms** (including lazy selection of the second window), full AX **1614 ms (7×)**, actions **779 ms** (`invoke 3×/779ms`), wait gaps 1 ms.

This confirms implicit switching and independent per-target cache/diff state. App selection cost for a second window was substantial in this sample; a plan should not open extra targets it does not use.

### Windows OCR click fallback

The `vision-fixture.html` page contains a `Vision Target` control marked `aria-hidden="true"`; a live CUA tree check confirmed that text was absent while the accessible `Visual clicks: 0` status was present. A plan with `vision:"auto"`, `locateTimeoutMs:400` clicked target `"Vision Target"`, expected `Visual clicks: 1`, and observed the status.

- Result: **6023 ms wall**, **5929 ms engine**, 3 steps.
- Step 1 reported `vision-click → OCR "Vision Target" @ (201,355)` in **4145 ms**; its breakdown was `read 473ms/3 · act 470ms · vision 3089ms`. The click changed the page to `Visual clicks: 1` and the following expect/observe confirmed it.
- Aggregate: app select **1138 ms**, full AX **1084 ms (5×)**, actions **470 ms** (`click 1×/470ms`), **OCR 3089 ms**, 1 OCR fallback.

The OCR phase includes screenshot capture and a fresh local PowerShell + Windows.Media.Ocr process; it was much slower than an accessible hit. OCR recognized the large English fixture label exactly, but the helper also handled a fuzzy typo in unit tests. This path is useful when the accessibility tree is genuinely incomplete, not as a speed optimization or a substitute for `fill` verification.

### Bounded `deepdive_pilot`

Goal: increment the primary fixture counter from 0 to 2 and report the visible count, changing nothing else (budgets: `maxSteps:6`, `maxModelCalls:4`, `observeLimit:60`, `locateTimeoutMs:400`).

- Result: **5693 ms wall**, **5658 ms pilot engine**, **3 executed steps**, **2 internal model calls**.
- The executed actions were two UIA Invokes and an `expect`; step timings were 465 ms, 314 ms, and 168 ms. The remaining engine time went to pilot observations and the two internal model calls.
- Model usage reported by the configured route: input **2806**, cache read **512**, output **342**, total **3660** tokens across the two calls.
- Final evidence: `Count: 2` and `Status: Incremented to 2`; the policy's first decision emitted `[click, click, expect]`, and its second returned done with the visible count.

This live run confirms the Host-to-program loopback decision bridge, internal `ctx.llm.stream()` calls, shared step validation, budget accounting, and result formatting. Cost is real: every pilot decision uses the configured model route and consumes tokens. No model latency is isolated in this single total; the deterministic policy/engine loop is covered separately by the 47 tests.

## DeepDive 1.2.1 compatibility verification (DSH 0.4.0-rc.1)

The 1.2.0 bundle was refused by DSH 0.4.0-rc.1 with `incompatible-version` because its manifest still required `engines.dsh: ^0.3.0-rc.4`. The 1.2.1 manifest now declares `^0.4.0-rc.1`. The 0.3.0-rc.4 → 0.4.0-rc.1 upgrade guides were checked for the surfaces this plugin uses; the applicable code change was the Computer Use coordinate rename from `relative: true` to `normalized: true`, applied to the runner's window-center scroll call.

- `npm test`: **47 tests pass** (including the updated scroll-call expectation: `{x:500,y:500,normalized:true,...}`); `npm run check`: package OK at `dsh-deepdive@1.2.1`.
- The linked bundle reloaded as `dsh-deepdive 1.2.1` on DSH Desktop **0.4.0-rc.1** (no `incompatible-version` refusal), and both registered tools were callable.
- Live `deepdive_run` smoke on the Edge fixture: **2691 ms wall / 2655 ms engine**, 4 steps. It invoked Increment (`Count: 1`), confirmed the text, executed the migrated scroll (`scroll down 3 line(s) at window center`, 1595 ms native action time in this busy-desktop sample), and returned a final observation. No `RELATIVE_REPLACEMENT` invalid-option error occurred.
- Live `deepdive_pilot` smoke under 0.4.0-rc.1: **7795 ms wall / 7758 ms engine**, 2 executed steps and 2 internal model calls; it clicked Increment and reported `Count: 2` with usage `input 2807 · cache read 512 · output 809 · total 4128`.
- Live OCR fallback under 0.4.0-rc.1: the `Vision Target` control absent from the accessibility tree was clicked at `(198,354)` via Windows OCR and the page reached `Visual clicks: 1`; **2988 ms wall / 2959 ms engine**, OCR phase 1276 ms. The 0.4 screenshot path and per-call OCR bridge remain compatible.

This compatibility pass re-exercised the bundle loader, both tools, the changed scroll path, pilot model calls, and OCR fallback. Named multi-window switching and the full historical timing baseline were not re-run on 0.4; they remain covered by the unchanged unit tests and the 0.3.0-rc.4 measurements above.

## DeepDive 1.2.2 runtime hardening verification

The runtime reliability pass keeps the public step and pilot argument schemas unchanged. Verification used the deterministic suite rather than a new live timing run:

- `npm test`: **47 tests pass** (Node 24, no dependencies).
- `npm run check`: package OK at `dsh-deepdive@1.2.2`.
- The Windows OCR PowerShell helper passes a PowerShell parser check.
- Regression tests inject hung native reads, app selection, mutating actions, `showDiff` probes, model streams, ignored cancellation, queued cancellation, and OCR budget exhaustion. They assert bounded return, `NATIVE_TIMEOUT` versus `ACTION_OUTCOME_UNKNOWN` semantics, fresh-tree reuse boundaries, heartbeat diagnostics, and bridge/OCR cleanup.
- No real CUA provider hang was reproduced in a live desktop run, and no new latency benchmark was recorded for this patch. The live measurements above remain the reference for baseline timing and live DSH compatibility.

## Additional live checks

A second 16-step workflow exercised the focused-input fast path, Tab/Enter navigation, a delayed UI transition, screenshot forwarding, and filtered evidence:

- `fill` on an already focused field skipped both `setValue` and a pointer click and used Ctrl+A + typeText (`focused+typeText`). Each focused fill took about 490–500 ms including verification; a separate click had taken 479 ms by itself in the raw measurements.
- `press` against an already focused target skipped its focus click; Tab and Enter keystrokes took 125–145 ms each, versus 468–651 ms for Invoke/setValue calls.
- `wait` observed `Status: Ready after delay` 467 ms after activating the delayed button, including the fixture's 450 ms timer and polling.
- `screenshot` copied a 1358×1213 window image into the tool result (520 ms). Only explicit screenshot steps add this cost; the measured workflow above took none.
- The live tool result showed the final state, the attached image, and no orphaned nested PTC dispatches.
- A deliberately failing plan (increment, then target the absent `automationId="definitely-not-present"`) returned an error result naming step 2, code `LOCATOR_NOT_FOUND`, the one completed step, visible control candidates, timing, and a no-automatic-replay notice. No failed action was dispatched.
- After the UX review fixes were reloaded, an 8-step live regression run again used UIA Invoke even with explicit neutral defaults (`button:"left"`, `count:1`, `holdMs:0`, `useSystemInput:false`), verified both `setValue` fills, and labeled the final evidence `Observation from step 8`. That run took 5663 ms wall in a different desktop state (the user's original Edge window was visible alongside the test window), so it is excluded from the timing table above.

The full test suite contains 47 mock-based tests, all passing, covering the happy path, setValue fallback, strict verification failures and explicit unverified fills, focused typing, focused-press cache invalidation, neutral-default Invoke selection, `fill.advance`, `press.keys` macros, polling/event/auto wait selection, event-wait timeout and provider fallback, per-step timing attribution, named multi-window switching and validation, OCR click-coordinate fallback against a local bridge, pilot argument/decision validation, pilot policy retries/final-call refusal/usage accounting, the in-program pilot observe-decide-act loop and blocked-result path, hung native reads, app selection, actions and `showDiff` probes, Host-visible progress heartbeats, hard Host safety cancellation and pre-dispatch cancellation, pilot model-call and `post` budgets, app/window handle reuse, bridge and OCR cancellation, paste, delayed/stable waits, ambiguity and `nth`, window selection, locked-session refusal, strict input validation, stale-observation clearing, engine serialization, nested call identity, image forwarding, formatting, and failure diagnostics.

## Session-log integrity

The compressed session log was checked after the live runs with [scripts/inspect-session-log.mjs](../scripts/inspect-session-log.mjs). The check mirrors the Session relation rule for `tool/ptc-dispatch*`: a dispatch's `parentCallId` must be its `rootCallId` or another PTC dispatch under that root.

At the P1 integrity checkpoint, following 17 DeepDive root calls (15 `deepdive_run`, including the deliberate failure and the P0/P1 live runs, plus 2 `deepdive_pilot`, one of which failed before dispatch), the log contained 4,738 events, 478 DeepDive-owned PTC dispatch records, and **0 orphaned dispatches**. DeepDive reuses the outer call id for its nested `cua_run_code` call so its grandchildren attach directly to the logged root call. This is why the nested PTC records project as children of the DeepDive card rather than as unrelated calls, including the pilot's internal actions within its single outer call.

## Limits of these measurements

- One Windows host, one Chromium fixture, one DSH build, small sample counts. Absolute native latency varies by application, UI framework, window size, and load; run your own task to compare.
- Only one `deepdive_run` call's internal execution and host wall time were measured. LLM request time, token counts, and context savings from fewer turns were not measured here.
- The raw baselines are hand-written programs already inside one tool call. They are a conservative lower bound for execution overhead, not a simulation of a typical agent using one model turn per click.
- Rendered Plugin Manager rows, icon legibility, and detail pages could not be visually inspected through a browser-control tool from this session; packaged locale metadata, SVG resources, installation results, and the live tool schema/result were checked directly.
