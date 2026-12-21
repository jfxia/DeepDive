/** Model-facing projections of DeepDive canonical payloads. */

function clip(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function windowLine(window) {
  if (window === undefined || window === null) return 'Window: (not selected)';
  return `Window: ${JSON.stringify(clip(window.title || '(untitled)', 100))} [${window.id}]`;
}

function stepLine(step) {
  const label = step.name ? ` [${clip(oneLine(step.name), 60)}]` : '';
  const timing = step.timing;
  let breakdown = `${step.ms ?? 0} ms`;
  if (timing !== null && typeof timing === 'object') {
    const parts = [`${step.ms ?? 0} ms`];
    if ((timing.fullReadMs ?? 0) > 0 || (timing.fullReads ?? 0) > 0) parts.push(`read ${timing.fullReadMs ?? 0}ms/${timing.fullReads ?? 0}`);
    if ((timing.diffReadMs ?? 0) > 0 || (timing.diffReads ?? 0) > 0) parts.push(`diff ${timing.diffReadMs ?? 0}ms/${timing.diffReads ?? 0}`);
    if ((timing.actionMs ?? 0) > 0) parts.push(`act ${timing.actionMs}ms`);
    if ((timing.waitMs ?? 0) > 0) parts.push(`wait ${timing.waitMs}ms`);
    if ((timing.screenshotMs ?? 0) > 0) parts.push(`shot ${timing.screenshotMs}ms`);
    breakdown = parts.join(' · ');
  }
  return `${step.n}. ${step.op}${label}: ${clip(oneLine(step.detail ?? step.via ?? ''), 260)} (${breakdown})`;
}

function observationBlock(observation) {
  if (observation === undefined || observation === null) return [];
  const lines = Array.isArray(observation.lines) ? observation.lines : [];
  const fromStep = Number.isInteger(observation.step) ? ` from step ${observation.step}` : '';
  const header = `Observation${fromStep} (${observation.nodeCount ?? 0} elements, window ${JSON.stringify(clip(observation.windowTitle || '(untitled)', 80))}):`;
  const rendered = [header];
  for (const line of lines) rendered.push(`  - ${clip(line, 280)}`);
  if (observation.omitted > 0) rendered.push(`  - [... ${observation.omitted} more line(s) omitted; narrow the include regex]`);
  return rendered;
}

function timingLine(timing, stats) {
  const timingParts = [
    `total ${timing.totalMs ?? 0} ms`,
  ];
  if ((timing.appSelectMs ?? 0) > 0) timingParts.push(`app select ${timing.appSelectMs} ms`);
  timingParts.push(`full AX ${timing.readMs ?? 0} ms (${stats.fullReads ?? stats.reads ?? 0}×)`);
  if ((timing.diffReadMs ?? 0) > 0 || (stats.diffReads ?? 0) > 0) {
    timingParts.push(`diff probes ${timing.diffReadMs ?? 0} ms (${stats.diffReads ?? 0}×)`);
  }
  const kinds = timing.actionsByKind !== null && typeof timing.actionsByKind === 'object'
    ? Object.entries(timing.actionsByKind).sort((left, right) => (right[1]?.ms ?? 0) - (left[1]?.ms ?? 0))
    : [];
  const kindText = kinds.length > 0
    ? ` [${kinds.map(([kind, bucket]) => `${kind} ${bucket.count}×/${bucket.ms}ms`).join(', ')}]`
    : '';
  timingParts.push(`actions ${timing.actionMs ?? 0} ms${kindText}`);
  if ((timing.waitMs ?? 0) > 0) timingParts.push(`wait gaps ${timing.waitMs} ms`);
  if ((timing.screenshotMs ?? 0) > 0) timingParts.push(`screenshots ${timing.screenshotMs} ms`);
  const statsParts = [
    `${stats.steps ?? 0} step(s) in one call`,
    `${stats.actions ?? 0} action(s)`,
    `${stats.fullReads ?? stats.reads ?? 0} full read(s)`,
  ];
  if ((stats.diffReads ?? 0) > 0) statsParts.push(`${stats.diffReads} diff probe(s)`);
  if ((stats.eventWaits ?? 0) > 0) statsParts.push(`${stats.eventWaits} event-driven wait(s)`);
  if ((stats.waits ?? 0) > 0) statsParts.push(`${stats.waits} wait check(s)`);
  if ((stats.screenshots ?? 0) > 0) statsParts.push(`${stats.screenshots} screenshot(s)`);
  return `Timing: ${timingParts.join(' · ')}. Work: ${statsParts.join(' · ')}.`;
}

export function formatSuccess(payload, options = {}) {
  const engineMs = payload.timing?.totalMs ?? 0;
  const wallMs = Number.isFinite(options.hostElapsedMs) ? options.hostElapsedMs : engineMs;
  const lines = [
    `DeepDive completed: ${wallMs} ms wall (engine ${engineMs} ms); ${payload.steps.length} step(s) executed in one tool call.`,
    windowLine(payload.window),
  ];
  for (const step of payload.steps) lines.push(stepLine(step));
  lines.push(timingLine(payload.timing ?? {}, payload.stats ?? {}));
  lines.push(...observationBlock(payload.observation));
  const imageCount = Number.isInteger(options.imageCount) ? options.imageCount : 0;
  if (imageCount > 0) lines.push(`Attached ${imageCount} screenshot image(s) after this text.`);
  return lines.join('\n');
}

export function formatFailure(payload) {
  const error = payload.error ?? { code: 'RUNNER_ERROR', message: 'DeepDive failed without diagnostics' };
  const where = error.step === undefined
    ? 'before the first step'
    : `at step ${error.step} (${error.op ?? 'unknown'}${error.name ? ` [${clip(oneLine(error.name), 60)}]` : ''})`;
  const lines = [
    `DeepDive failed ${where} [${error.code ?? 'RUNNER_ERROR'}]: ${clip(error.message ?? 'unknown error', 1200)}`,
    windowLine(payload.window),
  ];
  if (payload.steps.length > 0) {
    lines.push('Completed steps:');
    for (const step of payload.steps) lines.push(stepLine(step));
  }
  const candidates = Array.isArray(error.candidates) ? error.candidates : [];
  if (candidates.length > 0) {
    lines.push('Visible control candidates from the last snapshot:');
    for (const candidate of candidates.slice(0, 10)) lines.push(`  - ${clip(candidate, 210)}`);
  }
  if (payload.observation !== undefined && payload.observation !== null) {
    lines.push(...observationBlock(payload.observation));
  }
  lines.push(timingLine(payload.timing ?? {}, payload.stats ?? {}));
  lines.push('No failed action was replayed automatically. Re-observe before retrying or narrow the locator with role/automationId/nth.');
  return lines.join('\n');
}
