/** DeepDive: execute a multi-step Computer Use workflow inside one tool call. */
import { createDeepDiveTool } from './src/plugin.mjs';

export const name = 'deepdive';
export const inject = ['tools'];

/**
 * Register deepdive_run for the profile. The registration is owned by this
 * plugin's context and is removed automatically on unload or reload.
 * @param {object} ctx Cordis Host plugin context with the tools service.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(createDeepDiveTool(ctx)), 'deepdive.runner');
}
