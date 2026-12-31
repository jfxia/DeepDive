# DeepDive 1.2.2

Runtime reliability patch for stalled native calls, pilot loops, and Windows OCR cleanup. It keeps the DSH `0.4.0-rc.1` compatibility and tool argument schemas of 1.2.1.

## What's fixed in 1.2.2

- **Bounded native calls:** accessibility reads, screenshots, app/window selection, and input actions have per-kind timeouts that are always capped by the remaining workflow budget. Read-only timeouts report `NATIVE_TIMEOUT`; a timed-out `getApp` selection or mutating action reports `ACTION_OUTCOME_UNKNOWN` because it may still complete. Failed actions are never replayed automatically.
- **Host-visible progress:** step and native-call heartbeats travel over the per-call loopback bridge with only step, operation/name, window target, native-call kind, mutation state, and timing metadata. Outer failures include the last heartbeat so a stalled stage is identifiable.
- **Hard cancellation:** the Host safety guard stops waiting even if a nested dispatcher ignores cancellation, and a cancellation queued before dispatch prevents the nested tool from starting. Deadlines are layered with return grace between the workflow, nested `cua_run_code`, and Host guard.
- **Pilot reliability:** capabilities, app, and pinned window handles are reused across rounds while each round still reads a fresh accessibility tree. Model calls now enforce an 8 s first-output and 30 s total limit, share the remaining decision budget across retries, and do not start after cancellation. `post` requests honor the remaining pilot budget, and the result metadata reports executed steps separately from requested steps.
- **OCR and bridge cleanup:** each WinRT wait is limited to 8 s, the Host OCR helper to 10 s, and the engine request to at most 11 s plus the remaining workflow budget. Closing the bridge or losing the client cancels the OCR child process, and in-flight bridge handlers are tracked and aborted on close.
- **Cheaper repeated reads:** an unchanged accessibility tree skips reparsing while remaining under the same deadline.

## Install

- DSH Desktop: **Plugins → Add plugin** with `https://github.com/jfxia/DeepDive` or this release's `dsh-deepdive-1.2.2.tgz` asset.
- CLI: `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive/releases/download/v1.2.2/dsh-deepdive-1.2.2.tgz`.

Requires DSH `^0.4.0-rc.1`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Verification

- **47 automated tests pass** (Node 24, no dependencies), including injected hangs for accessibility reads, app selection, mutating calls, `showDiff` probes, model streams, OCR budget exhaustion, ignored cancellation, and queued cancellation.
- `npm run check` validates the manifest, resources, locale metadata, package closure, and the marketplace release references.
- The Windows OCR PowerShell helper passes a PowerShell parser check.
- No new live desktop timing benchmark was recorded for this patch. The previous live Windows DSH measurements and their limits remain in `docs/BENCHMARK.md`.

## Notes and safety

Do not use `fill` for passwords or secrets: supplied text is echoed in step summaries and remains in session logs. Pilot sends the accessibility observation and recent pilot history to the configured DSH model route; internal calls consume tokens or credits and are usage-counted. The per-call pilot/OCR bridge binds only to `127.0.0.1` with a random token and closes when the call ends; no external network calls or telemetry are added.

If a nested `cua_run_code` dispatcher ignores cancellation, DeepDive stops waiting and closes the bridge, but cannot forcibly terminate that dispatcher. This residual limitation is documented in the README.
