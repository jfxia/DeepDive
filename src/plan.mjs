/** Validation and normalization for the model-facing DeepDive plan. */

export const DEFAULTS = Object.freeze({
  timeoutMs: 90000,
  locateTimeoutMs: 1500,
  pollMs: 60,
  maxElements: 800,
  maxDepth: 24,
  waitMode: 'auto',
  vision: 'auto',
});

export const MAX_STEPS = 40;
const OPS = new Set(['observe', 'click', 'fill', 'press', 'wait', 'expect', 'scroll', 'screenshot']);
const MODIFIERS = new Set(['ctrl', 'control', 'alt', 'shift', 'win']);
const TARGET_FIELDS = new Set(['text', 'name', 'role', 'automationId', 'value', 'helpText', 'action', 'match', 'caseSensitive', 'nth']);

export class DeepDiveInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeepDiveInputError';
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertRecord(value, where) {
  if (!isRecord(value)) throw new DeepDiveInputError(`${where} must be an object`);
  return value;
}

function assertKeys(value, allowed, where) {
  const unknown = Object.keys(value).filter(key => !allowed.has(key));
  if (unknown.length > 0) {
    const list = unknown.map(key => JSON.stringify(key)).join(', ');
    throw new DeepDiveInputError(`${where} has unknown field(s) ${list}; allowed: ${[...allowed].join(', ')}`);
  }
}

