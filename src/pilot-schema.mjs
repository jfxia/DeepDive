/** Model-facing name, description, and JSON Schema for deepdive_pilot. */
export const pilotToolName = 'deepdive_pilot';

export const pilotDescription = [
  'Run a bounded closed-loop computer-use pilot inside ONE Host tool call. ',
  'Use it when the goal is clear but the exact UI path is uncertain: DeepDive observes the window, asks the configured DSH model for the next 1–6 steps via an internal model call, executes them with the same accessibility-first runner as deepdive_run, and repeats until done, blocked, or budgets run out. ',
  'The outer conversation still sees one tool call and one compact result with summary, evidence, executed steps, decisions, model usage, and timing. ',
  'Set maxSteps (total declarative steps, default 16, max 40), maxModelCalls (internal model calls, default 8, max 20), and timeoutMs (default 120000). ',
  'Each internal model call is limited to 30 s total and 8 s to first output, capped by the remaining pilot budget; timed-out native reads report NATIVE_TIMEOUT and a timed-out getApp selection or mutating action reports ACTION_OUTCOME_UNKNOWN, which must not be retried blindly. ',
  'Pilot uses the same bounded step vocabulary as deepdive_run: click, fill, press, wait, expect, observe, scroll, screenshot. Fill is not for passwords or secrets. ',
  'It guides the primary app/window and can execute model-selected steps on named windows from windows; observations show the primary window. ',
  'A click locator missing from the accessibility tree can fall back to Windows OCR (vision default auto). ',
  'Requires an enabled Computer Use provider exposing cua_run_code directly and a selected DSH model. Costs one internal model call per pilot decision and may run several such calls within this single tool call. ',
  'Prefer deepdive_run when the exact steps are already known: it is cheaper, deterministic, and faster. Prefer raw cua_run_code for arbitrary code, loops, drag, coordinate work, or unsupported actions.',
].join('');

const windowSelectorSchema = {
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 300 },
    {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string', minLength: 1, maxLength: 300 }, title: { type: 'string', minLength: 1, maxLength: 300 } },
    },
  ],
};

export const pilotParameters = {
  type: 'object',
  additionalProperties: false,
  properties: {
    description: { type: 'string', minLength: 1, maxLength: 240, description: 'Short active-voice summary for the tool row.' },
    goal: { type: 'string', minLength: 1, maxLength: 2000, description: 'Concrete, verifiable outcome for the pilot to achieve on the computer.' },
    app: { type: 'string', minLength: 1, maxLength: 1024, description: 'Primary application selector exactly as returned by cua.findApps/listApps, or an absolute .exe path.' },
    window: { description: 'Primary window selector: exact windowId or literal title substring when the app has several windows.', ...windowSelectorSchema },
    windows: {
      type: 'object', maxProperties: 8,
      description: 'Additional named window targets: {name: {app?, window?}}. The model may set window:"<name>" on a step; observation is of the primary window.',
      additionalProperties: {
        type: 'object', additionalProperties: false,
        properties: {
          app: { type: 'string', minLength: 1, maxLength: 1024 },
          window: windowSelectorSchema,
        },
      },
    },
    maxSteps: { type: 'integer', minimum: 1, maximum: 40, description: 'Total declarative action steps reserved across all pilot decisions; default 16.' },
    maxModelCalls: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum internal decision model calls; default 8. Each call is billed/usage-counted by the configured model route.' },
    observeLimit: { type: 'integer', minimum: 10, maximum: 150, description: 'Accessibility lines sent to the pilot model per observation; default 100.' },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000, description: 'Overall wall budget for observation, internal model calls, and actions; default 120000.' },
    locateTimeoutMs: { type: 'integer', minimum: 100, maximum: 10000, description: 'Per-locator retry window inside pilot actions; default 1500.' },
    pollMs: { type: 'integer', minimum: 20, maximum: 1000, description: 'Initial locator/wait poll delay; default 60.' },
    maxElements: { type: 'integer', minimum: 1, maximum: 10000, description: 'Accessibility node limit per observation/read; default 800.' },
    maxDepth: { type: 'integer', minimum: 1, maximum: 100, description: 'Accessibility depth limit per observation/read; default 24.' },
    waitMode: { type: 'string', enum: ['auto', 'poll', 'events'], description: 'Wait strategy forwarded to pilot steps; default auto (full polling).' },
    vision: { type: 'string', enum: ['auto', 'off'], description: 'Windows OCR click fallback inside pilot actions; default auto.' },
  },
  required: ['description', 'goal', 'app'],
};
