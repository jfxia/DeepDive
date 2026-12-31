/** Host-side bounded closed-loop policy for deepdive_pilot. */
import { DEFAULTS, normalizePlan } from './plan.mjs';

export const PILOT_DEFAULTS = Object.freeze({
  maxSteps: 16,
  maxModelCalls: 8,
  observeLimit: 100,
  timeoutMs: 120000,
});

export const PILOT_MODEL_LIMITS = Object.freeze({
  callMs: 30000,
  firstTokenMs: 8000,
});

const PILOT_TOP_LEVEL = new Set([
  'description', 'goal', 'app', 'window', 'windows', 'maxSteps', 'maxModelCalls', 'observeLimit',
  'timeoutMs', 'locateTimeoutMs', 'pollMs', 'maxElements', 'maxDepth', 'waitMode', 'vision',
]);

const PILOT_SYSTEM_PROMPT = [
  'You are DeepDive Pilot, a bounded closed-loop computer-use controller inside DeepSeek Harness.',
  'Each turn you receive an accessibility observation of one app window, a compact history of previous decisions and results, and remaining budgets. Choose a short batch of steps (1-6) for the next round. The Host executes them and returns the result, then asks you again within the SAME tool call. Do not write code or ask the user questions unless truly blocked.',
  '',
  'Return ONLY one JSON object, with no markdown fences or prose outside it:',
  '- To act: {"thought":"brief reason","actions":[{...DeepDive step...}, ...]}',
  '- When the goal is achieved: {"thought":"brief reason","done":true,"success":true,"summary":"what was accomplished","evidence":"concrete observed evidence"}',
  '- When genuinely blocked: {"thought":"brief reason","done":true,"success":false,"summary":"why blocked and what was tried"}',
  '',
  'Available step objects (same schema as deepdive_run):',
  '- click: {"op":"click","target":LOCATOR} — prefers UIA Invoke; falls back to Windows OCR pointer click when the visual label is absent from the tree.',
  '- fill: {"op":"fill","target":LOCATOR,"text":"value"} — never put passwords, verification codes, or other secrets in fill; supplied text is echoed in results/logs.',
  '- press: {"op":"press","key":"Enter"} or {"op":"press","keys":[{"key":"Tab"},{"key":"Enter"}]} (≤6 keys per decision recommended).',
  '- wait/expect: {"op":"expect","until":{"text":"visible text"}} or {"op":"wait","until":{"target":LOCATOR},"timeoutMs":1500}.',
  '- observe: {"op":"observe","show":true,"include":"regex","limit":80} when you need a closer look; the next observation is delivered automatically.',
  '- scroll: {"op":"scroll","direction":"down","lines":3}; screenshot is normally unnecessary.',
  'LOCATOR is a string shorthand or {"role":"Button","name":"Save","automationId":"save","text":"...","match":"contains|exact|regex","nth":0}. Prefer automationId or role+name visible in the observation. Never guess hidden controls.',
  'If the plan has named window targets, add "window":"<name>" to a step to operate that target; omit it for main.',
  '',
  'Rules: keep each batch small and reversible; verify visible effects before claiming done; if a step failed, read the error and adjust instead of repeating it unchanged; do not invent success; never execute arbitrary code.',
  'If told this is the final model call, you must return a done decision. Budgets are strict.',
].join('\n');

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function asInt(value, name, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Validate and materialize the bounded deepdive_pilot arguments. */
export function normalizePilotArgs(args) {
  if (!isRecord(args)) throw new Error('deepdive_pilot arguments must be an object');
  const unknown = Object.keys(args).filter(key => !PILOT_TOP_LEVEL.has(key));
  if (unknown.length > 0) throw new Error(`deepdive_pilot has unknown field(s) ${unknown.map(key => JSON.stringify(key)).join(', ')}`);
  if (typeof args.description !== 'string' || args.description.length < 1 || args.description.length > 240) throw new Error('description must be 1–240 characters');
  if (typeof args.goal !== 'string' || args.goal.length < 1 || args.goal.length > 2000) throw new Error('goal must be 1–2000 characters');
  const maxSteps = args.maxSteps === undefined ? PILOT_DEFAULTS.maxSteps : asInt(args.maxSteps, 'maxSteps', 1, 40);
  const maxModelCalls = args.maxModelCalls === undefined ? PILOT_DEFAULTS.maxModelCalls : asInt(args.maxModelCalls, 'maxModelCalls', 1, 20);
  const observeLimit = args.observeLimit === undefined ? PILOT_DEFAULTS.observeLimit : asInt(args.observeLimit, 'observeLimit', 10, 150);
  const sharedInput = {
    description: args.description,
    app: args.app,
    steps: [{ op: 'observe' }],
    timeoutMs: args.timeoutMs ?? PILOT_DEFAULTS.timeoutMs,
    locateTimeoutMs: args.locateTimeoutMs ?? DEFAULTS.locateTimeoutMs,
    pollMs: args.pollMs ?? DEFAULTS.pollMs,
    maxElements: args.maxElements ?? DEFAULTS.maxElements,
    maxDepth: args.maxDepth ?? DEFAULTS.maxDepth,
    waitMode: args.waitMode ?? DEFAULTS.waitMode,
    vision: args.vision ?? DEFAULTS.vision,
    ...(args.window === undefined ? {} : { window: args.window }),
    ...(args.windows === undefined ? {} : { windows: args.windows }),
  };
  const shared = normalizePlan(sharedInput);
  return {
    description: shared.description,
    goal: args.goal,
    app: shared.app,
    ...(shared.window === undefined ? {} : { window: shared.window }),
    ...(Object.keys(shared.windows).length === 0 ? {} : { windows: shared.windows }),
    maxSteps,
    maxModelCalls,
    observeLimit,
    timeoutMs: shared.timeoutMs,
    locateTimeoutMs: shared.locateTimeoutMs,
    pollMs: shared.pollMs,
    maxElements: shared.maxElements,
    maxDepth: shared.maxDepth,
    waitMode: shared.waitMode,
    vision: shared.vision,
  };
}

/** Extract the first parseable JSON object from a model reply. */
export function extractJsonObject(text) {
  const source = String(text ?? '');
  for (let start = 0; start < source.length; start++) {
    if (source[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < source.length; index++) {
      const char = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') { inString = true; continue; }
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(source.slice(start, index + 1));
            if (isRecord(parsed)) return parsed;
          } catch {
            // Try a later opening brace; the model may have written prose with braces first.
          }
          break;
        }
      }
    }
  }
  throw new Error('Response did not contain a valid JSON object');
}

