/**
 * Hand-written, already batched cua_run_code baseline for BENCHMARK.md.
 * It uses the same UIA-first routes and snapshot counts as DeepDive where
 * possible (no model turns inside), so it is a conservative baseline rather
 * than a stepwise strawman.
 */
export async function runBaseline(cua, inspect) {
  const started = performance.now();
  const stats = { actions: 0, reads: 0 };
  const app = await cua.getApp('MSEdge');
  const windows = await app.getWindows();
  const chosen = windows.find(window => String(window.title ?? '').includes('DeepDive Fixture'));
  if (chosen === undefined) throw new Error('DeepDive Fixture window not found');
  const win = await app.getWindow(chosen.windowId);

  const read = async () => {
    stats.reads += 1;
    return await win.getAccessibilityTree({ maxElements: 800, maxDepth: 24 });
  };
  const idOf = (tree, automationId) => {
    const line = tree.split('\n').find(candidate => candidate.includes(`automationId="${automationId}"`));
    if (line === undefined) throw new Error(`automationId="${automationId}" not found`);
    const match = /\[([^\]]+)\]/.exec(line);
    if (match === null) throw new Error(`element id missing for ${automationId}`);
    return match[1];
  };

  let tree = await read();
  await win.invoke(idOf(tree, 'reset'));
  stats.actions += 1;

  tree = await read();
  await win.invoke(idOf(tree, 'increment'));
  stats.actions += 1;

  tree = await read();
  if (!tree.includes('Count: 1')) throw new Error('increment did not produce Count: 1');

  await win.setValue(idOf(tree, 'name'), 'Ada Lovelace');
  stats.actions += 1;

  tree = await read();
  await win.setValue(idOf(tree, 'notes'), 'Hello DeepDive');
  stats.actions += 1;

  tree = await read();
  await win.invoke(idOf(tree, 'save'));
  stats.actions += 1;

  tree = await read();
  const saved = tree.includes('Status: Saved Ada Lovelace (14 note chars)');
  if (!saved) throw new Error('save state was not observed');

  const ms = Math.round(performance.now() - started);
  inspect({ benchmark: 'raw-efficient', ms, ...stats, finalCount: tree.includes('Count: 1'), saved });
  return { ms, stats, saved };
}
