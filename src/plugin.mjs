/** DeepDive Host tools: one-call declarative runner and bounded closed-loop pilot. */
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { createOcrHandler, startLocalBridge } from './bridge.mjs';
import { formatFailure, formatPilotFailure, formatPilotSuccess, formatSuccess } from './format.mjs';
import { normalizePlan } from './plan.mjs';
import { createPilotPolicy, normalizePilotArgs } from './pilot-host.mjs';
import { pilotDescription, pilotParameters, pilotToolName } from './pilot-schema.mjs';
import { buildPilotProgram, buildProgram, extractPayload } from './program.mjs';
import { parameters, toolDescription, toolName } from './schema.mjs';

const OCR_SCRIPT_PATH = fileURLToPath(new URL('../assets/ocr-windows.ps1', import.meta.url));
const OCR_PLATFORM_OK = process.platform === 'win32';

const output = {
  schema: {},
  render(_args, value) {
    if (value !== null && typeof value === 'object' && Array.isArray(value.blocks)) return value.blocks;
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }];
  },
};

function makeGuard(exec, timeoutMs, graceMs, label) {
  const controller = new AbortController();
  let safetyExpired = false;
  const onAbort = () => controller.abort(exec.signal.reason ?? new Error(`${label} caller aborted`));
  if (exec.signal.aborted) onAbort();
  else exec.signal.addEventListener('abort', onAbort, { once: true });
  const safetyMs = timeoutMs + graceMs;
  const timer = setTimeout(() => {
    safetyExpired = true;
    controller.abort(new Error(`${label} host safety deadline reached`));
  }, safetyMs);
  timer.unref?.();
  return {
    controller,
    safetyMs,
    safetyExpired: () => safetyExpired,
    dispose() {
      clearTimeout(timer);
      exec.signal.removeEventListener('abort', onAbort);
    },
  };
}

async function dispatchCuaProgram(ctx, exec, controller, { program, description, timeoutMs, label }) {
  if (exec.signal.aborted) throw new Error(`${label} was cancelled before dispatch.`);
  const cuaEntry = ctx.tools.get('cua_run_code', exec.agent);
  if (cuaEntry === undefined) {
    throw new Error(`${label} requires a direct cua_run_code tool in this session (for example the native Standard preset with Computer Use enabled). The current tool root does not expose cua_run_code.`);
  }
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      // Reusing the outer call id makes the PTC child records root-level
      // dispatches of this tool call, keeping the Session log replayable.
      id: exec.callId,
      name: 'cua_run_code',
      arguments: JSON.stringify({ code: program, description, timeoutMs }),
    }],
    signal: controller.signal,
    agent: exec.agent,
    maxParallelToolCalls: 1,
  });
  const settled = batch.results[0];
  if (settled === undefined) throw new Error(`${label} nested cua_run_code dispatch settled without a result.`);
  return settled.result;
}

function imageBlocks(content) {
  return Array.isArray(content)
    ? content.filter(block => block !== null && typeof block === 'object' && block.type === 'image')
    : [];
}

function nestedFailure(result, label) {
  const message = result.error?.message ?? `the nested cua_run_code call failed without a message`;
  return new Error(`${label} could not finish its cua_run_code program: ${message}`);
}

function missingPayloadError(content, label) {
  const excerpt = Array.isArray(content)
    ? content.filter(block => block?.type === 'text').map(block => block.text).join('\n').slice(0, 700)
    : '';
  return new Error(`${label} program settled without a readable result payload.${excerpt ? ` Output: ${excerpt}` : ''}`);
}

async function executeDeclarativePlan(ctx, args, exec) {
  const wallStarted = Date.now();
  const plan = normalizePlan(args);
  if (exec.agent === undefined) throw new Error('deepdive_run requires an agent-owned tool call.');
  const cuaEntry = ctx.tools.get('cua_run_code', exec.agent);
  if (cuaEntry === undefined) {
    throw new Error('deepdive_run requires a direct cua_run_code tool in this session (for example the native Standard preset with Computer Use enabled). The current tool root does not expose cua_run_code.');
  }
  if (exec.signal.aborted) throw new Error('DeepDive was cancelled before dispatch.');

  const guard = makeGuard(exec, plan.timeoutMs, 2500, 'DeepDive');
  let bridge;
  try {
    if (plan.vision !== 'off' && OCR_PLATFORM_OK) {
      const ocrHandler = createOcrHandler({ scriptPath: OCR_SCRIPT_PATH });
      bridge = await startLocalBridge(ocrHandler);
      plan.visionBridge = { url: bridge.url, token: bridge.token };
    }
    let nestedResult;
    try {
      nestedResult = await dispatchCuaProgram(ctx, exec, guard.controller, {
        program: buildProgram(plan),
        description: plan.description,
        timeoutMs: plan.timeoutMs,
        label: 'DeepDive',
      });
    } catch (error) {
      if (guard.safetyExpired()) throw new Error(`DeepDive host safety timeout after ${guard.safetyMs} ms; the CUA program did not settle cleanly.`);
      if (exec.signal.aborted) throw new Error('DeepDive was cancelled before completion.');
      throw error;
    }
    if (nestedResult.isError) {
      if (exec.signal.aborted) throw new Error('DeepDive was cancelled before completion.');
      throw nestedFailure(nestedResult, 'DeepDive');
    }
    const payload = extractPayload(nestedResult.content);
    if (payload === undefined) throw missingPayloadError(nestedResult.content, 'DeepDive');
    if (payload.ok !== true) throw new Error(formatFailure(payload));

    const images = imageBlocks(nestedResult.content);
    const hostElapsedMs = Date.now() - wallStarted;
    const blocks = [{ type: 'text', text: formatSuccess(payload, { imageCount: images.length, hostElapsedMs }) }, ...images];
    return { payload, images, blocks, hostElapsedMs };
  } finally {
    guard.dispose();
    if (bridge !== undefined) await bridge.close();
  }
}