function assertString(value, where, { min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') throw new DeepDiveInputError(`${where} must be a string`);
  if (value.length < min || value.length > max) {
    throw new DeepDiveInputError(`${where} must be ${min}–${max} characters long (received ${value.length})`);
  }
  return value;
}

function assertInteger(value, where, { min, max }) {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new DeepDiveInputError(`${where} must be an integer`);
  if (value < min || value > max) throw new DeepDiveInputError(`${where} must be between ${min} and ${max} (received ${value})`);
  return value;
}

function assertBoolean(value, where) {
  if (typeof value !== 'boolean') throw new DeepDiveInputError(`${where} must be a boolean`);
  return value;
}

function assertEnum(value, allowed, where) {
  if (!allowed.includes(value)) {
    throw new DeepDiveInputError(`${where} must be one of ${allowed.map(item => JSON.stringify(item)).join(', ')}`);
  }
  return value;
}

function assertRegex(pattern, where) {
  try {
    void new RegExp(pattern, 'i');
  } catch (error) {
    throw new DeepDiveInputError(`${where} is not a valid regular expression: ${error.message}`);
  }
}

function normalizeModifiers(value, where, { allowWin = true } = {}) {
  if (!Array.isArray(value)) throw new DeepDiveInputError(`${where} must be an array of modifier names`);
  if (value.length > 4) throw new DeepDiveInputError(`${where} accepts at most four modifiers`);
  const seen = new Set();
  for (const [index, modifier] of value.entries()) {
    if (typeof modifier !== 'string' || !MODIFIERS.has(modifier) || (!allowWin && modifier === 'win')) {
      throw new DeepDiveInputError(`${where}[${index}] is not a supported modifier${allowWin ? '' : ' for press'} (use ctrl, control, alt, shift${allowWin ? ', win' : ''})`);
    }
    seen.add(modifier === 'control' ? 'ctrl' : modifier);
  }
  if (seen.size !== value.length) throw new DeepDiveInputError(`${where} contains a duplicate modifier`);
  return [...value];
}

/** Normalize and validate one locator, returning a plain object or the original shorthand string. */
export function normalizeLocator(value, where) {
  if (typeof value === 'string') {
    assertString(value, where, { max: 500 });
    if (value.trim() === '') throw new DeepDiveInputError(`${where} must not be blank`);
    return value;
  }
  assertRecord(value, where);
  assertKeys(value, TARGET_FIELDS, where);
  const locator = {};
  let criteria = 0;
  for (const field of ['text', 'name', 'role', 'automationId', 'value', 'helpText']) {
    if (value[field] === undefined) continue;
    assertString(value[field], `${where}.${field}`, { max: 500 });
    locator[field] = value[field];
    criteria += 1;
  }
  if (value.action !== undefined) locator.action = assertString(value.action, `${where}.action`, { max: 60 });
  if (criteria === 0) {
    throw new DeepDiveInputError(`${where} needs at least one matching field: text, name, role, automationId, value, or helpText`);
  }
  const match = value.match === undefined ? 'contains' : assertEnum(value.match, ['contains', 'exact', 'regex'], `${where}.match`);
  locator.match = match;
  if (value.caseSensitive !== undefined) locator.caseSensitive = assertBoolean(value.caseSensitive, `${where}.caseSensitive`);
  if (value.nth !== undefined) locator.nth = assertInteger(value.nth, `${where}.nth`, { min: 0, max: 999 });
  if (match === 'regex') {
    for (const field of ['text', 'name', 'role', 'automationId', 'value', 'helpText']) {
      if (locator[field] !== undefined) assertRegex(locator[field], `${where}.${field}`);
    }
  }
  return locator;
}

function normalizeUntil(value, where) {
  assertRecord(value, where);
  const allowed = new Set(['text', 'regex', 'absent', 'target', 'targetGone', 'stableMs', 'caseSensitive']);
  assertKeys(value, allowed, where);
  const condition = {};
  if (value.text !== undefined) condition.text = assertString(value.text, `${where}.text`, { max: 500 });
  if (value.regex !== undefined) {
    condition.regex = assertString(value.regex, `${where}.regex`, { max: 500 });
    assertRegex(condition.regex, `${where}.regex`);
  }
  if (value.absent !== undefined) {
    condition.absent = assertBoolean(value.absent, `${where}.absent`);
    if (value.text === undefined && value.regex === undefined) {
      throw new DeepDiveInputError(`${where}.absent only applies when text or regex is also provided`);
    }
  }
  if (value.caseSensitive !== undefined) condition.caseSensitive = assertBoolean(value.caseSensitive, `${where}.caseSensitive`);
  if (value.target !== undefined) condition.target = normalizeLocator(value.target, `${where}.target`);
  if (value.targetGone !== undefined) condition.targetGone = normalizeLocator(value.targetGone, `${where}.targetGone`);
  if (value.stableMs !== undefined) condition.stableMs = assertInteger(value.stableMs, `${where}.stableMs`, { min: 40, max: 10000 });
  if (condition.text === undefined && condition.regex === undefined && condition.target === undefined
    && condition.targetGone === undefined && condition.stableMs === undefined) {
    throw new DeepDiveInputError(`${where} needs at least one condition: text, regex, target, targetGone, or stableMs`);
  }
  return condition;
}

function normalizeWindowSelector(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return assertString(value, 'window', { max: 300 });
  assertRecord(value, 'window');
  assertKeys(value, new Set(['id', 'title']), 'window');
  const selector = {};
  if (value.id !== undefined) selector.id = assertString(value.id, 'window.id', { max: 300 });
  if (value.title !== undefined) selector.title = assertString(value.title, 'window.title', { max: 300 });
  if (selector.id === undefined && selector.title === undefined) {
    throw new DeepDiveInputError('window must include id, title, or both');
  }
  return selector;
}

function normalizeWindows(value) {
  if (value === undefined) return {};
  assertRecord(value, 'windows');
  const entries = Object.entries(value);
  if (entries.length > 8) throw new DeepDiveInputError('windows accepts at most 8 named targets');
  const result = {};
  for (const [name, raw] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name)) {
      throw new DeepDiveInputError(`windows target name ${JSON.stringify(name)} must start with a letter and use only letters, digits, "_" or "-" (max 32 characters)`);
    }
    if (name === 'main') throw new DeepDiveInputError('windows target name "main" is reserved for the primary app/window');
    const where = `windows.${name}`;
    const cfg = assertRecord(raw, where);
    assertKeys(cfg, new Set(['app', 'window']), where);
    if (cfg.app === undefined && cfg.window === undefined) {
      throw new DeepDiveInputError(`${where} needs app, window, or both`);
    }
    const normalized = {};
    if (cfg.app !== undefined) normalized.app = assertString(cfg.app, `${where}.app`, { max: 1024 });
    if (cfg.window !== undefined) normalized.window = normalizeWindowSelector(cfg.window);
    result[name] = normalized;
  }
  return result;
}

