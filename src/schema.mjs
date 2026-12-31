/** Model-facing name, description, and JSON Schema for deepdive_run. */

export const toolName = 'deepdive_run';

export const toolDescription = [
  'Run a multi-step desktop workflow in ONE tool call, without a model round trip between steps. ',
  'Prefer deepdive_run over repeated cua_run_code calls for predictable click, fill, press, and check work. ',
  'It uses fresh accessibility state, invokes UIA controls when available, tries setValue before typing, retries locators through UI transitions, and returns concise evidence. ',
  'Use cua_run_code for branching or loops, drag, coordinate-driven work, or actions this runner does not cover. ',
  'Steps run sequentially on one application window. Supported ops: ',
  'observe {show?, include? (regex), maxElements?, maxDepth?, details?, limit? (1–150 returned lines)}; ',
  'click {target, mode?: auto|invoke|pointer, action? (UIA action name), argument?, button?, count?, modifiers?, holdMs?, useSystemInput?}; ',
  'fill {target, text, method?: auto|set|type|paste, verify?, advance?: none|tab|enter|shift+tab} (advance sends that key after a successful fill); ',
  'press {key?, modifiers?, repeat?, keys?: [{key, modifiers?, repeat?}], target?} — keys runs a bounded keyboard macro (up to 20 chords/30 presses) after optionally focusing target; ',
  'wait {until: {text?, regex?, absent?, target?, targetGone?, stableMs?}, timeoutMs?, intervalMs?, waitMode?: auto|poll|events}; ',
  'expect (same until; timeoutMs defaults to 0); ',
  'scroll {direction: up|down|left|right, lines?}; ',
  'screenshot {show?}. ',
  'A target is a string (case-insensitive contains over accessible name, value, and help text) or an object {text?, name?, role?, automationId?, value?, helpText?, action?, match?: contains|exact|regex, caseSensitive?, nth?}. ',
  'nth is 0-based among ranked matches. Prefer role with name, or automationId, when a label may be ambiguous. ',
  'window may be a windowId or literal title substring when the app has several windows; omit it for the sole visible titled window. ',
  'For multi-window or multi-app workflows, add named targets in windows: {name: {app?, window?}} and set window:"<name>" on those steps; steps without window use the primary app/window. ',
  'When a click locator is absent from the accessibility tree, vision:"auto" (default) captures the window and falls back to Windows OCR for text coordinates; vision:"off" disables it. OCR fallback applies to click targets only. ',
  'waitMode auto and poll use full accessibility reads (showDiff was not faster than full reads on the tested Windows provider); events opts into UIA change notifications for long waits. ',
  'Every provided until field must hold. Add a final observe {show: true, include?} when you need the resulting text or controls returned. ',
  'Never put passwords, verification codes, or other secrets in fill: supplied text is echoed (clipped) in the step summary and remains in session logs. ',
  'Native calls are bounded: read-only timeouts report NATIVE_TIMEOUT; a timed-out getApp selection, click, fill, press, or other mutating action reports ACTION_OUTCOME_UNKNOWN because it may still complete, so inspect the application state before retrying. ',
  'A failure reports completed steps and visible control candidates; re-observe before retrying and do not replay uncertain input blindly.',
].join('');

const targetSchema = {
  description: 'Element locator: a text shorthand, or role/name/automationId/value/helpText filters with match and optional 0-based nth. Prefer role + name or automationId when ambiguous.',
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 500 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: 'Contains/exact/regex match across accessible name, value, and help text.' },
        name: { type: 'string', description: 'Accessible name filter.' },
        role: { type: 'string', description: 'Control role such as Button, Edit, Text, TabItem, ListItem, CheckBox.' },
        automationId: { type: 'string', description: 'Stable automation id, often the HTML id in Chromium apps.' },
        value: { type: 'string', description: 'Current value filter.' },
        helpText: { type: 'string', description: 'Help text filter.' },
        action: { type: 'string', description: 'Require a UIA pattern such as Invoke, Value, Toggle, or SelectionItem.' },
        match: { type: 'string', enum: ['contains', 'exact', 'regex'], description: 'Text matching mode; default contains.' },
        caseSensitive: { type: 'boolean', description: 'Case-sensitive text matching; default false.' },
        nth: { type: 'integer', minimum: 0, maximum: 999, description: '0-based pick after ranking matches.' },
      },
    },
  ],
};

const untilSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'All supplied conditions must hold on the same fresh accessibility read. stableMs additionally requires the tree text to remain unchanged for that long.',
  properties: {
    text: { type: 'string', description: 'Literal text that must appear in the accessibility tree.' },
    regex: { type: 'string', description: 'Regular expression tested against the accessibility tree.' },
    absent: { type: 'boolean', description: 'Negate text/regex: wait until it is absent.' },
    target: targetSchema,
    targetGone: targetSchema,
    stableMs: { type: 'integer', minimum: 40, maximum: 10000, description: 'Require the accessibility tree to stay unchanged this many ms.' },
    caseSensitive: { type: 'boolean', description: 'Case-sensitive text/regex; default false.' },
  },
};

const stepProperties = {
  op: { type: 'string', enum: ['observe', 'click', 'fill', 'press', 'wait', 'expect', 'scroll', 'screenshot'], description: 'Operation to execute sequentially.' },
  name: { type: 'string', description: 'Optional short label for this step in progress/result lines.' },
  target: targetSchema,
  text: { type: 'string', description: 'fill: replacement text. Empty string clears the field. Never use fill for passwords, verification codes, or other secrets; supplied text is echoed (clipped) in step summaries.' },
  key: { type: 'string', description: 'press: key name such as Enter, Tab, Escape, ArrowDown, a, or +. Use either key or keys.' },
  modifiers: { type: 'array', items: { type: 'string' }, description: 'Modifier names: ctrl (or control), alt, shift; click also allows win.' },
  repeat: { type: 'integer', minimum: 1, maximum: 20, description: 'press: repeat key this many times; default 1.' },
  keys: { type: 'array', maxItems: 20, description: 'press: keyboard macro of chords, e.g. [{"key":"Tab"},{"key":"Enter","repeat":2}]. Each chord runs in order without another model turn; total presses are limited to 30.', items: { type: 'object', required: ['key'], properties: { key: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string' } }, repeat: { type: 'integer', minimum: 1, maximum: 20 } }, additionalProperties: false } },
  mode: { type: 'string', enum: ['auto', 'invoke', 'pointer'], description: 'click: auto invokes when UIA Invoke exists, unless genuinely pointer-specific options are set (right/middle button, double-click, positive holdMs, modifiers, or useSystemInput:true). Explicit neutral defaults (button:left, count:1, holdMs:0, useSystemInput:false) still allow Invoke. invoke/pointer force the route.' },
  action: { type: 'string', description: 'click: explicit UIA action such as Toggle.Toggle or ExpandCollapse.Expand; overrides mode.' },
  argument: { description: 'click: optional argument passed with action.' },
  button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'click: pointer button; default left.' },
  count: { type: 'integer', enum: [1, 2], description: 'click: press count; only left double-click is supported.' },
  holdMs: { type: 'integer', minimum: 0, maximum: 5000, description: 'click: pointer hold duration.' },
  useSystemInput: { type: 'boolean', description: 'click: explicitly choose system input; requires foreground and the usual CUA approval rules.' },
  method: { type: 'string', enum: ['auto', 'set', 'type', 'paste'], description: 'fill: auto tries UIA setValue then falls back to typing; set/type/paste force one route.' },
  verify: { type: 'boolean', description: 'fill: verify the resulting value; default true. When verification cannot confirm the value, fill fails with FILL_UNVERIFIED. Set false only for a control that masks or transforms its value if you accept an unverified dispatch; its step is marked unverified.' },
  advance: { type: 'string', enum: ['none', 'tab', 'enter', 'shift+tab'], description: 'fill: after a successful fill (and its verification), send this key to move focus or submit. Default none.' },
  until: untilSchema,
  timeoutMs: { type: 'integer', minimum: 0, maximum: 60000, description: 'wait/expect: condition timeout; wait default 4000, expect default 0.' },
  intervalMs: { type: 'integer', minimum: 20, maximum: 1000, description: 'wait/expect: fixed poll interval; omit for adaptive 60→160 ms polling.' },
  waitMode: { type: 'string', enum: ['auto', 'poll', 'events'], description: 'wait/expect: override the top-level waitMode. auto/poll currently use full polling; events opts into showDiff change notifications and falls back to bounded polling if the provider ignores diffs.' },
  direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'scroll direction.' },
  lines: { type: 'integer', minimum: 1, maximum: 50, description: 'scroll: number of lines; default 3.' },
  include: { type: 'string', description: 'observe: regex filtering lines returned when show is true.' },
  show: { type: 'boolean', description: 'observe: return a bounded snapshot; screenshot: attach image. Defaults: observe false, screenshot true.' },
  window: { type: 'string', description: 'Named target from top-level windows to run this step on; omit or "main" for the primary app/window.' },
  maxElements: { type: 'integer', minimum: 1, maximum: 10000, description: 'observe: node limit.' },
  maxDepth: { type: 'integer', minimum: 1, maximum: 100, description: 'observe: depth limit.' },
  details: { type: 'boolean', description: 'observe: include bounds and action details.' },
  limit: { type: 'integer', minimum: 1, maximum: 150, description: 'observe: maximum returned lines when show is true; default 25 (or 30 when the whole small tree fits).' },
};

export const parameters = {
  type: 'object',
  additionalProperties: false,
  properties: {
    description: { type: 'string', minLength: 1, maxLength: 240, description: 'Short active-voice summary for the tool row.' },
    app: { type: 'string', minLength: 1, maxLength: 1024, description: 'Application selector exactly as returned by cua.findApps/listApps, or an absolute .exe path.' },
    window: {
      description: 'Window selector when the app has several windows: exact windowId, literal title substring, or {id?, title?}. Omit for the sole visible titled window.',
      anyOf: [
        { type: 'string', minLength: 1, maxLength: 300 },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 300 },
            title: { type: 'string', minLength: 1, maxLength: 300 },
          },
        },
      ],
    },
    windows: {
      type: 'object',
      maxProperties: 8,
      description: 'Additional named window targets for multi-window/multi-app workflows. Each target may override app and/or window; steps select it with window:"<name>". The name "main" is reserved for the primary app/window.',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        properties: {
          app: { type: 'string', minLength: 1, maxLength: 1024, description: 'Application selector; omit to reuse the primary app.' },
          window: {
            anyOf: [
              { type: 'string', minLength: 1, maxLength: 300 },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', minLength: 1, maxLength: 300 },
                  title: { type: 'string', minLength: 1, maxLength: 300 },
                },
              },
            ],
            description: 'Window selector within that app.',
          },
        },
      },
    },
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: 40,
      description: 'Sequential operations. Each step uses op plus the fields described for that op in the tool description.',
      items: {
        type: 'object',
        required: ['op'],
        properties: stepProperties,
        additionalProperties: true,
      },
    },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 600000, description: 'Overall workflow budget in milliseconds; default 90000.' },
    locateTimeoutMs: { type: 'integer', minimum: 100, maximum: 10000, description: 'How long each locator keeps retrying before failing; default 1500 ms.' },
    pollMs: { type: 'integer', minimum: 20, maximum: 1000, description: 'Initial locator/wait poll delay; default 60 ms with adaptive backoff to 160 ms.' },
    maxElements: { type: 'integer', minimum: 1, maximum: 10000, description: 'Default accessibility node limit per read; default 800 (widened to 2000 if a locator is still missing).' },
    maxDepth: { type: 'integer', minimum: 1, maximum: 100, description: 'Default accessibility depth limit per read; default 24 (widened to 25 if a locator is still missing).' },
    waitMode: { type: 'string', enum: ['auto', 'poll', 'events'], description: 'How wait/expect watches for UI changes. auto (default) and poll use full reads; events opts into showDiff change notifications, falling back to polling when diffs are unavailable or too large.' },
    vision: { type: 'string', enum: ['auto', 'off'], description: 'Windows OCR fallback for click locators that are missing from the accessibility tree. Default auto; off disables screenshot/OCR fallback.' },
  },
  required: ['description', 'app', 'steps'],
};