async function executePilot(ctx, args, exec) {
  const wallStarted = Date.now();
  const plan = normalizePilotArgs(args);
  if (exec.agent === undefined) throw new Error('deepdive_pilot requires an agent-owned tool call.');
  const cuaEntry = ctx.tools.get('cua_run_code', exec.agent);
  if (cuaEntry === undefined) {
    throw new Error('deepdive_pilot requires a direct cua_run_code tool in this session (for example the native Standard preset with Computer Use enabled). The current tool root does not expose cua_run_code.');
  }
  const llm = ctx.get?.('llm');
  if (llm === undefined || llm === null || typeof llm.stream !== 'function') throw new Error('deepdive_pilot requires the Host llm service.');
  if (exec.signal.aborted) throw new Error('DeepDive Pilot was cancelled before dispatch.');
  const selection = exec.agent.model?.current?.() ?? ctx.get?.('agentDefaultModel')?.currentSelection?.();
  if (selection === undefined || selection === null || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
    throw new Error('deepdive_pilot requires a current DSH model selection (provider and model).');
  }

  const guard = makeGuard(exec, plan.timeoutMs, 5000, 'DeepDive Pilot');
  let bridge;
  let policy;
  try {
    const ocrHandler = plan.vision !== 'off' && OCR_PLATFORM_OK ? createOcrHandler({ scriptPath: OCR_SCRIPT_PATH }) : undefined;
    bridge = await startLocalBridge(async (url, body) => {
      if (url === '/vision/ocr') {
        if (ocrHandler === undefined) throw Object.assign(new Error('Vision fallback is disabled or unavailable'), { statusCode: 400 });
        return ocrHandler(url, body);
      }
      if (url === '/pilot/decide') {
        if (policy === undefined) throw Object.assign(new Error('Pilot policy is not ready'), { statusCode: 503 });
        return policy.handle(body);
      }
      throw Object.assign(new Error('Unknown DeepDive bridge endpoint'), { statusCode: 404 });
    });
    const bridgeRef = { url: bridge.url, token: bridge.token };
    policy = createPilotPolicy({ ctx: { llm }, plan, selection, signal: guard.controller.signal });
    const program = buildPilotProgram({ ...plan, bridge: bridgeRef });
    let nestedResult;
    try {
      nestedResult = await dispatchCuaProgram(ctx, exec, guard.controller, {
        program,
        description: plan.description,
        timeoutMs: plan.timeoutMs,
        label: 'DeepDive Pilot',
      });
    } catch (error) {
      if (guard.safetyExpired()) throw new Error(`DeepDive Pilot host safety timeout after ${guard.safetyMs} ms; the pilot program did not settle cleanly.`);
      if (exec.signal.aborted) throw new Error('DeepDive Pilot was cancelled before completion.');
      throw error;
    }
    if (nestedResult.isError) {
      if (exec.signal.aborted) throw new Error('DeepDive Pilot was cancelled before completion.');
      throw nestedFailure(nestedResult, 'DeepDive Pilot');
    }
    const payload = extractPayload(nestedResult.content);
    if (payload === undefined) throw missingPayloadError(nestedResult.content, 'DeepDive Pilot');
    const images = imageBlocks(nestedResult.content);
    const hostElapsedMs = Date.now() - wallStarted;
    const policyView = {
      modelCalls: policy.state.modelCalls,
      usage: policy.state.usage,
      history: policy.state.history,
      stepsCommitted: policy.state.stepsCommitted,
    };
    if (payload.ok !== true) throw new Error(formatPilotFailure(payload, { policy: policyView }));
    const blocks = [{
      type: 'text',
      text: formatPilotSuccess(payload, { policy: policyView, hostElapsedMs, imageCount: images.length }),
    }, ...images];
    return {
      payload,
      blocks,
      meta: {
        pilot: { modelCalls: policy.state.modelCalls, usage: policy.state.usage, stepsCommitted: policy.state.stepsCommitted },
        timing: { ...payload.timing, hostMs: hostElapsedMs },
      },
    };
  } finally {
    guard.dispose();
    if (bridge !== undefined) await bridge.close();
  }
}

/** Build the declarative deepdive_run tool definition. */
export function createDeepDiveTool(ctx) {
  return {
    name: toolName,
    description: toolDescription,
    parameters,
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const result = await executeDeclarativePlan(ctx, args, exec);
      return { blocks: result.blocks, meta: { stats: result.payload.stats, timing: { ...result.payload.timing, hostMs: result.hostElapsedMs } } };
    },
  };
}

/** Build the bounded closed-loop deepdive_pilot tool definition. */
export function createDeepDivePilotTool(ctx) {
  return {
    name: pilotToolName,
    description: pilotDescription,
    parameters: pilotParameters,
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const result = await executePilot(ctx, args, exec);
      return { blocks: result.blocks, meta: result.meta };
    },
  };
}

export { executeDeclarativePlan, executePilot };