function normalizeStep(raw, index) {
  const where = `steps[${index}]`;
  const step = assertRecord(raw, where);
  const op = assertEnum(step.op, [...OPS], `${where}.op`);
  let allowed;
  switch (op) {
    case 'observe':
      allowed = new Set(['op', 'name', 'show', 'include', 'maxElements', 'maxDepth', 'details', 'limit']);
      break;
    case 'click':
      allowed = new Set(['op', 'name', 'target', 'mode', 'button', 'count', 'modifiers', 'useSystemInput', 'holdMs', 'action', 'argument']);
      break;
    case 'fill':
      allowed = new Set(['op', 'name', 'target', 'text', 'method', 'verify', 'advance']);
      break;
    case 'press':
      allowed = new Set(['op', 'name', 'key', 'modifiers', 'repeat', 'keys', 'target']);
      break;
    case 'wait':
    case 'expect':
      allowed = new Set(['op', 'name', 'until', 'timeoutMs', 'intervalMs', 'waitMode']);
      break;
    case 'scroll':
      allowed = new Set(['op', 'name', 'direction', 'lines']);
      break;
    case 'screenshot':
      allowed = new Set(['op', 'name', 'show']);
      break;
  }
  allowed.add('window');
  assertKeys(step, allowed, where);
  const normalized = { op };
  if (step.name !== undefined) normalized.name = assertString(step.name, `${where}.name`, { max: 120 });
  if (step.window !== undefined) {
    normalized.window = assertString(step.window, `${where}.window`, { max: 32 });
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(normalized.window)) {
      throw new DeepDiveInputError(`${where}.window must be "main" or a named target from windows`);
    }
  }

  switch (op) {
    case 'observe': {
      if (step.show !== undefined) normalized.show = assertBoolean(step.show, `${where}.show`);
      if (step.include !== undefined) {
        normalized.include = assertString(step.include, `${where}.include`, { max: 500 });
        assertRegex(normalized.include, `${where}.include`);
      }
      if (step.maxElements !== undefined) normalized.maxElements = assertInteger(step.maxElements, `${where}.maxElements`, { min: 1, max: 10000 });
      if (step.maxDepth !== undefined) normalized.maxDepth = assertInteger(step.maxDepth, `${where}.maxDepth`, { min: 1, max: 100 });
      if (step.details !== undefined) normalized.details = assertBoolean(step.details, `${where}.details`);
      if (step.limit !== undefined) normalized.limit = assertInteger(step.limit, `${where}.limit`, { min: 1, max: 150 });
      break;
    }
    case 'click': {
      if (step.target === undefined) throw new DeepDiveInputError(`${where}.target is required for click (coordinate clicks are not part of the declarative runner)`);
      normalized.target = normalizeLocator(step.target, `${where}.target`);
      normalized.mode = step.mode === undefined ? 'auto' : assertEnum(step.mode, ['auto', 'invoke', 'pointer'], `${where}.mode`);
      if (step.button !== undefined) normalized.button = assertEnum(step.button, ['left', 'right', 'middle'], `${where}.button`);
      if (step.count !== undefined) normalized.count = assertInteger(step.count, `${where}.count`, { min: 1, max: 2 });
      if (normalized.count === 2 && normalized.button !== undefined && normalized.button !== 'left') {
        throw new DeepDiveInputError(`${where} only supports a double-click with the left button`);
      }
      if (step.modifiers !== undefined) normalized.modifiers = normalizeModifiers(step.modifiers, `${where}.modifiers`);
      if (step.useSystemInput !== undefined) normalized.useSystemInput = assertBoolean(step.useSystemInput, `${where}.useSystemInput`);
      if (step.holdMs !== undefined) normalized.holdMs = assertInteger(step.holdMs, `${where}.holdMs`, { min: 0, max: 5000 });
      if (step.action !== undefined) normalized.action = assertString(step.action, `${where}.action`, { max: 60 });
      if (step.argument !== undefined) {
        if (normalized.action === undefined) throw new DeepDiveInputError(`${where}.argument requires action`);
        const size = JSON.stringify(step.argument).length;
        if (size > 4000) throw new DeepDiveInputError(`${where}.argument is too large (${size} characters; limit 4000)`);
        normalized.argument = step.argument;
      }
      break;
    }
    case 'fill': {
      if (step.target === undefined) throw new DeepDiveInputError(`${where}.target is required for fill`);
      normalized.target = normalizeLocator(step.target, `${where}.target`);
      normalized.text = assertString(step.text, `${where}.text`, { min: 0, max: 20000 });
      normalized.method = step.method === undefined ? 'auto' : assertEnum(step.method, ['auto', 'set', 'type', 'paste'], `${where}.method`);
      if (step.verify !== undefined) normalized.verify = assertBoolean(step.verify, `${where}.verify`);
      if (step.advance !== undefined) normalized.advance = assertEnum(step.advance, ['none', 'tab', 'enter', 'shift+tab'], `${where}.advance`);
      break;
    }
    case 'press': {
      if (step.target !== undefined) normalized.target = normalizeLocator(step.target, `${where}.target`);
      if ((step.key === undefined) === (step.keys === undefined)) {
        throw new DeepDiveInputError(`${where} needs exactly one of key or keys`);
      }
      if (step.key !== undefined) {
        normalized.key = assertString(step.key, `${where}.key`, { max: 40 });
        if (normalized.key.trim() === '') throw new DeepDiveInputError(`${where}.key must not be blank`);
        if (step.modifiers !== undefined) normalized.modifiers = normalizeModifiers(step.modifiers, `${where}.modifiers`, { allowWin: false });
        normalized.repeat = step.repeat === undefined ? 1 : assertInteger(step.repeat, `${where}.repeat`, { min: 1, max: 20 });
      } else {
        if (step.modifiers !== undefined || step.repeat !== undefined) {
          throw new DeepDiveInputError(`${where}.modifiers and repeat belong inside each keys[] item when keys is used`);
        }
        if (!Array.isArray(step.keys) || step.keys.length < 1 || step.keys.length > 20) {
          throw new DeepDiveInputError(`${where}.keys must contain 1–20 key chords`);
        }
        let totalPresses = 0;
        normalized.keys = step.keys.map((rawChord, chordIndex) => {
          const chordWhere = `${where}.keys[${chordIndex}]`;
          const chord = assertRecord(rawChord, chordWhere);
          assertKeys(chord, new Set(['key', 'modifiers', 'repeat']), chordWhere);
          const item = { key: assertString(chord.key, `${chordWhere}.key`, { max: 40 }) };
          if (item.key.trim() === '') throw new DeepDiveInputError(`${chordWhere}.key must not be blank`);
          if (chord.modifiers !== undefined) item.modifiers = normalizeModifiers(chord.modifiers, `${chordWhere}.modifiers`, { allowWin: false });
          item.repeat = chord.repeat === undefined ? 1 : assertInteger(chord.repeat, `${chordWhere}.repeat`, { min: 1, max: 20 });
          totalPresses += item.repeat;
          return item;
        });
        if (totalPresses > 30) throw new DeepDiveInputError(`${where}.keys expands to ${totalPresses} key presses; limit 30`);
      }
      break;
    }
    case 'wait':
    case 'expect': {
      if (step.until === undefined) throw new DeepDiveInputError(`${where}.until is required for ${op}`);
      normalized.until = normalizeUntil(step.until, `${where}.until`);
      if (step.timeoutMs !== undefined) normalized.timeoutMs = assertInteger(step.timeoutMs, `${where}.timeoutMs`, { min: 0, max: 60000 });
      if (step.intervalMs !== undefined) normalized.intervalMs = assertInteger(step.intervalMs, `${where}.intervalMs`, { min: 20, max: 1000 });
      if (step.waitMode !== undefined) normalized.waitMode = assertEnum(step.waitMode, ['auto', 'poll', 'events'], `${where}.waitMode`);
      break;
    }
    case 'scroll': {
      normalized.direction = assertEnum(step.direction, ['up', 'down', 'left', 'right'], `${where}.direction`);
      if (step.lines !== undefined) normalized.lines = assertInteger(step.lines, `${where}.lines`, { min: 1, max: 50 });
      break;
    }
    case 'screenshot': {
      if (step.show !== undefined) normalized.show = assertBoolean(step.show, `${where}.show`);
      break;
    }
  }
  return normalized;
}

