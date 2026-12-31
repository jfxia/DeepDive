/**
 * DeepDive in-program runner.
 *
 * `engineMain` is deliberately self-contained: the Host serializes its source
 * with Function.prototype.toString() and sends it to the dedicated CUA program
 * runtime. Do not reference imports or module-scope helpers from inside it.
 */
export async function engineMain(cua, plan, inspect, runtime) {
  const started = Date.now();
  const now = () => Date.now();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const budget = plan.timeoutMs ?? 90000;
  const overallDeadline = started + budget - 250;
  const sharedSession = runtime?.session;
  const NATIVE_TIMEOUTS = {
    capabilities: 5000,
    app: 15000,
    windows: 15000,
    window: 15000,
    read: 12000,
    watch: 5000,
    screenshot: 12000,
    action: 20000,
  };
  const defaults = {
    locateTimeoutMs: plan.locateTimeoutMs ?? 1500,
    pollMs: plan.pollMs ?? 60,
    maxElements: plan.maxElements ?? 800,
    maxDepth: plan.maxDepth ?? 24,
  };
  const wideLimits = { maxElements: 2000, maxDepth: 25 };

  const blankTiming = () => ({
    totalMs: 0,
    readMs: 0,
    diffReadMs: 0,
    appSelectMs: 0,
    actionMs: 0,
    waitMs: 0,
    screenshotMs: 0,
    visionMs: 0,
    actionsByKind: {},
  });
  const state = {
    app: undefined,
    win: undefined,
    window: undefined,
    tree: '',
    elements: [],
    treeFresh: false,
    reads: 0,
    readMs: 0,
    fullReads: 0,
    fullReadMs: 0,
    diffReads: 0,
    diffReadMs: 0,
    diffChanges: 0,
    diffIdle: 0,
    diffArmed: false,
    eventWaits: 0,
    appSelectMs: 0,
    targets: new Map(),
    activeName: undefined,
    visionCalls: 0,
    visionHits: 0,
    visionMs: 0,
    actions: 0,
    actionMs: 0,
    actionStats: {},
    waits: 0,
    waitMs: 0,
    screenshots: 0,
    screenshotMs: 0,
    lastObservation: undefined,
    deadline: overallDeadline,
  };
  const payload = {
    ok: false,
    description: plan.description,
    app: plan.app,
    window: undefined,
    steps: [],
    stats: { steps: 0, actions: 0, reads: 0, waits: 0, screenshots: 0 },
    timing: blankTiming(),
    observation: undefined,
    error: undefined,
  };
  const images = [];
  let heartbeatSeq = 0;

  function err(code, message, extra) {
    const error = new Error(message);
    error.ddCode = code;
    if (extra !== undefined) error.ddExtra = extra;
    return error;
  }

  function clip(value, max) {
    const text = String(value ?? '');
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  function heartbeat(phase, detail = {}) {
    const bridge = plan.progressBridge;
    if (bridge === undefined || typeof fetch !== 'function') return;
    const event = {
      seq: ++heartbeatSeq,
      at: now(),
      run: started,
      elapsedMs: now() - started,
      phase,
      step: state.stepNo,
      op: currentStep?.op,
      name: currentStep?.name,
      window: currentStep?.window ?? state.activeName,
      ...detail,
    };
    try {
      // Progress must never block or fail the workflow. It carries no typed
      // text, locator values, or accessibility content.
      const pending = fetch(`${bridge.url}/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-deepdive-bridge': bridge.token },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(1500),
      }).then(response => response.arrayBuffer()).catch(() => {});
      void pending;
    } catch {
      // Diagnostics are best-effort only.
    }
  }

  function recordNative(kind, ms) {
    const bucket = state.actionStats[kind] ?? (state.actionStats[kind] = { count: 0, ms: 0 });
    bucket.count += 1;
    bucket.ms += ms;
    if (kind !== 'screenshot') state.actionMs += ms;
  }

  async function withNativeTimeout(kind, fn, limitMs, mutating) {
    const remaining = overallDeadline - now();
    const waitMs = Math.max(1, Math.min(limitMs, remaining));
    heartbeat('native-start', { nativeKind: kind, mutating: mutating === true });
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            if (mutating === true) {
              reject(err('ACTION_OUTCOME_UNKNOWN', `Native ${kind} did not return within ${waitMs} ms. The action may still complete, so its outcome is unknown; inspect the application state before retrying.`, {
                kind, waitedMs: waitMs, timeoutMs: limitMs, outcome: 'unknown', mutating: true,
              }));
            } else {
              reject(err('NATIVE_TIMEOUT', `Native ${kind} did not return within ${waitMs} ms; the read-only call was abandoned.`, {
                kind, waitedMs: waitMs, timeoutMs: limitMs, outcome: 'not-completed', mutating: false,
              }));
            }
          }, waitMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function timedNative(kind, fn, mutating = true) {
    const nativeStarted = now();
    try {
      const limit = kind === 'screenshot' ? NATIVE_TIMEOUTS.screenshot : NATIVE_TIMEOUTS.action;
      return await withNativeTimeout(kind, fn, limit, mutating);
    } finally {
      recordNative(kind, now() - nativeStarted);
    }
  }

  function makeTiming(startedAt) {
    const actionsByKind = {};
    for (const [kind, bucket] of Object.entries(state.actionStats)) {
      actionsByKind[kind] = { count: bucket.count, ms: bucket.ms };
    }
    return {
      totalMs: now() - startedAt,
      appSelectMs: state.appSelectMs,
      readMs: state.fullReadMs,
      diffReadMs: state.diffReadMs,
      actionMs: state.actionMs,
      waitMs: state.waitMs,
      screenshotMs: state.screenshotMs,
      visionMs: state.visionMs,
      actionsByKind,
    };
  }

  function makeStats() {
    return {
      steps: payload.steps.length,
      actions: state.actions,
      reads: state.reads,
      fullReads: state.fullReads,
      diffReads: state.diffReads,
      diffChanges: state.diffChanges,
      eventWaits: state.eventWaits,
      windowsUsed: state.targets.size,
      visionCalls: state.visionCalls,
      visionHits: state.visionHits,
      waits: state.waits,
      screenshots: state.screenshots,
    };
  }

  function timingMark() {
    return {
      at: now(),
      fullReadMs: state.fullReadMs,
      diffReadMs: state.diffReadMs,
      actionMs: state.actionMs,
      waitMs: state.waitMs,
      screenshotMs: state.screenshotMs,
      visionMs: state.visionMs,
      fullReads: state.fullReads,
      diffReads: state.diffReads,
    };
  }

  function timingDelta(mark) {
    return {
      ms: now() - mark.at,
      fullReadMs: state.fullReadMs - mark.fullReadMs,
      diffReadMs: state.diffReadMs - mark.diffReadMs,
      actionMs: state.actionMs - mark.actionMs,
      waitMs: state.waitMs - mark.waitMs,
      screenshotMs: state.screenshotMs - mark.screenshotMs,
      visionMs: state.visionMs - mark.visionMs,
      fullReads: state.fullReads - mark.fullReads,
      diffReads: state.diffReads - mark.diffReads,
    };
  }

  function normalize(value) {
    return String(value ?? '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function unescapeQuoted(value) {
    return value.replace(/\\(["\\nrt])/g, (_match, char) => {
      if (char === 'n') return '\n';
      if (char === 'r') return '\r';
      if (char === 't') return '\t';
      return char;
    });
  }

  function quotedAfter(rest, field) {
    const pattern = new RegExp(`(?:^|\\s)${field}="((?:\\\\.|[^"\\\\])*)"`);
    const match = pattern.exec(rest);
    return match === null ? undefined : unescapeQuoted(match[1]);
  }

  function parseTree(text) {
    const elements = [];
    const lines = String(text ?? '').split('\n');
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      const match = /^(\s*)- \[([^\]]+)\] ([^\s]+)(.*)$/.exec(line);
      if (match === null) continue;
      const [, indent, id, role, rest] = match;
      const nameMatch = /(?<![A-Za-z0-9_=\\[])"((?:\\.|[^"\\])*)"/.exec(rest);
      const attrStart = rest.search(/\s(?:automationId|helpText|patterns|bounds)=|\s=\s/);
      const flagsEnd = Math.min(
        attrStart >= 0 ? attrStart : rest.length,
        nameMatch === null ? rest.length : nameMatch.index,
      );
      const beforeQuote = rest.slice(0, flagsEnd);
      const flags = new Set(beforeQuote.trim().split(/\s+/).filter(Boolean));
      const name = nameMatch === null ? undefined : unescapeQuoted(nameMatch[1]);
      const valueMatch = /(?:^|\s)=\s*"((?:\\.|[^"\\])*)"/.exec(rest);
      const patternsMatch = /(?:^|\s)patterns=\[([^\]]*)\]/.exec(rest);
      const patterns = [];
      if (patternsMatch !== null) {
        const quoted = /"((?:\\.|[^"\\])*)"/g;
        let found;
        while ((found = quoted.exec(patternsMatch[1])) !== null) patterns.push(unescapeQuoted(found[1]));
      }
      const boundsMatch = /(?:^|\s)bounds=\[(-?\d+),(-?\d+),(-?\d+),(-?\d+)\]/.exec(rest);
      const bounds = boundsMatch === null
        ? undefined
        : { x: Number(boundsMatch[1]), y: Number(boundsMatch[2]), width: Number(boundsMatch[3]), height: Number(boundsMatch[4]) };
      const automationId = quotedAfter(rest, 'automationId');
      const helpText = quotedAfter(rest, 'helpText');
      const value = valueMatch === null ? undefined : unescapeQuoted(valueMatch[1]);
      elements.push({
        index: elements.length,
        id,
        role,
        name,
        value,
        automationId,
        helpText,
        patterns,
        bounds,
        disabled: flags.has('disabled'),
        focused: flags.has('focused'),
        selected: flags.has('selected=true') || flags.has('selected'),
        expanded: flags.has('expanded=true') ? true : flags.has('expanded=false') ? false : undefined,
        valueWritable: flags.has('valueWritable=true'),
        indent: indent.length,
        line: line.trim(),
        raw: rest,
      });
    }
    return elements;
  }

  function hasPattern(element, name) {
    const wanted = String(name).toLowerCase();
    return element.patterns.some(pattern => pattern.toLowerCase() === wanted);
  }

  function locatorText(locator) {
    if (typeof locator === 'string') return JSON.stringify(clip(locator, 80));
    return JSON.stringify(locator);
  }

  function elementSummary(element) {
    if (element === undefined) return '(none)';
    const parts = [element.role];
    if (element.name) parts.push(JSON.stringify(clip(normalize(element.name), 64)));
    if (element.value !== undefined && element.value !== '' && element.value !== '\uFFFC') {
      parts.push(`value=${JSON.stringify(clip(normalize(element.value), 72))}`);
    }
    if (element.helpText) parts.push(`help=${JSON.stringify(clip(normalize(element.helpText), 52))}`);
    if (element.automationId) parts.push(`automationId=${JSON.stringify(clip(element.automationId, 44))}`);
    if (element.patterns.length > 0) {
      const useful = element.patterns.filter(pattern => !['ScrollItem', 'Text', 'Transform'].includes(pattern));
      if (useful.length > 0) parts.push(`[${useful.join(', ')}]`);
    }
    if (element.disabled) parts.push('disabled');
    return clip(parts.join(' '), 210);
  }

  function outline(elements, max) {
    if (elements.length === 0) return [];
    const actionable = elements.filter(element =>
      element.patterns.some(pattern => ['Invoke', 'Value', 'Toggle', 'SelectionItem', 'ExpandCollapse', 'Scroll'].includes(pattern))
      || (element.role === 'Edit' && element.valueWritable));
    const source = actionable.length > 0 ? actionable : elements;
    return source.slice(0, max).map(elementSummary);
  }

  function compileLocator(locator) {
    if (typeof locator === 'string') return { kind: 'shorthand', text: locator, match: 'contains', caseSensitive: false };
    return { kind: 'object', ...locator, match: locator.match ?? 'contains', caseSensitive: locator.caseSensitive === true };
  }

  function matchesField(raw, needle, mode, caseSensitive) {
    if (raw === undefined) return null;
    if (mode === 'regex') {
      let regex;
      try {
        regex = new RegExp(needle, caseSensitive ? '' : 'i');
      } catch (error) {
        throw err('INVALID_LOCATOR', `Invalid regular expression ${JSON.stringify(needle)}: ${error.message}`);
      }
      return regex.test(raw) ? 1 : null;
    }
    const left = normalize(raw);
    const right = normalize(needle);
    const leftComparable = caseSensitive ? left : left.toLowerCase();
    const rightComparable = caseSensitive ? right : right.toLowerCase();
    if (leftComparable === rightComparable) return 3;
    if (mode === 'exact') return null;
    if (leftComparable.startsWith(rightComparable)) return 2;
    if (leftComparable.includes(rightComparable)) return 1;
    return null;
  }

  function scoreElement(element, locator, purpose) {
    const loc = compileLocator(locator);
    const mode = loc.match;
    const caseSensitive = loc.caseSensitive === true;
    if (loc.role !== undefined && normalize(element.role).toLowerCase() !== normalize(loc.role).toLowerCase()) return null;
    if (loc.action !== undefined && !hasPattern(element, loc.action)) return null;

    let score = 0;
    let constrained = false;

    if (loc.text !== undefined) {
      constrained = true;
      const fieldScores = [element.name, element.value, element.helpText].map(field => matchesField(field, loc.text, mode, caseSensitive));
      const best = Math.max(-1, ...fieldScores.map(value => value ?? -1));
      if (best < 0) return null;
      score += best;
    }
    const directFields = [
      ['name', element.name],
      ['automationId', element.automationId],
      ['value', element.value],
      ['helpText', element.helpText],
    ];
    for (const [field, actual] of directFields) {
      if (loc[field] === undefined) continue;
      constrained = true;
      const fieldScore = matchesField(actual, loc[field], mode, caseSensitive);
      if (fieldScore === null) return null;
      score += fieldScore;
    }
    if (!constrained) return null;

    let bonus = 0;
    if (purpose === 'fill') {
      if (element.valueWritable || hasPattern(element, 'Value')) bonus += 1.5;
      if (element.disabled) bonus -= 0.25;
    } else if (purpose === 'click') {
      if (hasPattern(element, 'Invoke') || hasPattern(element, 'Toggle') || hasPattern(element, 'SelectionItem')) bonus += 0.5;
      if (element.disabled) bonus -= 0.25;
    } else if (purpose === 'focus') {
      if (element.role === 'Edit' || hasPattern(element, 'Invoke')) bonus += 0.25;
    }
    return score + bonus;
  }

  function resolveLocator(elements, locator, purpose, allowAmbiguous) {
    const loc = compileLocator(locator);
    const candidates = [];
    for (const element of elements) {
      const score = scoreElement(element, locator, purpose);
      if (score !== null && score > 0) candidates.push({ element, score });
    }
    candidates.sort((left, right) => right.score - left.score || left.element.index - right.element.index);
    const listed = candidates.slice(0, 8).map(candidate => ({
      element: candidate.element,
      score: candidate.score,
      summary: elementSummary(candidate.element),
    }));
    if (candidates.length === 0) {
      return { ok: false, code: 'LOCATOR_NOT_FOUND', message: `No element matched ${locatorText(locator)}`, candidates: [] };
    }
    if (typeof loc !== 'string' && loc.nth !== undefined && loc.nth !== null) {
      const selected = candidates[loc.nth];
      if (selected === undefined) {
        return {
          ok: false,
          code: 'LOCATOR_INDEX',
          message: `Locator ${locatorText(locator)} has ${candidates.length} match(es), so nth=${loc.nth} does not exist`,
          candidates: listed,
        };
      }
      return { ok: true, element: selected.element, score: selected.score, candidates: listed };
    }
    const top = candidates[0];
    const tied = candidates.filter(candidate => Math.abs(candidate.score - top.score) < 1e-9);
    if (tied.length > 1 && !allowAmbiguous) {
      return {
        ok: false,
        code: 'LOCATOR_AMBIGUOUS',
        message: `Locator ${locatorText(locator)} matched ${tied.length} equally ranked elements; add role/automationId or nth (0-based)`,
        candidates: listed,
      };
    }
    return { ok: true, element: top.element, score: top.score, candidates: listed, ambiguous: tied.length > 1 };
  }

  function checkBudget() {
    if (now() >= overallDeadline) {
      throw err('BUDGET_EXHAUSTED', `DeepDive exhausted its ${budget} ms workflow budget before starting the next operation`);
    }
  }

  function saveActiveTarget() {
    if (state.activeName === undefined) return;
    const target = state.targets.get(state.activeName);
    if (target === undefined) return;
    target.tree = state.tree;
    target.elements = state.elements;
    target.treeFresh = state.treeFresh;
    target.diffArmed = state.diffArmed;
  }

  async function selectApp(appKey) {
    if (sharedSession?.apps?.has(appKey)) return sharedSession.apps.get(appKey);
    const app = await withNativeTimeout('getApp', () => cua.getApp(appKey), NATIVE_TIMEOUTS.app, true);
    if (sharedSession) {
      if (sharedSession.apps === undefined) sharedSession.apps = new Map();
      sharedSession.apps.set(appKey, app);
    }
    return app;
  }

  async function selectWindow(app, appKey, selector) {
    const cache = sharedSession?.windows;
    const explicitId = selector !== null && typeof selector === 'object' && selector.id !== undefined && selector.title === undefined
      ? String(selector.id)
      : (typeof selector === 'string' && cache?.has(`${appKey}\0${selector}`) ? selector : undefined);
    if (explicitId !== undefined && cache?.has(`${appKey}\0${explicitId}`)) {
      return cache.get(`${appKey}\0${explicitId}`);
    }
    let windows;
    try {
      windows = await withNativeTimeout('getWindows', () => app.getWindows(), NATIVE_TIMEOUTS.windows, false);
    } catch (error) {
      if (error?.ddCode !== undefined) throw error;
      throw err('WINDOW_LIST_FAILED', `Could not list windows: ${error?.message ?? String(error)}`);
    }
    const chosen = chooseWindow(windows, selector);
    const id = String(chosen.windowId);
    const cacheKey = `${appKey}\0${id}`;
    let cached = cache?.get(cacheKey);
    if (cached === undefined) {
      let win;
      try {
        win = await withNativeTimeout('getWindow', () => app.getWindow(chosen.windowId), NATIVE_TIMEOUTS.window, false);
      } catch (error) {
        if (error?.ddCode !== undefined) throw error;
        throw err('WINDOW_SELECTION_FAILED', `Could not get window ${JSON.stringify(id)}: ${error?.message ?? String(error)}`);
      }
      cached = { win, window: { id, title: chosen.title ?? '', bounds: chosen.bounds ?? null } };
      if (sharedSession) {
        if (sharedSession.windows === undefined) sharedSession.windows = new Map();
        sharedSession.windows.set(cacheKey, cached);
      }
    }
    return {
      win: cached.win,
      window: { ...cached.window, title: chosen.title ?? cached.window.title, bounds: chosen.bounds ?? cached.window.bounds },
    };
  }

  async function openTarget(name) {
    const cfg = plan.windows?.[name];
    if (cfg === undefined) {
      const available = ['main', ...Object.keys(plan.windows ?? {})].join(', ');
      throw err('WINDOW_TARGET_UNKNOWN', `Unknown window target ${JSON.stringify(name)}; available: ${available}`);
    }
    const appKey = cfg.app ?? plan.app;
    const selectStarted = now();
    let app;
    try {
      app = await selectApp(appKey);
    } catch (error) {
      if (error?.ddCode !== undefined) throw error;
      throw err('APP_UNAVAILABLE', `Could not select app ${JSON.stringify(appKey)} for window target "${name}": ${error?.message ?? String(error)}`);
    }
    let selected;
    try {
      selected = await selectWindow(app, appKey, cfg.window);
    } catch (error) {
      if (['NATIVE_TIMEOUT', 'WINDOW_LIST_FAILED', 'WINDOW_SELECTION_FAILED'].includes(error?.ddCode)) throw error;
      throw err(error?.ddCode ?? 'WINDOW_ERROR', `Window target "${name}" (${JSON.stringify(appKey)}): ${error?.message ?? String(error)}`);
    }
    state.appSelectMs += now() - selectStarted;
    return { name, appKey, win: selected.win, window: selected.window, tree: '', elements: [], treeFresh: false, diffArmed: false };
  }

  async function useTarget(name) {
    if (state.activeName === name) return;
    saveActiveTarget();
    let target = state.targets.get(name);
    if (target === undefined) {
      target = await openTarget(name);
      state.targets.set(name, target);
    }
    state.activeName = name;
    state.win = target.win;
    state.window = target.window;
    state.tree = target.tree;
    state.elements = target.elements;
    state.treeFresh = target.treeFresh;
    state.diffArmed = target.diffArmed;
  }

  async function readTree(options) {
    checkBudget();
    const opts = options ?? {};
    const limits = opts.limits ?? { maxElements: defaults.maxElements, maxDepth: defaults.maxDepth };
    const readStarted = now();
    let raw;
    try {
      raw = await withNativeTimeout('getAccessibilityTree', () => state.win.getAccessibilityTree({
        maxElements: limits.maxElements,
        maxDepth: limits.maxDepth,
        details: opts.details ?? false,
      }), NATIVE_TIMEOUTS.read, false);
    } catch (error) {
      state.treeFresh = false;
      if (error?.ddCode !== undefined) throw error;
      throw err('READ_FAILED', `Accessibility read failed: ${error?.message ?? String(error)}`);
    }
    const elapsed = now() - readStarted;
    state.readMs += elapsed;
    state.fullReadMs += elapsed;
    state.fullReads += 1;
    state.reads += 1;
    state.diffArmed = false;
    const nextTree = String(raw ?? '');
    if (nextTree !== state.tree) state.elements = parseTree(nextTree);
    state.tree = nextTree;
    state.treeFresh = true;
    return state;
  }

  function classifyWatchText(raw) {
    const text = String(raw ?? '');
    const trimmed = text.trim();
    const tooLarge = 'Diff too large. Showing the current tree instead.';
    if (trimmed.startsWith(tooLarge)) {
      const newline = text.indexOf('\n');
      return { kind: 'full', tree: newline >= 0 ? text.slice(newline + 1) : '' };
    }
    if (trimmed.startsWith('- [')) return { kind: 'full', tree: text };
    if (trimmed === '' || /^No UIA notifications received\.?$/i.test(trimmed)) return { kind: 'none', raw: text };
    return { kind: 'changed', raw: text };
  }

  async function watchRead(options) {
    checkBudget();
    const opts = options ?? {};
    const limits = opts.limits ?? { maxElements: defaults.maxElements, maxDepth: defaults.maxDepth };
    const readStarted = now();
    let raw;
    try {
      raw = await withNativeTimeout('getAccessibilityTree', () => state.win.getAccessibilityTree({
        maxElements: limits.maxElements,
        maxDepth: limits.maxDepth,
        details: opts.details ?? false,
        showDiff: true,
      }), opts.timeoutMs ?? NATIVE_TIMEOUTS.watch, false);
    } catch (error) {
      state.diffArmed = false;
      state.treeFresh = false;
      if (error?.ddCode !== undefined) throw error;
      throw err('READ_FAILED', `Accessibility watch read failed: ${error?.message ?? String(error)}`);
    }
    const elapsed = now() - readStarted;
    state.readMs += elapsed;
    state.reads += 1;
    const parsed = classifyWatchText(raw);
    if (parsed.kind === 'full') {
      state.fullReadMs += elapsed;
      state.fullReads += 1;
      state.diffArmed = true;
      if (parsed.tree !== state.tree) state.elements = parseTree(parsed.tree);
      state.tree = parsed.tree;
      state.treeFresh = true;
      return { kind: 'full', elapsed };
    }
    state.diffReadMs += elapsed;
    state.diffReads += 1;
    state.diffArmed = true;
    if (parsed.kind === 'changed') {
      state.diffChanges += 1;
      return { kind: 'changed', elapsed, raw: parsed.raw };
    }
    state.diffIdle += 1;
    return { kind: 'none', elapsed };
  }

  async function locate(locator, purpose, timeoutMs) {
    const limit = timeoutMs ?? defaults.locateTimeoutMs;
    const deadline = Math.min(now() + limit, overallDeadline);
    let delay = defaults.pollMs;
    let attempt = 0;
    let last;
    while (true) {
      checkBudget();
      if (!state.treeFresh) {
        const widened = attempt >= 2 && (defaults.maxElements < wideLimits.maxElements || defaults.maxDepth < wideLimits.maxDepth);
        await readTree({ limits: widened ? wideLimits : undefined });
      }
      last = resolveLocator(state.elements, locator, purpose, false);
      if (last.ok) return last.element;
      if (last.code === 'LOCATOR_AMBIGUOUS' || last.code === 'LOCATOR_INDEX') break;
      if (now() >= deadline) break;
      await sleep(Math.min(delay, Math.max(10, deadline - now())));
      delay = Math.min(200, Math.round(delay * 1.5));
      state.treeFresh = false;
      attempt += 1;
    }
    const needsDisambiguation = last.code === 'LOCATOR_AMBIGUOUS' || last.code === 'LOCATOR_INDEX';
    let visionNote = '';
    if (!needsDisambiguation && purpose === 'click' && plan.vision !== 'off' && plan.visionBridge !== undefined) {
      try {
        const visual = await visionLocate(locator);
        if (visual.ok) return visual.element;
        if (visual.ambiguous) {
          throw err('LOCATOR_AMBIGUOUS', `${last.message} in the accessibility tree; OCR found ${visual.candidates.length} equally ranked visual matches, add nth or a more specific locator`, {
            candidates: visual.candidates,
          });
        }
        visionNote = `; visual fallback: ${visual.reason}`;
      } catch (error) {
        if (['LOCATOR_AMBIGUOUS', 'NATIVE_TIMEOUT', 'BUDGET_EXHAUSTED'].includes(error?.ddCode)) throw error;
        visionNote = `; visual fallback failed: ${clip(error?.message ?? String(error), 280)}`;
      }
    }
    throw err(last.code, `${last.message}${needsDisambiguation ? '' : ` within ${limit} ms`}${visionNote}`, {
      candidates: last.candidates.map(candidate => candidate.summary),
      locator,
    });
  }

  function levenshtein(left, right) {
    const a = Array.from(left);
    const b = Array.from(right);
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(
          previous[j] + 1,
          current[j - 1] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }
      previous = current;
    }
    return previous[b.length];
  }

  function ocrQuery(locator) {
    if (typeof locator === 'string') return { text: locator, match: 'contains', caseSensitive: false };
    if (locator.action !== undefined) return null;
    const text = locator.name ?? locator.text;
    if (text === undefined) return null;
    return {
      text,
      match: locator.match ?? 'contains',
      caseSensitive: locator.caseSensitive === true,
      ...(locator.nth === undefined ? {} : { nth: locator.nth }),
    };
  }

  function ocrScore(text, query) {
    const direct = matchesField(text, query.text, query.match, query.caseSensitive);
    if (direct !== null) return direct;
    if (query.match === 'regex') return null;
    const left = normalize(text);
    const right = normalize(query.text);
    if (left === '' || right === '') return null;
    const leftCmp = query.caseSensitive ? left : left.toLowerCase();
    const rightCmp = query.caseSensitive ? right : right.toLowerCase();
    const shorter = Math.min(Array.from(leftCmp).length, Array.from(rightCmp).length);
    const maxDistance = shorter <= 2 ? 0 : shorter <= 8 ? 1 : 2;
    if (maxDistance > 0 && levenshtein(leftCmp, rightCmp) <= maxDistance) return 1.5;
    return null;
  }

  async function visionLocate(locator) {
    const query = ocrQuery(locator);
    if (query === null) return { ok: false, reason: 'locator has no name/text usable for OCR' };
    checkBudget();
    const shotStarted = now();
    let image;
    try {
      image = await withNativeTimeout('getScreenshot', () => state.win.getScreenshot(), NATIVE_TIMEOUTS.screenshot, false);
    } catch (error) {
      if (error?.ddCode !== undefined) throw error;
      throw err('VISION_FAILED', `could not capture a screenshot: ${error?.message ?? String(error)}`);
    }
    if (now() >= overallDeadline) throw err('BUDGET_EXHAUSTED', `DeepDive exhausted its ${budget} ms workflow budget before the OCR request`);
    const ocrTimeoutMs = Math.max(1, Math.min(11000, overallDeadline - now()));
    let response;
    try {
      response = await fetch(`${plan.visionBridge.url}/vision/ocr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-deepdive-bridge': plan.visionBridge.token },
        body: JSON.stringify({ path: image.path }),
        signal: AbortSignal.timeout(ocrTimeoutMs),
      });
    } catch (error) {
      state.visionMs += now() - shotStarted;
      if (now() >= overallDeadline) throw err('BUDGET_EXHAUSTED', `DeepDive exhausted its ${budget} ms workflow budget during OCR`, { visionTimeoutMs: ocrTimeoutMs });
      throw err('VISION_FAILED', `OCR bridge request failed: ${error?.message ?? String(error)}`);
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw err('VISION_FAILED', `OCR bridge returned non-JSON output (HTTP ${response.status})`);
    }
    state.visionMs += now() - shotStarted;
    if (!response.ok || payload?.ok !== true) {
      throw err('VISION_FAILED', payload?.error?.message ?? `OCR bridge returned HTTP ${response.status}`);
    }
    state.visionCalls += 1;
    const lines = Array.isArray(payload.lines) ? payload.lines : [];
    const candidates = [];
    for (const line of lines) {
      const rawWords = Array.isArray(line.words) && line.words.length > 0
        ? line.words
        : [{ text: line.text, x: line.x, y: line.y, width: line.width, height: line.height }];
      const words = rawWords
        .filter(word => word && typeof word.text === 'string' && word.text.trim() !== '' && typeof word.x === 'number')
        .map(word => ({ text: word.text, x: word.x, y: word.y, width: word.width, height: word.height }));
      for (let start = 0; start < words.length; start++) {
        let joined = '';
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let totalChars = 0;
        for (let end = start; end < words.length && end < start + 6; end++) {
          const word = words[end];
          if (end > start) {
            const gap = word.x - (words[end - 1].x + words[end - 1].width);
            if (gap > Math.max(45, (words[end - 1].height ?? 14) * 3.5)) break;
          }
          joined += `${joined === '' ? '' : ' '}${word.text}`;
          totalChars += word.text.length + (end > start ? 1 : 0);
          if (totalChars > query.text.length + 24 && end > start) break;
          minX = Math.min(minX, word.x);
          minY = Math.min(minY, word.y);
          maxX = Math.max(maxX, word.x + word.width);
          maxY = Math.max(maxY, word.y + word.height);
          const score = ocrScore(joined, query);
          if (score !== null) {
            candidates.push({
              text: joined,
              x: minX, y: minY, width: maxX - minX, height: maxY - minY,
              score, order: candidates.length,
            });
          }
        }
      }
    }
    candidates.sort((left, right) => right.score - left.score || left.order - right.order);
    const unique = [];
    for (const candidate of candidates) {
      if (!unique.some(existing => Math.abs(existing.x - candidate.x) < 3 && Math.abs(existing.y - candidate.y) < 3 && existing.text === candidate.text)) unique.push(candidate);
    }
    if (unique.length === 0) {
      return { ok: false, reason: `OCR read ${lines.length} line(s) but found no match for ${JSON.stringify(clip(query.text, 80))}` };
    }
    const listed = unique.slice(0, 8).map(candidate =>
      `OCR ${JSON.stringify(clip(candidate.text, 64))} @ (${Math.round(candidate.x + candidate.width / 2)},${Math.round(candidate.y + candidate.height / 2)})`);
    let selected;
    if (query.nth !== undefined) {
      selected = unique[query.nth];
      if (selected === undefined) {
        return { ok: false, reason: `OCR found ${unique.length} match(es), so nth=${query.nth} does not exist`, ambiguous: true, candidates: listed };
      }
    } else {
      const top = unique[0];
      const tied = unique.filter(candidate => Math.abs(candidate.score - top.score) < 1e-9);
      if (tied.length > 1) return { ok: false, ambiguous: true, candidates: listed, reason: 'OCR matches are ambiguous' };
      selected = top;
    }
    const center = {
      x: Math.round(selected.x + selected.width / 2),
      y: Math.round(selected.y + selected.height / 2),
    };
    state.visionHits += 1;
    return {
      ok: true,
      element: {
        index: -1,
        id: `ocr:${center.x},${center.y}`,
        role: 'OCR',
        name: selected.text,
        value: undefined,
        automationId: undefined,
        helpText: undefined,
        patterns: [],
        bounds: { x: selected.x, y: selected.y, width: selected.width, height: selected.height },
        disabled: false,
        focused: false,
        selected: false,
        expanded: undefined,
        valueWritable: false,
        indent: 0,
        line: `OCR ${JSON.stringify(selected.text)} @ (${center.x},${center.y})`,
        raw: '',
        virtual: true,
        center,
      },
    };
  }

  function waitConditionSummary(condition) {
    const parts = [];
    if (condition.text !== undefined) parts.push(`${condition.absent ? 'without ' : ''}text ${JSON.stringify(clip(condition.text, 70))}`);
    if (condition.regex !== undefined) parts.push(`${condition.absent ? 'without ' : ''}regex /${clip(condition.regex, 70)}/`);
    if (condition.target !== undefined) parts.push(`target ${locatorText(condition.target)}`);
    if (condition.targetGone !== undefined) parts.push(`no target ${locatorText(condition.targetGone)}`);
    if (condition.stableMs !== undefined) parts.push(`tree stable for ${condition.stableMs} ms`);
    return parts.join(' + ');
  }

  function evaluateCondition(condition) {
    const checks = [];
    const caseSensitive = condition.caseSensitive === true;
    if (condition.text !== undefined) {
      const present = condition.caseSensitive === true
        ? state.tree.includes(condition.text)
        : state.tree.toLowerCase().includes(condition.text.toLowerCase());
      const good = condition.absent === true ? !present : present;
      checks.push({ good, label: `${condition.absent ? 'absence' : 'presence'} of text ${JSON.stringify(clip(condition.text, 70))}` });
    }
    if (condition.regex !== undefined) {
      let regex;
      try {
        regex = new RegExp(condition.regex, caseSensitive ? '' : 'i');
      } catch (error) {
        throw err('INVALID_PATTERN', `Invalid wait regular expression: ${error.message}`);
      }
      const present = regex.test(state.tree);
      const good = condition.absent === true ? !present : present;
      checks.push({ good, label: `${condition.absent ? 'absence' : 'presence'} of regex /${clip(condition.regex, 70)}/` });
    }
    if (condition.target !== undefined) {
      const resolved = resolveLocator(state.elements, condition.target, 'any', true);
      checks.push({ good: resolved.ok, label: `target ${locatorText(condition.target)}`, candidates: resolved.candidates });
    }
    if (condition.targetGone !== undefined) {
      const resolved = resolveLocator(state.elements, condition.targetGone, 'any', true);
      checks.push({ good: !resolved.ok, label: `absence of target ${locatorText(condition.targetGone)}`, candidates: resolved.candidates });
    }
    return checks;
  }

  async function waitForPoll(until, timeoutMs, intervalMs, mode) {
    const waitStarted = now();
    const readMsBeforeWait = state.readMs;
    const deadline = Math.min(waitStarted + timeoutMs, overallDeadline);
    let delay = intervalMs ?? defaults.pollMs;
    let lastTree;
    let stableSince = waitStarted;
    let previousReason = '';
    let lastCandidates = [];
    while (true) {
      await readTree();
      const at = now();
      if (state.tree !== lastTree) {
        lastTree = state.tree;
        stableSince = at;
      }
      const checks = evaluateCondition(until);
      const failed = checks.find(check => !check.good);
      if (failed !== undefined) lastCandidates = failed.candidates?.map(candidate => candidate.summary) ?? [];
      const stableGood = until.stableMs === undefined || (at - stableSince) >= until.stableMs;
      if (failed === undefined && stableGood) {
        const elapsed = at - waitStarted;
        // Reads made while polling are already counted in readMs; only the
        // idle/backoff gaps belong to waitMs.
        state.waitMs += Math.max(0, elapsed - (state.readMs - readMsBeforeWait));
        state.waits += 1;
        return { ms: elapsed, summary: waitConditionSummary(until), waitMode: 'poll', diffProbes: 0 };
      }
      previousReason = failed !== undefined
        ? `condition not met: ${failed.label}`
        : `tree has not stayed unchanged for ${until.stableMs} ms`;
      if (at >= deadline) {
        const prefix = mode === 'expect' ? 'Expectation failed' : `Timed out after ${timeoutMs} ms`;
        throw err(mode === 'expect' ? 'EXPECTATION_FAILED' : 'WAIT_TIMEOUT', `${prefix}: ${waitConditionSummary(until)} (${previousReason})`, {
          candidates: lastCandidates.length > 0 ? lastCandidates : outline(state.elements, 8),
          remaining: timeoutMs,
        });
      }
      const pause = Math.min(delay, Math.max(10, deadline - at));
      await sleep(pause);
      if (intervalMs !== undefined) delay = intervalMs;
      else if (until.stableMs !== undefined) delay = Math.min(delay, Math.max(25, Math.floor(until.stableMs / 4)));
      else delay = Math.min(160, Math.round(delay * 1.5));
    }
  }

  async function waitForEvents(until, timeoutMs, intervalMs, mode) {
    const waitStarted = now();
    const readMsBeforeWait = state.readMs;
    const deadline = Math.min(waitStarted + timeoutMs, overallDeadline);
    let lastSnapshot = state.treeFresh ? state.tree : undefined;
    let stableSince = waitStarted;
    let previousReason = '';
    let lastCandidates = [];
    let diffProbes = 0;
    let needsEvaluation = true;
    let repeatedFullReads = 0;

    const timeout = () => {
      const prefix = mode === 'expect' ? 'Expectation failed' : `Timed out after ${timeoutMs} ms`;
      throw err(mode === 'expect' ? 'EXPECTATION_FAILED' : 'WAIT_TIMEOUT', `${prefix}: ${waitConditionSummary(until)} (${previousReason})`, {
        candidates: lastCandidates.length > 0 ? lastCandidates : outline(state.elements, 8),
        remaining: timeoutMs,
      });
    };

    while (true) {
      if (!state.treeFresh) {
        if (!state.diffArmed) {
          // Starting from a disarmed listener (the common case after an
          // action), one showDiff read both returns the full observed tree
          // and opens the change subscription. Do not spend a separate full
          // read first.
          const loaded = await watchRead({ details: false, timeoutMs: Math.max(1, Math.min(NATIVE_TIMEOUTS.watch, deadline - now())) });
          if (loaded.kind === 'full') {
            needsEvaluation = true;
          } else {
            // A provider can still return a notification here despite the
            // disarmed bookkeeping. Resynchronise with a full snapshot.
            await readTree();
            needsEvaluation = true;
          }
        } else {
          // A mutation left a stale tree while the listener stayed armed;
          // read a trustworthy full snapshot before evaluating.
          await readTree();
          needsEvaluation = true;
        }
      }
      if (needsEvaluation) {
        const at = now();
        if (state.tree !== lastSnapshot) {
          lastSnapshot = state.tree;
          stableSince = at;
        }
        const checks = evaluateCondition(until);
        const failed = checks.find(check => !check.good);
        if (failed !== undefined) lastCandidates = failed.candidates?.map(candidate => candidate.summary) ?? [];
        const stableGood = until.stableMs === undefined || (at - stableSince) >= until.stableMs;
        if (failed === undefined && stableGood) {
          const elapsed = at - waitStarted;
          state.waitMs += Math.max(0, elapsed - (state.readMs - readMsBeforeWait));
          state.waits += 1;
          state.eventWaits += 1;
          return { ms: elapsed, summary: waitConditionSummary(until), waitMode: 'events', diffProbes };
        }
        previousReason = failed !== undefined
          ? `condition not met: ${failed.label}`
          : `tree has not stayed unchanged for ${until.stableMs} ms`;
        if (at >= deadline) timeout();
        needsEvaluation = false;
      }

      const watched = await watchRead({ details: false, timeoutMs: Math.max(1, Math.min(NATIVE_TIMEOUTS.watch, deadline - now())) });
      if (watched.kind === 'full') {
        needsEvaluation = state.tree !== lastSnapshot;
        if (!needsEvaluation) {
          repeatedFullReads += 1;
          if (repeatedFullReads >= 2) {
            // The provider keeps returning complete trees for showDiff probes
            // (unsupported notifications, or every diff exceeded the limit).
            // Fall back to ordinary bounded polling for the remaining time.
            const remaining = deadline - now();
            if (remaining <= 0) timeout();
            const polled = await waitForPoll(until, remaining, intervalMs, mode);
            return { ms: now() - waitStarted, summary: polled.summary, waitMode: 'poll-fallback', diffProbes };
          }
          if (now() >= deadline) timeout();
        } else {
          repeatedFullReads = 0;
        }
        continue;
      }
      repeatedFullReads = 0;
      diffProbes += 1;
      if (watched.kind === 'changed') {
        // A notification is a change hint, not a complete tree. Confirm with
        // one full read and evaluate against that trustworthy snapshot.
        await readTree();
        needsEvaluation = true;
        continue;
      }
      // No notification in this interval. Native providers already wait for
      // notifications; tiny mocks/providers that return immediately still
      // yield briefly to avoid a hot spin loop.
      if (watched.elapsed < 15) await sleep(15 - watched.elapsed);
      if (until.stableMs !== undefined && (now() - stableSince) >= until.stableMs) {
        await readTree();
        needsEvaluation = true;
        continue;
      }
      if (now() >= deadline) timeout();
      needsEvaluation = false;
    }
  }

  async function waitFor(until, timeoutMs, intervalMs, mode, step) {
    const preference = step?.waitMode ?? plan.waitMode ?? 'auto';
    // Auto keeps the measured-fast full-poll path. Event notifications are an
    // explicit opt-in until a provider shows a latency win for showDiff probes.
    const events = preference === 'events';
    if (!events || timeoutMs <= 0) return waitForPoll(until, timeoutMs, intervalMs, mode);
    return waitForEvents(until, timeoutMs, intervalMs, mode);
  }

  function invalidate() {
    state.treeFresh = false;
    // Evidence captured before a mutation must never be projected as the
    // workflow's final observation.
    state.lastObservation = undefined;
  }

  function dispatchOk(result, label) {
    if (result !== null && typeof result === 'object' && result.dispatched === false) {
      throw err('NOT_DISPATCHED', `${label} reported dispatched=false`);
    }
    return result;
  }

  function actionOpts(step) {
    const options = {};
    if (step.button !== undefined) options.mouseButton = step.button;
    if (step.count !== undefined) options.clickCount = step.count;
    if (step.modifiers !== undefined) options.modifiers = step.modifiers;
    if (step.holdMs !== undefined) options.holdMs = step.holdMs;
    if (step.useSystemInput !== undefined) options.useSystemInput = step.useSystemInput;
    return options;
  }

  async function doClick(step) {
    const element = await locate(step.target, 'click');
    if (element.disabled) {
      throw err('ELEMENT_DISABLED', `Target ${elementSummary(element)} is disabled; refusing to click it`);
    }
    const mode = step.mode ?? 'auto';
    // Explicit neutral defaults (left, single, no hold, background input) do
    // not opt out of UIA Invoke. Only genuinely pointer-specific intent does.
    const pointerRequested = step.useSystemInput === true
      || (step.button !== undefined && step.button !== 'left')
      || (step.count !== undefined && step.count > 1)
      || (step.holdMs !== undefined && step.holdMs > 0)
      || (step.modifiers !== undefined && step.modifiers.length > 0);
    const canInvoke = hasPattern(element, 'Invoke');
    let result;
    let via;
    if (element.virtual === true) {
      if (step.action !== undefined || mode === 'invoke') {
        throw err('VISION_INVOKE_UNSUPPORTED', 'A visual OCR fallback target can only be pointer-clicked, not invoked through a UIA pattern');
      }
      result = await timedNative('click', () => state.win.click([element.center.x, element.center.y], actionOpts(step)));
      via = 'vision-click';
    } else if (step.action !== undefined) {
      const dot = step.action.indexOf('.');
      const shortAction = dot > 0 ? step.action.slice(0, dot) : step.action;
      const map = { Expand: 'ExpandCollapse', Collapse: 'ExpandCollapse', Select: 'SelectionItem', SetValue: 'Value' };
      const requiredPattern = map[shortAction] ?? shortAction;
      if (!hasPattern(element, requiredPattern)) {
        throw err('ACTION_UNSUPPORTED', `Target ${elementSummary(element)} does not advertise ${step.action}`);
      }
      result = await timedNative('performAction', () => state.win.performAction(element.id, step.action, step.argument));
      via = `performAction(${step.action})`;
    } else if (mode === 'invoke' || (mode === 'auto' && canInvoke && !pointerRequested)) {
      if (!canInvoke) {
        throw err('ACTION_UNSUPPORTED', `Target ${elementSummary(element)} does not advertise Invoke; use mode:"pointer" or another op`);
      }
      result = await timedNative('invoke', () => state.win.invoke(element.id));
      via = 'invoke';
    } else {
      result = await timedNative('click', () => state.win.click(element.id, actionOpts(step)));
      via = 'click';
    }
    dispatchOk(result, via);
    state.actions += 1;
    invalidate();
    const targetSummary = element.virtual === true
      ? `${elementSummary(element)} @ (${element.center.x},${element.center.y})`
      : elementSummary(element);
    return { detail: `${via} → ${targetSummary}`, via, element: targetSummary };
  }

  function canSetValue(element) {
    return !element.disabled && element.valueWritable && hasPattern(element, 'Value');
  }

  function equivalentValue(actual, expected) {
    const left = String(actual ?? '').replace(/\r\n/g, '\n');
    const right = String(expected ?? '').replace(/\r\n/g, '\n');
    return left === right || (left === '\uFFFC' && right === '');
  }

  function verificationLocator(element) {
    if (element.automationId) return { automationId: element.automationId, role: element.role, match: 'exact' };
    if (element.name) return { name: element.name, role: element.role, match: 'exact' };
    if (element.role === 'Edit') return { role: 'Edit' };
    return null;
  }

  async function verifyValue(element, text, timeoutMs) {
    const locator = verificationLocator(element);
    if (locator === null) return { status: 'unknown' };
    const deadline = Math.min(now() + timeoutMs, overallDeadline);
    let delay = Math.max(25, Math.min(defaults.pollMs, 60));
    let last = 'not observed';
    while (true) {
      await readTree();
      const resolved = resolveLocator(state.elements, locator, 'fill', true);
      if (!resolved.ok) {
        return { status: 'gone', detail: 'the field could not be found again' };
      }
      if (resolved.ambiguous) {
        return { status: 'unknown', detail: 'the field locator is no longer unique' };
      }
      if (equivalentValue(resolved.element.value, text)) return { status: 'match', element: resolved.element };
      last = `observed value ${JSON.stringify(clip(normalize(resolved.element.value), 60))}`;
      if (now() >= deadline) break;
      await sleep(Math.min(delay, Math.max(10, deadline - now())));
      delay = Math.min(120, Math.round(delay * 1.5));
    }
    return { status: 'mismatch', detail: last };
  }

  async function finishFill(step, detail, via, label) {
    let advanceNote = '';
    if (step.advance !== undefined && step.advance !== 'none') {
      const key = step.advance === 'enter' ? 'Enter' : 'Tab';
      const modifiers = step.advance === 'shift+tab' ? ['shift'] : [];
      const pressed = await timedNative('pressKey', () => state.win.pressKey(key, modifiers));
      dispatchOk(pressed, 'advance pressKey');
      state.actions += 1;
      invalidate();
      advanceNote = ` → advance ${step.advance}`;
    }
    return { detail: `${detail}${advanceNote}`, via, element: label };
  }

  async function doFill(step) {
    let element = await locate(step.target, 'fill');
    if (element.disabled) throw err('ELEMENT_DISABLED', `Target ${elementSummary(element)} is disabled; refusing to fill it`);
    const method = step.method ?? 'auto';
    const verify = step.verify !== false;
    const label = elementSummary(element);
    let via;
    let fallbackNote;
    // A field that already owns keyboard focus can be replaced with Ctrl+A +
    // type/paste without a 400–500 ms click or setValue round trip. This is the
    // common fast path after Tab or after typing into a control.
    let focusAlready = element.focused === true;
    const fastFocusedTyping = method === 'auto' && focusAlready && (element.role === 'Edit' || canSetValue(element));

    if (!fastFocusedTyping && (method === 'set' || method === 'auto')) {
      if (!canSetValue(element)) {
        if (method === 'set') {
          throw err('VALUE_UNSUPPORTED', `Target ${label} does not advertise a writable Value pattern; use method:"type" or "paste"`);
        }
      } else {
        const result = await timedNative('setValue', () => state.win.setValue(element.id, step.text));
        dispatchOk(result, 'setValue');
        state.actions += 1;
        invalidate();
        via = 'setValue';
        if (method === 'set') {
          if (!verify) {
            return await finishFill(step, `setValue ${label} ← ${JSON.stringify(clip(step.text, 70))} (unverified)`, via, label);
          }
          const checked = await verifyValue(element, step.text, Math.min(600, Math.max(150, defaults.locateTimeoutMs - 500)));
          if (checked.status === 'match') {
            return await finishFill(step, `setValue ${label} ← ${JSON.stringify(clip(step.text, 70))} (verified)`, via, label);
          }
          throw err('FILL_UNVERIFIED', `setValue was dispatched to ${label} but the value could not be verified (${checked.detail ?? checked.status}); set verify:false only for a control that masks or transforms its value if you accept an unverified dispatch`, {
            candidates: outline(state.elements, 8),
          });
        }
        if (verify) {
          const checked = await verifyValue(element, step.text, Math.min(600, Math.max(150, defaults.locateTimeoutMs - 500)));
          if (checked.status === 'match') {
            return await finishFill(step, `setValue ${label} ← ${JSON.stringify(clip(step.text, 70))} (verified)`, via, label);
          }
          if (checked.status === 'gone') {
            throw err('FILL_UNVERIFIED', `setValue was dispatched to ${label} but the field left the tree before its value could be verified; set verify:false only if this control is expected to navigate or transform its value`, {
              candidates: outline(state.elements, 8),
            });
          }
          fallbackNote = checked.status === 'unknown'
            ? 'value could not be re-identified for verification'
            : `setValue did not stick (${checked.detail ?? 'value mismatch'})`;
          invalidate();
        } else {
          return await finishFill(step, `setValue ${label} ← ${JSON.stringify(clip(step.text, 70))} (unverified)`, via, label);
        }
      }
    }

    if (fallbackNote !== undefined) {
      try {
        element = await locate(step.target, 'fill', Math.min(650, defaults.locateTimeoutMs));
      } catch (error) {
        throw err('FILL_UNVERIFIED', `${fallbackNote}; the target also could not be found again for a typing fallback (${error.message})`);
      }
      focusAlready = element.focused === true;
    }

    if (!focusAlready) {
      const focusResult = await timedNative('click', () => state.win.click(element.id));
      dispatchOk(focusResult, 'focus click');
      state.actions += 1;
    }
    await timedNative('pressKey', () => state.win.pressKey('a', ['ctrl']));
    let typedVia;
    if (step.text.length === 0) {
      await timedNative('pressKey', () => state.win.pressKey('Backspace'));
      typedVia = 'clear';
    } else if (method === 'paste' || (method === 'auto' && (step.text.length > 80 || /[\r\n\t]/.test(step.text)))) {
      await timedNative('paste', () => state.win.paste(step.text));
      typedVia = 'paste';
    } else {
      await timedNative('typeText', () => state.win.typeText(step.text));
      typedVia = 'typeText';
    }
    invalidate();
    const prefix = fallbackNote === undefined ? '' : `${fallbackNote}; `;
    via = fastFocusedTyping
      ? `focused+${typedVia}`
      : fallbackNote === undefined
        ? `${focusAlready ? 'focused' : 'click'}+${typedVia}`
        : `setValue fallback: ${focusAlready ? 'focused' : 'click'}+${typedVia}`;
    const routeNote = fastFocusedTyping ? 'focused ' : '';
    let verificationNote;
    if (verify) {
      const checked = await verifyValue(element, step.text, Math.min(1000, Math.max(300, defaults.locateTimeoutMs - 300)));
      if (checked.status !== 'match') {
        throw err('FILL_UNVERIFIED', `${prefix}typing via ${typedVia} was dispatched but the value could not be verified (${checked.detail ?? checked.status}); set verify:false only for a control that masks or transforms its value if you accept an unverified dispatch`, {
          candidates: outline(state.elements, 8),
        });
      }
      verificationNote = ' (verified)';
    } else {
      verificationNote = ' (unverified)';
    }
    return await finishFill(step, `${prefix}${routeNote}${typedVia} ${label} ← ${JSON.stringify(clip(step.text, 70))}${verificationNote}`, via, label);
  }

  async function doPress(step) {
    const chords = step.keys !== undefined
      ? step.keys.map(chord => ({
          key: chord.key,
          modifiers: chord.modifiers ?? [],
          repeat: chord.repeat ?? 1,
        }))
      : [{ key: step.key, modifiers: step.modifiers ?? [], repeat: step.repeat ?? 1 }];
    const totalPresses = chords.reduce((sum, chord) => sum + chord.repeat, 0);
    const modifierName = modifier => ({
      ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win',
    }[String(modifier).toLowerCase()] ?? String(modifier));
    const chordText = chord => {
      const prefix = chord.modifiers.length > 0 ? `${chord.modifiers.map(modifierName).join('+')}+` : '';
      return `${prefix}${typeof chord.key === 'string' && chord.key.length === 1 ? chord.key.toUpperCase() : chord.key}${chord.repeat > 1 ? ` ×${chord.repeat}` : ''}`;
    };
    const macroLabel = chords.map(chordText).join(', ');
    let focusNote = '';
    let focusPrefix = '';
    let alreadyFocused = false;

    if (step.target !== undefined) {
      const element = await locate(step.target, 'focus');
      if (element.disabled) throw err('ELEMENT_DISABLED', `Focus target ${elementSummary(element)} is disabled`);
      alreadyFocused = element.focused === true;
      if (!alreadyFocused) {
        const clicked = await timedNative('click', () => state.win.click(element.id));
        dispatchOk(clicked, 'focus click');
        state.actions += 1;
        invalidate();
      }
      focusNote = `${alreadyFocused ? 'already focused' : 'focus'} ${elementSummary(element)}, `;
      focusPrefix = alreadyFocused ? 'focused+' : 'focus+';
    }

    for (const chord of chords) {
      for (let index = 0; index < chord.repeat; index++) {
        const pressed = await timedNative('pressKey', () => state.win.pressKey(chord.key, chord.modifiers));
        dispatchOk(pressed, chordText(chord));
        state.actions += 1;
      }
    }
    invalidate();
    if (totalPresses === 1) {
      const only = chords[0];
      const oldStyle = `pressKey ${JSON.stringify(only.key)}${only.modifiers.length ? ` + [${only.modifiers.join(', ')}]` : ''}`;
      return {
        detail: `${focusNote}${oldStyle}`,
        via: `${focusPrefix}pressKey`,
      };
    }
    return {
      detail: `${focusNote}keyboard macro [${macroLabel}]`,
      via: `${focusPrefix}keyboard-macro`,
    };
  }

  async function doScroll(step) {
    if (!state.treeFresh) await readTree();
    const lines = step.lines ?? 3;
    const delta = step.direction === 'up' ? { x: 0, y: lines }
      : step.direction === 'down' ? { x: 0, y: -lines }
        : step.direction === 'left' ? { x: lines, y: 0 }
          : { x: -lines, y: 0 };
    const result = await timedNative('scroll', () => state.win.scroll({ x: 500, y: 500, normalized: true, deltaLinesX: delta.x, deltaLinesY: delta.y }));
    dispatchOk(result, 'scroll');
    state.actions += 1;
    invalidate();
    return { detail: `scroll ${step.direction} ${lines} line(s) at window center`, via: 'scroll' };
  }

  async function doScreenshot(step) {
    const shotStarted = now();
    const image = await timedNative('screenshot', () => state.win.getScreenshot(), false);
    const shotElapsed = now() - shotStarted;
    state.screenshotMs += shotElapsed;
    state.screenshots += 1;
    if (step.show !== false) images.push(image);
    const width = image && typeof image.width === 'number' ? image.width : '?';
    const height = image && typeof image.height === 'number' ? image.height : '?';
    return { detail: `screenshot ${width}×${height}${step.show === false ? ' (not attached)' : ''}`, via: 'screenshot' };
  }

  async function doObserve(step) {
    const readStarted = now();
    await readTree({
      details: step.details ?? false,
      limits: {
        maxElements: step.maxElements ?? defaults.maxElements,
        maxDepth: step.maxDepth ?? defaults.maxDepth,
      },
    });
    const elapsed = now() - readStarted;
    if (step.show === true) {
      const limit = step.limit ?? 25;
      const rawLimit = Math.max(30, limit);
      let lines;
      let omitted = 0;
      if (step.include !== undefined) {
        let regex;
        try {
          regex = new RegExp(step.include, 'i');
        } catch (error) {
          throw err('INVALID_PATTERN', `Invalid observe include regular expression: ${error.message}`);
        }
        const matched = state.tree.split('\n').filter(line => line.trim() !== '' && regex.test(line));
        omitted = Math.max(0, matched.length - limit);
        lines = matched.slice(0, limit).map(line => clip(line.trim().replace(/^-\s+/, ''), 280));
      } else {
        const all = state.tree.split('\n').filter(line => line.trim() !== '');
        if (all.length <= Math.max(40, rawLimit)) {
          lines = all.slice(0, rawLimit).map(line => clip(line.trim().replace(/^-\s+/, ''), 280));
          omitted = Math.max(0, all.length - rawLimit);
        } else {
          const actionable = state.elements.filter(element => element.patterns.some(pattern =>
            ['Invoke', 'Value', 'Toggle', 'SelectionItem', 'ExpandCollapse', 'Scroll'].includes(pattern))
            || (element.name && !['Other', 'Group', 'Pane', 'Custom'].includes(element.role)));
          omitted = Math.max(0, actionable.length - limit);
          lines = actionable.slice(0, limit).map(elementSummary);
        }
      }
      state.lastObservation = {
        step: state.stepNo,
        windowTitle: state.window.title ?? '',
        nodeCount: state.elements.length,
        lines,
        omitted,
      };
    }
    return { detail: `observed ${state.elements.length} element(s) in ${elapsed} ms`, via: 'observe' };
  }

  async function runStep(step) {
    switch (step.op) {
      case 'click': return doClick(step);
      case 'fill': return doFill(step);
      case 'press': return doPress(step);
      case 'scroll': return doScroll(step);
      case 'screenshot': return doScreenshot(step);
      case 'observe': return doObserve(step);
      case 'wait': {
        const timeoutMs = step.timeoutMs ?? 4000;
        const result = await waitFor(step.until, timeoutMs, step.intervalMs, 'wait', step);
        const watchNote = result.waitMode === 'events' ? ` (event-driven, ${result.diffProbes} diff probe(s))` : '';
        return { detail: `satisfied: ${result.summary}${watchNote}`, via: 'wait' };
      }
      case 'expect': {
        const timeoutMs = step.timeoutMs ?? 0;
        const result = await waitFor(step.until, timeoutMs, step.intervalMs, 'expect', step);
        const watchNote = result.waitMode === 'events' ? ` (event-driven, ${result.diffProbes} diff probe(s))` : '';
        return { detail: `confirmed: ${result.summary}${watchNote}`, via: 'expect' };
      }
      default:
        throw err('UNKNOWN_OP', `Unsupported step op ${JSON.stringify(step.op)}`);
    }
  }

  function chooseWindow(windows, selector) {
    if (!Array.isArray(windows) || windows.length === 0) {
      throw err('NO_WINDOWS', `Application ${JSON.stringify(plan.app)} has no open windows. Open the app window first, or use cua_run_code directly to launch/inspect it.`);
    }
    const describe = window => `"${clip(window.title || '(untitled)', 70)}" [${window.windowId}]${window.isOnScreen ? '' : ' (off-screen)'}`;
    if (selector === undefined || selector === null) {
      const visible = windows.filter(window => window.isOnScreen === true && typeof window.title === 'string' && window.title.trim() !== '');
      if (visible.length === 1) return visible[0];
      if (visible.length === 0 && windows.length === 1) return windows[0];
      const options = (visible.length > 0 ? visible : windows).slice(0, 6).map(describe).join('; ');
      throw err('WINDOW_AMBIGUOUS', `Application has ${visible.length > 1 ? visible.length : windows.length} candidate windows; pass the top-level window selector (exact windowId or a literal title substring). Windows: ${options}`);
    }
    if (typeof selector === 'string') {
      const byId = windows.find(window => String(window.windowId) === selector);
      if (byId !== undefined) return byId;
      const needle = normalize(selector).toLowerCase();
      const matches = windows.filter(window => normalize(window.title).toLowerCase().includes(needle));
      if (matches.length === 1) return matches[0];
      const options = (matches.length > 0 ? matches : windows).slice(0, 6).map(describe).join('; ');
      throw err('WINDOW_NOT_FOUND', `${matches.length === 0 ? 'No window matched' : 'Window selector is ambiguous:'} ${JSON.stringify(selector)}. Windows: ${options}`);
    }
    let matches = windows;
    if (selector.id !== undefined) matches = matches.filter(window => String(window.windowId) === selector.id);
    if (selector.title !== undefined) {
      const needle = normalize(selector.title).toLowerCase();
      matches = matches.filter(window => normalize(window.title).toLowerCase().includes(needle));
    }
    if (matches.length === 1) return matches[0];
    const options = (matches.length > 0 ? matches : windows).slice(0, 6).map(describe).join('; ');
    throw err(matches.length === 0 ? 'WINDOW_NOT_FOUND' : 'WINDOW_AMBIGUOUS', `Window selector ${JSON.stringify(selector)} matched ${matches.length} window(s). Windows: ${options}`);
  }

  let currentStep;
  try {
    checkBudget();
    let caps;
    if (sharedSession?.capabilities !== undefined) {
      caps = sharedSession.capabilities;
    } else {
      caps = await withNativeTimeout('getCapabilities', () => cua.getCapabilities(), NATIVE_TIMEOUTS.capabilities, false);
      if (sharedSession) sharedSession.capabilities = caps;
    }
    if (caps && caps.sessionLocked === true) {
      throw err('SESSION_LOCKED', 'The desktop session is locked; DeepDive will not send input. Ask the user to unlock it, then re-observe.');
    }
    const appStarted = now();
    let app;
    try {
      app = await selectApp(plan.app);
    } catch (error) {
      if (error?.ddCode !== undefined) throw error;
      throw err('APP_UNAVAILABLE', `Could not select or launch app ${JSON.stringify(plan.app)}: ${error?.message ?? String(error)}`);
    }
    state.app = app;
    let selected;
    try {
      selected = await selectWindow(app, plan.app, plan.window);
    } catch (error) {
      if (error?.ddCode !== undefined) throw error;
      throw err('WINDOW_LIST_FAILED', `Could not select a window for ${JSON.stringify(plan.app)}: ${error?.message ?? String(error)}`);
    }
    state.window = selected.window;
    state.win = selected.win;
    payload.window = { id: state.window.id, title: state.window.title };
    state.targets.set('main', {
      name: 'main', appKey: plan.app, win: state.win, window: state.window,
      tree: '', elements: [], treeFresh: false, diffArmed: false,
    });
    state.activeName = 'main';
    state.appSelectMs = now() - appStarted;
    for (let index = 0; index < plan.steps.length; index++) {
      const step = plan.steps[index];
      currentStep = step;
      state.stepNo = index + 1;
      checkBudget();
      heartbeat('step-start');
      const mark = timingMark();
      const targetName = step.window ?? 'main';
      await useTarget(targetName);
      const info = await runStep(step);
      const delta = timingDelta(mark);
      payload.steps.push({
        n: index + 1,
        op: step.op,
        window: targetName,
        ...(step.name === undefined ? {} : { name: step.name }),
        ms: delta.ms,
        timing: delta,
        ...info,
      });
      saveActiveTarget();
      heartbeat('step-complete', { ms: delta.ms });
    }
    currentStep = undefined;
    payload.ok = true;
    payload.observation = state.lastObservation;
    payload.windows = [...state.targets.values()].map(target => ({ name: target.name, id: target.window.id, title: target.window.title }));
    payload.stats = makeStats();
    payload.timing = makeTiming(started);
  } catch (error) {
    heartbeat('failed', { code: error?.ddCode ?? 'RUNNER_ERROR' });
    payload.ok = false;
    const extra = error?.ddExtra ?? {};
    payload.error = {
      code: error?.ddCode ?? 'RUNNER_ERROR',
      message: clip(error?.message ?? String(error), 1200),
      ...(currentStep === undefined ? {} : { step: payload.steps.length + 1, op: currentStep.op, window: currentStep.window ?? 'main', ...(currentStep.name === undefined ? {} : { name: currentStep.name }) }),
      ...(Array.isArray(extra.candidates) && extra.candidates.length > 0 ? { candidates: extra.candidates.slice(0, 10) } : {}),
      ...(extra.kind === undefined ? {} : {
        nativeKind: extra.kind,
        waitedMs: extra.waitedMs,
        outcome: extra.outcome,
      }),
      ...(payload.window === undefined && state.elements.length > 0 ? { candidates: outline(state.elements, 8) } : {}),
    };
    if (payload.window === undefined && state.window !== undefined) {
      payload.window = { id: state.window.id, title: state.window.title };
    }
    if (payload.error.candidates === undefined && state.elements.length > 0) {
      payload.error.candidates = outline(state.elements, 8);
    }
    payload.observation = state.lastObservation;
    payload.windows = [...state.targets.values()].map(target => ({ name: target.name, id: target.window.id, title: target.window.title }));
    payload.stats = makeStats();
    payload.timing = makeTiming(started);
  }
  return { payload, images };
}
