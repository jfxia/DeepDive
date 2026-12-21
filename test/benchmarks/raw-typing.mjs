/**
 * Hand-written, already batched cua_run_code baseline using pointer focus +
 * Ctrl+A + typeText for text fields (the conventional CUA route when a caller
 * does not trust UIA setValue). Included in BENCHMARK.md as a second reference.
 */
export async function runTypingBaseline(cua, inspect) {
  let elapsed = 0;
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

  await win.click(idOf(tree, 'name'));
  await win.pressKey('a', ['ctrl']);
  await win.typeText('Ada Lovelace');
  stats.actions += 3;

  tree = await read();
  if (!tree.includes('Ada Lovelace')) throw new Error('typed name was not observed');
  await win.click(idOf(tree, 'notes'));
  await win.pressKey('a', ['ctrl']);
  await win.typeText('Hello DeepDive');
  stats.actions += 3;

  tree = await read();
  await win.invoke(idOf(tree, 'save'));
  stats.actions += 1;

  tree = await read();
  const saved = tree.includes('Status: Saved Ada Lovelace (14 note chars)');
  if (!saved) throw new Error('save state was not observed');

  elapsed = Math.round(performance.now() - started);
  inspect({ benchmark: 'raw-typing', ms: elapsed, ...stats, finalCount: tree.includes('Count: 1'), saved });
  return { ms: elapsed, stats, saved };
}