/** Validate model arguments and materialize defaults without mutating the caller's object. */
export function normalizePlan(args) {
  assertRecord(args, 'deepdive_run arguments');
  const allowed = new Set(['description', 'app', 'window', 'windows', 'steps', 'timeoutMs', 'locateTimeoutMs', 'pollMs', 'maxElements', 'maxDepth', 'waitMode', 'vision']);
  assertKeys(args, allowed, 'deepdive_run arguments');
  const plan = {
    description: assertString(args.description, 'description', { max: 240 }),
    app: assertString(args.app, 'app', { max: 1024 }),
    steps: undefined,
    timeoutMs: args.timeoutMs === undefined ? DEFAULTS.timeoutMs : assertInteger(args.timeoutMs, 'timeoutMs', { min: 1000, max: 600000 }),
    locateTimeoutMs: args.locateTimeoutMs === undefined ? DEFAULTS.locateTimeoutMs : assertInteger(args.locateTimeoutMs, 'locateTimeoutMs', { min: 100, max: 10000 }),
    pollMs: args.pollMs === undefined ? DEFAULTS.pollMs : assertInteger(args.pollMs, 'pollMs', { min: 20, max: 1000 }),
    maxElements: args.maxElements === undefined ? DEFAULTS.maxElements : assertInteger(args.maxElements, 'maxElements', { min: 1, max: 10000 }),
    maxDepth: args.maxDepth === undefined ? DEFAULTS.maxDepth : assertInteger(args.maxDepth, 'maxDepth', { min: 1, max: 100 }),
    waitMode: args.waitMode === undefined ? DEFAULTS.waitMode : assertEnum(args.waitMode, ['auto', 'poll', 'events'], 'waitMode'),
    vision: args.vision === undefined ? DEFAULTS.vision : assertEnum(args.vision, ['auto', 'off'], 'vision'),
    windows: normalizeWindows(args.windows),
  };
  if (args.window !== undefined) plan.window = normalizeWindowSelector(args.window);
  if (!Array.isArray(args.steps)) throw new DeepDiveInputError('steps must be an array');
  if (args.steps.length < 1 || args.steps.length > MAX_STEPS) {
    throw new DeepDiveInputError(`steps must contain 1–${MAX_STEPS} operations (received ${args.steps.length})`);
  }
  plan.steps = args.steps.map(normalizeStep);
  for (const [index, step] of plan.steps.entries()) {
    if (step.window !== undefined && step.window !== 'main' && plan.windows[step.window] === undefined) {
      const available = ['main', ...Object.keys(plan.windows)].join(', ');
      throw new DeepDiveInputError(`steps[${index}].window names unknown target ${JSON.stringify(step.window)}; available: ${available}`);
    }
  }
  const totalText = plan.steps.reduce((sum, step) => sum + (step.op === 'fill' ? step.text.length : 0), 0);
  if (totalText > 60000) throw new DeepDiveInputError(`total fill text is ${totalText} characters; limit 60000`);
  return plan;
}