/**
 * Interpret one model reply into a normalized decision. Validation of every
 * action uses the same normalizePlan rules as deepdive_run.
 */
export function interpretPilotDecision(text, plan, remainingSteps = plan.maxSteps) {
  const decision = extractJsonObject(text);
  const thought = typeof decision.thought === 'string' ? clip(decision.thought, 800) : '';
  if (decision.done === true) {
    return {
      kind: 'done',
      thought,
      success: decision.success !== false,
      summary: typeof decision.summary === 'string' ? clip(decision.summary, 1600) : '',
      evidence: typeof decision.evidence === 'string' ? clip(decision.evidence, 2400) : '',
    };
  }
  if (decision.done !== undefined && decision.done !== false) throw new Error('done must be true or false');
  if (!Array.isArray(decision.actions)) throw new Error('Non-final replies need an actions array');
  if (decision.actions.length < 1 || decision.actions.length > 6) throw new Error('actions must contain 1–6 steps');
  if (decision.actions.length > remainingSteps) {
    throw new Error(`actions contain ${decision.actions.length} steps but only ${remainingSteps} step(s) remain`);
  }
  const validated = normalizePlan({
    description: 'Pilot action batch',
    app: plan.app,
    ...(plan.window === undefined ? {} : { window: plan.window }),
    ...(plan.windows === undefined ? {} : { windows: plan.windows }),
    steps: decision.actions,
    timeoutMs: plan.timeoutMs,
    locateTimeoutMs: plan.locateTimeoutMs,
    pollMs: plan.pollMs,
    maxElements: plan.maxElements,
    maxDepth: plan.maxDepth,
    waitMode: plan.waitMode,
    vision: plan.vision,
  });
  return { kind: 'actions', thought, actions: validated.steps };
}

