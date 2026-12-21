/** DeepDive: execute a multi-step Computer Use workflow inside one tool call. */
import { createDeepDivePilotTool, createDeepDiveTool } from './src/plugin.mjs';

export const name = 'deepdive';
export const inject = ['tools'];

/**
 * Register deepdive_run and deepdive_pilot for the profile. Registrations are
 * owned by this plugin's context and removed automatically on unload/reload.
 * @param {object} ctx Cordis Host plugin context with the tools service.
 */
export function apply(ctx) {
  ctx.effect(() => {
    const runner = ctx.tools.register(createDeepDiveTool(ctx));
    const pilot = ctx.tools.register(createDeepDivePilotTool(ctx));
    return () => {
      pilot();
      runner();
    };
  }, 'deepdive.tools');
}
