# DeepDive benchmark and verification

Measured on 2026-12-21 in the running DSH Desktop profile (`0.3.0-rc.4`, Windows) against the self-contained Chromium fixture in [test/fixtures/fixture.html](../test/fixtures/fixture.html), opened in a new Edge window created for this test. All timings are wall-clock milliseconds from the live DSH process. No model latency is included in the timings below; the point of the baseline is to isolate tool execution.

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

## Additional live checks

A second 16-step workflow exercised the focused-input fast path, Tab/Enter navigation, a delayed UI transition, screenshot forwarding, and filtered evidence:

- `fill` on an already focused field skipped both `setValue` and a pointer click and used Ctrl+A + typeText (`focused+typeText`). Each focused fill took about 490–500 ms including verification; a separate click had taken 479 ms by itself in the raw measurements.
- `press` against an already focused target skipped its focus click; Tab and Enter keystrokes took 125–145 ms each, versus 468–651 ms for Invoke/setValue calls.
- `wait` observed `Status: Ready after delay` 467 ms after activating the delayed button, including the fixture's 450 ms timer and polling.
- `screenshot` copied a 1358×1213 window image into the tool result (520 ms). Only explicit screenshot steps add this cost; the measured workflow above took none.
- The live tool result showed the final state, the attached image, and no orphaned nested PTC dispatches.
- A deliberately failing plan (increment, then target the absent `automationId="definitely-not-present"`) returned an error result naming step 2, code `LOCATOR_NOT_FOUND`, the one completed step, visible control candidates, timing, and a no-automatic-replay notice. No failed action was dispatched.
- After the UX review fixes were reloaded, an 8-step live regression run again used UIA Invoke even with explicit neutral defaults (`button:"left"`, `count:1`, `holdMs:0`, `useSystemInput:false`), verified both `setValue` fills, and labeled the final evidence `Observation from step 8`. That run took 5663 ms wall in a different desktop state (the user's original Edge window was visible alongside the test window), so it is excluded from the timing table above.

The full test suite contains 21 mock-based tests, all passing, covering the happy path, setValue fallback, strict verification failures and explicit unverified fills, focused typing, focused-press cache invalidation, neutral-default Invoke selection, paste, delayed/stable waits, ambiguity and `nth`, window selection, locked-session refusal, strict input validation, stale-observation clearing, engine serialization, nested call identity, image forwarding, formatting, and failure diagnostics.

## Session-log integrity

The compressed session log was checked after the live runs with [scripts/inspect-session-log.mjs](../scripts/inspect-session-log.mjs). The check mirrors the Session relation rule for `tool/ptc-dispatch*`: a dispatch's `parentCallId` must be its `rootCallId` or another PTC dispatch under that root.

At the integrity checkpoint taken immediately after the last live run, following seven successful and one deliberately failing `deepdive_run` call, the log contained 1,903 events, 8 DeepDive root calls, 260 DeepDive-owned PTC dispatch records, and **0 orphaned dispatches**. DeepDive reuses the outer call id for its nested `cua_run_code` call so its grandchildren attach directly to the logged root call. This is why the nested PTC records project as children of the DeepDive card rather than as unrelated calls.

## Limits of these measurements

- One Windows host, one Chromium fixture, one DSH build, small sample counts. Absolute native latency varies by application, UI framework, window size, and load; run your own task to compare.
- Only one `deepdive_run` call's internal execution and host wall time were measured. LLM request time, token counts, and context savings from fewer turns were not measured here.
- The raw baselines are hand-written programs already inside one tool call. They are a conservative lower bound for execution overhead, not a simulation of a typical agent using one model turn per click.
- Rendered Plugin Manager rows, icon legibility, and detail pages could not be visually inspected through a browser-control tool from this session; packaged locale metadata, SVG resources, installation results, and the live tool schema/result were checked directly.