/** Build the compact text prompt for one pilot decision. */
export function buildPilotPrompt(plan, state, requestBody, { finalCall = false, feedback = '' } = {}) {
  const observation = requestBody.observation ?? {};
  const window = observation.window ?? {};
  const lines = Array.isArray(observation.text?.lines) ? observation.text.lines : [];
  const omitted = Number.isInteger(observation.text?.omitted) ? observation.text.omitted : 0;
  const windows = Array.isArray(observation.windows) ? observation.windows : [];
  const parts = [
    `GOAL: ${plan.goal}`,
    `PRIMARY: app=${JSON.stringify(plan.app)}, window=${JSON.stringify(window.title ?? '(not observed)')} [${window.id ?? '?'}]`,
  ];
  if (windows.length > 1) parts.push(`WINDOWS: ${windows.map(item => `${item.name}=${JSON.stringify(item.title)} [${item.id}]`).join('; ')}`);
  if (plan.windows !== undefined) parts.push(`NAMED TARGETS: ${Object.keys(plan.windows).map(name => `${name}={app:${plan.windows[name].app ?? plan.app}}`).join(', ')}`);
  parts.push(`BUDGET: stepsReserved=${state.stepsCommitted}/${plan.maxSteps}; modelCallsUsed=${state.modelCalls}/${plan.maxModelCalls}; remainingMs=${Math.max(0, Math.trunc(requestBody.remainingMs ?? 0))}${finalCall ? '; THIS IS THE FINAL MODEL CALL — return a done decision' : ''}`);
  parts.push('', `OBSERVATION (${observation.text?.nodeCount ?? '?'} elements, ${lines.length} line(s)${omitted > 0 ? `, ${omitted} more omitted` : ''}):`, clip(lines.join('\n') || '(no accessible elements observed)', 18000));
  const history = state.history.slice(-8);
  if (history.length > 0) {
    parts.push('', 'RECENT DECISIONS AND RESULTS:');
    history.forEach((entry, index) => {
      const lineParts = [`${state.history.length - history.length + index + 1}. thought: ${clip(entry.thought ?? '', 500) || '(none)'}`];
      if (entry.done === true) lineParts.push(`decision: done success=${entry.success !== false}; summary=${clip(entry.summary ?? '', 500)}`);
      else lineParts.push(`actions: ${clip(JSON.stringify(entry.actions ?? []), 2600)}`);
      if (entry.result !== undefined && entry.result !== null) {
        const result = entry.result;
        lineParts.push(`result: ok=${result.ok}; steps=${clip(JSON.stringify(result.steps ?? []), 1500)}${result.error ? `; error=${clip(JSON.stringify(result.error), 500)}` : ''}`);
      }
      parts.push(lineParts.join('\n   '));
    });
  }
  if (feedback !== '') parts.push('', `CORRECTION: ${feedback}`);
  parts.push('', 'Return only the single JSON decision object.');
  return parts.join('\n');
}

function addUsage(target, usage) {
  if (!isRecord(usage)) return;
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    if (typeof usage[key] === 'number' && Number.isFinite(usage[key])) target[key] = (target[key] ?? 0) + usage[key];
  }
}

async function streamPilotText(ctx, selection, system, prompt, signal, maxTokens, limits = {}) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Pilot model call aborted by the caller');
  }
  const parts = new Map();
  let finish;
  let usage;
  const remainingMs = Math.max(1, Math.floor(limits.remainingMs ?? limits.callMs ?? PILOT_MODEL_LIMITS.callMs));
  const callMs = Math.max(1, Math.min(limits.callMs ?? PILOT_MODEL_LIMITS.callMs, remainingMs));
  const firstTokenMs = Math.max(1, Math.min(limits.firstTokenMs ?? PILOT_MODEL_LIMITS.firstTokenMs, callMs));
  const controller = new AbortController();
  let rejectStopped;
  const stopped = new Promise((_, reject) => { rejectStopped = reject; });
  // The race below consumes this rejection while a provider is pending. Mark
  // it handled for the paths where model setup fails before that race starts.
  void stopped.catch(() => {});
  const abortCall = reason => {
    if (controller.signal.aborted) return;
    controller.abort(reason);
    rejectStopped(reason);
  };
  const onExternalAbort = () => abortCall(signal?.reason instanceof Error ? signal.reason : new Error('Pilot model call aborted by the caller'));
  if (signal?.aborted) onExternalAbort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  let callTimer;
  let firstTokenTimer;
  if (!controller.signal.aborted) {
    callTimer = setTimeout(() => abortCall(new Error(`Pilot model call timed out after ${callMs} ms`)), callMs);
    firstTokenTimer = setTimeout(() => abortCall(new Error(`Pilot model produced no output within ${firstTokenMs} ms`)), firstTokenMs);
  }
  let iterator;
  let sawOutput = false;
  try {
    iterator = ctx.llm.stream({
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens,
      signal: controller.signal,
    })[Symbol.asyncIterator]();
    while (true) {
      const next = await Promise.race([iterator.next(), stopped]);
      if (next.done) break;
      const chunk = next.value;
      if (!sawOutput) {
        sawOutput = true;
        clearTimeout(firstTokenTimer);
      }
      if (chunk.type === 'block-start') {
        if (chunk.blockType === 'text' && !parts.has(chunk.index)) parts.set(chunk.index, { text: '' });
      } else if (chunk.type === 'text-delta') {
        const part = parts.get(chunk.index) ?? { text: '' };
        part.text += chunk.text;
        parts.set(chunk.index, part);
      } else if (chunk.type === 'block-end') {
        if (chunk.block?.type === 'text') {
          const part = parts.get(chunk.index) ?? { text: '' };
          if (part.text === '') part.text = chunk.block.text;
          parts.set(chunk.index, part);
        }
      } else if (chunk.type === 'usage') {
        usage = chunk.usage;
      } else if (chunk.type === 'finish') {
        finish = chunk.reason;
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason instanceof Error ? controller.signal.reason : new Error(String(controller.signal.reason ?? error));
    throw error;
  } finally {
    clearTimeout(callTimer);
    clearTimeout(firstTokenTimer);
    signal?.removeEventListener('abort', onExternalAbort);
    if (controller.signal.aborted && typeof iterator?.return === 'function') {
      try { void Promise.resolve(iterator.return()).catch(() => {}); } catch { /* provider cleanup is best effort */ }
    }
  }
  if (finish !== undefined && finish.kind !== 'stop') {
    throw new Error(`Pilot model call ended with ${finish.kind}${finish.failure?.message ? `: ${finish.failure.message}` : ''}`);
  }
  return { text: [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, part]) => part.text).join(''), usage };
}

