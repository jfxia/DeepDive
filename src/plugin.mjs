/** DeepDive Host tool: validate a declarative plan, run it in one CUA program, project concise evidence. */
import { formatFailure, formatSuccess } from './format.mjs';
import { normalizePlan } from './plan.mjs';
import { buildProgram, extractPayload } from './program.mjs';
import { parameters, toolDescription, toolName } from './schema.mjs';

const output = {
  schema: {},
  render(_args, value) {
    if (value !== null && typeof value === 'object' && Array.isArray(value.blocks)) return value.blocks;
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }];
  },
};

/** Build the tool definition registered by the DeepDive Host plugin. */
export function createDeepDiveTool(ctx) {
  return {
    name: toolName,
    description: toolDescription,
    parameters,
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const wallStarted = Date.now();
      const plan = normalizePlan(args);
      if (exec.agent === undefined) throw new Error('deepdive_run requires an agent-owned tool call.');
      const program = buildProgram(plan);
      const cuaEntry = ctx.tools.get('cua_run_code', exec.agent);
      if (cuaEntry === undefined) {
        throw new Error('deepdive_run requires a direct cua_run_code tool in this session (for example the native Standard preset with Computer Use enabled). The current tool root does not expose cua_run_code.');
      }
      if (exec.signal.aborted) throw new Error('DeepDive was cancelled before dispatch.');

      const controller = new AbortController();
      let hostSafetyExpired = false;
      const onAbort = () => controller.abort(exec.signal.reason ?? new Error('DeepDive caller aborted'));
      exec.signal.addEventListener('abort', onAbort, { once: true });
      const safetyMs = plan.timeoutMs + 2500;
      const safetyTimer = setTimeout(() => {
        hostSafetyExpired = true;
        controller.abort(new Error('DeepDive host safety deadline reached'));
      }, safetyMs);

      let nestedResult;
      try {
        const batch = await ctx.tools.execute({
          calls: [{
            type: 'tool-call',
            // Reusing the outer call id makes the PTC child records root-level
            // dispatches of this tool call, keeping the Session log replayable.
            id: exec.callId,
            name: 'cua_run_code',
            arguments: JSON.stringify({
              code: program,
              description: plan.description,
              timeoutMs: plan.timeoutMs,
            }),
          }],
          signal: controller.signal,
          agent: exec.agent,
          maxParallelToolCalls: 1,
        });
        const settled = batch.results[0];
        if (settled === undefined) throw new Error('DeepDive nested cua_run_code dispatch settled without a result.');
        nestedResult = settled.result;
      } catch (error) {
        if (hostSafetyExpired) throw new Error(`DeepDive host safety timeout after ${safetyMs} ms; the CUA program did not settle cleanly.`);
        if (exec.signal.aborted) throw new Error('DeepDive was cancelled before completion.');
        throw error;
      } finally {
        clearTimeout(safetyTimer);
        exec.signal.removeEventListener('abort', onAbort);
      }

      if (nestedResult.isError) {
        if (exec.signal.aborted) throw new Error('DeepDive was cancelled before completion.');
        const message = nestedResult.error?.message ?? 'the nested cua_run_code call failed without a message';
        throw new Error(`DeepDive could not finish its cua_run_code program: ${message}`);
      }

      const payload = extractPayload(nestedResult.content);
      if (payload === undefined) {
        const excerpt = nestedResult.content
          .filter(block => block?.type === 'text')
          .map(block => block.text)
          .join('\n')
          .slice(0, 700);
        throw new Error(`DeepDive program settled without a readable result payload.${excerpt ? ` Output: ${excerpt}` : ''}`);
      }
      if (payload.ok !== true) throw new Error(formatFailure(payload));

      const images = nestedResult.content.filter(block => block !== null && typeof block === 'object' && block.type === 'image');
      const hostElapsedMs = Date.now() - wallStarted;
      const blocks = [{ type: 'text', text: formatSuccess(payload, { imageCount: images.length, hostElapsedMs }) }, ...images];
      return { blocks, meta: { stats: payload.stats, timing: { ...payload.timing, hostMs: hostElapsedMs } } };
    },
  };
}
