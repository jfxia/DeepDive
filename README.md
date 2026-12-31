<p align="center">
  <img src="assets/market-icon.png" alt="DeepDive logo" width="128">
</p>

<h1 align="center">DeepDive</h1>

<p align="center">English | <a href="README.zh.md">简体中文</a></p>

**One tool call. A whole desktop workflow.**

DeepDive is a DeepSeek Harness plugin for desktop automation. It lets an agent inspect an application window, find controls, click or type, wait for the UI to react, check the result, and return evidence inside one tool call — instead of sending the conversation back to the model after every click.

It adds two tools:

- **`deepdive_run`** executes a sequence of steps you already know.
- **`deepdive_pilot`** pursues a goal when the path is uncertain, within explicit step, time, and model-call budgets.

> Requires DSH `^0.4.0-rc.1`, an enabled Computer Use provider, and a session whose tool root exposes `cua_run_code` directly.

## Design goals

- **One outer call, not one call per click.** Click, fill, wait, and verify steps stay in one workflow. The outer model sends one request and gets one compact result; predictable runs need no model turn between steps.
- **Use the UI's own controls first.** Prefer UI Automation over pointer and keyboard input. Use OCR only when a click target is missing from the accessibility tree.
- **Stay bounded and understandable.** Every workflow has deadlines and budgets. A failure identifies the step, the action, and what was already completed. Uncertain input is never replayed automatically.
- **Return evidence, not just "done".** Results include the step ledger, timings, final observation or screenshot, and enough failure context to decide the next move.

## What it can do

| Task | What DeepDive does |
|---|---|
| Fill and submit a form | Click controls, set or type text, verify the values, save, and read back the result |
| Navigate an application | Use buttons, menus, dialogs, tabs, and keyboard shortcuts |
| Wait for the UI to settle | Poll for text or controls, confirm a state, or wait until the tree stops changing |
| Work across windows or apps | Pin multiple named windows and switch between them step by step |
| Click text that accessibility misses | On Windows, fall back to OCR and click the matching text |
| Solve an unclear path | Give `deepdive_pilot` a goal and strict limits; it observes, decides, acts, and repeats |

`deepdive_run` supports eight operations: `observe`, `click`, `fill`, `press`, `wait`, `expect`, `scroll`, and `screenshot`. `deepdive_pilot` uses the same operations.

## Install

- **DSH plugin marketplace:** open the plugin marketplace, search for **DeepDive**, and install it directly.
- **DSH Desktop:** open **Plugins → Add plugin**, then use `https://github.com/jfxia/DeepDive`.
- **CLI:** run `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive`.
- **Tarball:** download [the latest release](https://github.com/jfxia/DeepDive/releases) and add it through the same UI or CLI.

There are no runtime dependencies or install scripts. Installing the plugin does not change CUA grants or profile permissions.

## Use it

After installation, ask for a desktop task in plain language. There is no separate page or button to open: the agent chooses DeepDive and writes the call.

Examples:

- "In the open invoice form, fill the customer name and amount, save it, and read back the confirmation."
- "Increment both fixture windows once, then tell me their final counts."
- "Open this folder in Photoshop, run the prepared edit, and report which files failed."

Use `deepdive_run` when the steps are known. Use `deepdive_pilot` when the goal is clear but the path is not; give it a `goal`, `app`, and limits such as `maxSteps`, `maxModelCalls`, and `timeoutMs`.

A declarative call looks like this:

```json
{
  "description": "Increment and save the form",
  "app": "MSEdge",
  "window": "DeepDive Fixture",
  "steps": [
    { "op": "click", "target": { "role": "Button", "name": "Increment" } },
    { "op": "fill", "target": { "role": "Edit", "name": "Name" }, "text": "Ada Lovelace" },
    { "op": "click", "target": { "role": "Button", "name": "Save" } },
    { "op": "expect", "until": { "regex": "Saved Ada Lovelace" } }
  ]
}
```

The agent normally writes this call from the request. For argument details, see the [technical reference](docs/REFERENCE.md).

## What you get

Each call returns a compact report:

- A completion line with wall time, engine time, and step count.
- The steps that ran, including what was clicked or typed and how long each took.
- Optional final text or a screenshot as evidence.
- On failure: the failed step, error code, completed steps, nearby controls, and timing. DeepDive does not silently retry uncertain actions.

In the local fixture benchmark, a seven-step form workflow runs in one call in about 3.4 seconds of tool execution. The larger saving is that the model does not need a separate turn for every click. See [BENCHMARK.md](docs/BENCHMARK.md) for the numbers and their limits.

## In practice

DeepDive was the desktop entry point for a 100-image Photoshop watermark cleanup. It launched Photoshop, handled exposed controls, and watched the batch; a few steps used raw `cua_run_code` because Photoshop exposes almost no control tree. The pixels were edited by Photoshop's Content-Aware Fill, not simulated mouse strokes. Read the [case study](docs/CASE_STUDY.md) or use the [packaged skill](examples/deepdive-photoshop-image-edit/SKILL.md).

## Safety

- DeepDive relies on the existing CUA consent, system-input approval, session lock, and sandbox. It does not add its own permissions.
- Do not use `fill` for passwords or secrets: input can appear in step summaries and session logs.
- `deepdive_pilot` sends the window observation and recent pilot history to the configured DSH model route.
- Timed-out or uncertain actions are reported, not automatically retried. Read the [full safety and scope notes](docs/REFERENCE.md) in the technical reference.

## Learn more

- [Technical reference](docs/REFERENCE.md) — tool arguments, step semantics, timeouts, OCR, error codes, development, and verification.
- [Benchmark and live verification](docs/BENCHMARK.md)
- [Photoshop case study](docs/CASE_STUDY.md)
- [Release notes](https://github.com/jfxia/DeepDive/releases)
- [Marketplace submission history](marketplace/SUBMISSION.md)
- [简体中文](README.zh.md)

DeepDive is [MIT licensed](LICENSE). DSH runtime tested: `0.4.0-rc.1`.
