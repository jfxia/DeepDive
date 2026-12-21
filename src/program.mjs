/** Serialize the DeepDive engine into a cua_run_code program and read its result. */
import { engineMain } from './engine.mjs';
import { pilotMain } from './pilot-engine.mjs';

export const PAYLOAD_MARKER = '__DEEPDIVE_RESULT_V1__:';

function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Build one self-contained cua_run_code program. The async IIFE avoids
 * persistent top-level declarations in the retained REPL and keeps the engine
 * off the module scope: Function#toString is the only channel into the CUA
 * program process.
 */
export function buildProgram(plan) {
  const source = engineMain.toString();
  return [
    'await (async () => {',
    `  const __deepdiveEngine = (${source});`,
    `  const __deepdiveOut = await __deepdiveEngine(cua, ${jsLiteral(plan)}, inspect);`,
    '  for (const __deepdiveImage of __deepdiveOut.images) inspect(__deepdiveImage);',
    `  inspect(${jsLiteral(PAYLOAD_MARKER)} + JSON.stringify(__deepdiveOut.payload));`,
    '})();',
  ].join('\n');
}

/** Build the single cua_run_code program that hosts a bounded pilot loop. */
export function buildPilotProgram(plan) {
  const engineSource = engineMain.toString();
  const pilotSource = pilotMain.toString();
  return [
    'await (async () => {',
    `  const __deepdiveEngine = (${engineSource});`,
    `  const __deepdivePilot = (${pilotSource});`,
    `  const __deepdiveOut = await __deepdivePilot(cua, ${jsLiteral(plan)}, inspect, __deepdiveEngine);`,
    '  for (const __deepdiveImage of __deepdiveOut.images) inspect(__deepdiveImage);',
    `  inspect(${jsLiteral(PAYLOAD_MARKER)} + JSON.stringify(__deepdiveOut.payload));`,
    '})();',
  ].join('\n');
}

/** Find the last DeepDive payload marker in a cua_run_code content projection. */
export function extractPayload(content) {
  if (!Array.isArray(content)) return undefined;
  for (let index = content.length - 1; index >= 0; index--) {
    const block = content[index];
    if (block === null || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') continue;
    const markerAt = block.text.lastIndexOf(PAYLOAD_MARKER);
    if (markerAt < 0) continue;
    const tail = block.text.slice(markerAt + PAYLOAD_MARKER.length);
    const line = tail.split(/\r?\n/, 1)[0].trim();
    if (line === '') continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.ok === 'boolean') return parsed;
    } catch {
      // Keep scanning earlier text blocks; a partially printed payload is not usable.
    }
  }
  return undefined;
}