/**
 * Create a stateful /pilot/decide policy handler for one deepdive_pilot call.
 * `ctx.llm.stream` is the only external dependency beyond the injected
 * model selection, making this handler testable with a fake ctx.
 */
export function createPilotPolicy({ ctx, plan, selection, signal, log = () => {}, modelTimeouts = {} }) {
  const state = {
    history: [],
    modelCalls: 0,
    stepsCommitted: 0,
    usage: {},
    selection,
    done: false,
    lastDecision: undefined,
    lastRawResponse: undefined,
    lastModelError: undefined,
    stepsExecuted: 0,
  };

  async function handle(body) {
    if (body.lastResult !== undefined && body.lastResult !== null) {
      const last = state.history[state.history.length - 1];
      if (last !== undefined && last.done !== true && last.result === undefined) {
        last.result = body.lastResult;
        const executed = Array.isArray(body.lastResult.steps) ? body.lastResult.steps.length : 0;
        last.stepsExecuted = executed;
        state.stepsExecuted += executed;
      }
    }
    const decisionBudgetMs = Number.isFinite(body.remainingMs)
      ? Math.max(0, body.remainingMs)
      : (modelTimeouts.callMs ?? PILOT_MODEL_LIMITS.callMs);
    const decisionDeadline = Date.now() + decisionBudgetMs;
    let feedback = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) {
        const message = signal.reason instanceof Error ? signal.reason.message : 'Pilot model call aborted by the caller';
        state.lastModelError = clip(message, 800);
        return { type: 'fail', message: `Pilot model call failed: ${message}` };
      }
      if (state.modelCalls >= plan.maxModelCalls) {
        return { type: 'fail', message: `Pilot model-call budget exhausted after ${state.modelCalls} call(s); ${state.stepsCommitted} step(s) were requested and ${state.stepsExecuted} executed.` };
      }
      const finalCall = state.modelCalls + 1 >= plan.maxModelCalls;
      const prompt = buildPilotPrompt(plan, state, body, { finalCall, feedback });
      const remainingMs = decisionDeadline - Date.now();
      if (remainingMs <= 0) {
        const message = 'Pilot model budget exhausted before another attempt.';
        state.lastModelError = message;
        return { type: 'fail', message: `Pilot model call failed: ${message}` };
      }
      state.modelCalls += 1;
      let reply;
      try {
        reply = await streamPilotText(ctx, state.selection, PILOT_SYSTEM_PROMPT, prompt, signal, 4096, {
          ...modelTimeouts,
          remainingMs,
        });
      } catch (error) {
        state.lastModelError = clip(error?.message ?? String(error), 800);
        return { type: 'fail', message: `Pilot model call failed: ${state.lastModelError}` };
      }
      addUsage(state.usage, reply.usage);
      state.lastRawResponse = clip(reply.text, 1200);
      let decision;
      try {
        decision = interpretPilotDecision(reply.text, plan, plan.maxSteps - state.stepsCommitted);
      } catch (error) {
        feedback = `Your previous reply could not be used: ${clip(error?.message ?? String(error), 500)}. Return one valid JSON object that follows the schema.`;
        log(`pilot invalid decision (call ${state.modelCalls}): ${feedback}`);
        continue;
      }
      state.lastDecision = decision;
      if (decision.kind === 'done') {
        state.done = true;
        state.history.push({ thought: decision.thought, done: true, success: decision.success, summary: decision.summary });
        return { type: 'done', success: decision.success, summary: decision.summary, evidence: decision.evidence, thought: decision.thought };
      }
      if (finalCall) {
        return { type: 'fail', message: 'Pilot used its final model call for actions instead of a done decision; no summary was produced.' };
      }
      state.stepsCommitted += decision.actions.length;
      state.history.push({ thought: decision.thought, actions: decision.actions, result: undefined });
      return { type: 'actions', actions: decision.actions, thought: decision.thought };
    }
    return { type: 'fail', message: `Pilot model could not produce a valid decision after 2 attempts. ${feedback}` };
  }

  return { handle, state };
}

export { PILOT_SYSTEM_PROMPT };
