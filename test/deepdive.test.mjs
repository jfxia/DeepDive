import assert from 'node:assert/strict';
import test from 'node:test';

import { engineMain } from '../src/engine.mjs';
import { formatFailure, formatSuccess } from '../src/format.mjs';
import { DEFAULTS, DeepDiveInputError, normalizePlan } from '../src/plan.mjs';
import { createDeepDiveTool } from '../src/plugin.mjs';
import { PAYLOAD_MARKER, buildProgram, extractPayload } from '../src/program.mjs';
import { createMockCua } from './mock-cua.mjs';

async function run(args, mockOptions) {
  const mock = createMockCua(mockOptions);
  const plan = normalizePlan(args);
  const outcome = await engineMain(mock.cua, plan, () => {});
  return { ...mock, plan, ...outcome };
}

const base = (steps, extra = {}) => ({ description: 'Exercise the DeepDive fixture', app: 'mock-app', steps, ...extra });

test('happy path: one plan invokes, fills via setValue, saves, waits, and returns filtered evidence', async () => {
  const text = 'Hello DeepDive';
  const saved = `Status: Saved Ada Lovelace (${text.length} note chars)`;
  const { state, payload, images } = await run(base([
    { op: 'click', name: 'increment', target: { automationId: 'increment' } },
    { op: 'wait', until: { text: 'Count: 1' }, timeoutMs: 800, intervalMs: 20 },
    { op: 'fill', target: 'Name', text: 'Ada Lovelace' },
    { op: 'fill', target: { automationId: 'notes' }, text },
    { op: 'click', target: 'save' },
    { op: 'wait', until: { text: saved }, timeoutMs: 800, intervalMs: 20 },
    { op: 'observe', show: true, include: 'Count:|Status:' },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.fields.name, 'Ada Lovelace');
  assert.equal(state.fields.notes, text);
  assert.equal(state.status, saved);
  assert.equal(state.count, 1);
  assert.equal(images.length, 0);
  assert.ok(state.log.some(entry => entry.op === 'invoke' && entry.id === '1/increment'));
  assert.ok(state.log.some(entry => entry.op === 'invoke' && entry.id === '1/save'));
  const setValues = state.log.filter(entry => entry.op === 'setValue');
  assert.equal(setValues.length, 2);
  assert.ok(setValues.some(entry => entry.id === '1/name' && entry.value === 'Ada Lovelace'));
  assert.equal(state.log.some(entry => entry.op === 'typeText'), false, 'happy-path fill should not need typing');
  assert.equal(payload.steps[2].via, 'setValue');
  assert.equal(payload.steps[3].via, 'setValue');
  assert.equal(payload.observation.nodeCount >= 15, true);
  assert.ok(payload.observation.lines.some(line => line.includes('Count: 1')));
  assert.ok(payload.observation.lines.some(line => line.includes(saved)));
  assert.equal(payload.stats.steps, 7);
  assert.equal(payload.stats.actions, 4);
  assert.ok(payload.stats.reads >= 5);
  assert.equal(payload.stats.fullReads + payload.stats.diffReads, payload.stats.reads);
  assert.ok(payload.timing.totalMs >= 0);
  assert.ok(payload.timing.appSelectMs >= 0);
  assert.equal(payload.timing.readMs + payload.timing.diffReadMs + payload.timing.actionMs + payload.timing.waitMs + payload.timing.screenshotMs <= payload.timing.totalMs + 25, true);
  assert.equal(payload.timing.actionsByKind.invoke.count, 2);
  assert.equal(payload.timing.actionsByKind.setValue.count, 2);
  assert.ok(payload.timing.actionsByKind.setValue.ms >= 0);
  assert.equal(payload.steps[0].timing.fullReads, 1);
  assert.ok(payload.steps[0].timing.fullReadMs >= 0);
  assert.ok(payload.steps[0].timing.actionMs >= 0);
  const formatted = formatSuccess(payload);
  assert.match(formatted, /read \d+ms\/\d+/);
  assert.match(formatted, /invoke 2×/);
  assert.match(formatted, /setValue 2×/);
});

test('fill falls back to focus + replace + typeText when setValue does not stick', async () => {
  const { state, payload } = await run(base([
    { op: 'fill', target: { automationId: 'stubborn' }, text: 'works anyway' },
    { op: 'wait', until: { text: 'works anyway' }, timeoutMs: 300, intervalMs: 20 },
  ], { locateTimeoutMs: 600, pollMs: 20 }));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.fields.stubborn, 'works anyway');
  const ops = state.log.filter(entry => ['setValue', 'click', 'pressKey', 'typeText'].includes(entry.op));
  assert.equal(ops[0].op, 'setValue');
  assert.ok(ops.some(entry => entry.op === 'typeText' && entry.text === 'works anyway'));
  assert.ok(ops.some(entry => entry.op === 'pressKey' && entry.key === 'a' && entry.modifiers.includes('ctrl')));
  assert.match(payload.steps[0].detail, /setValue did not stick/);
  assert.match(payload.steps[0].detail, /typeText/);
});

test('fill never claims verified success when verification is impossible; verify:false is explicit', async () => {
  const strictSet = await run(base([
    { op: 'fill', target: { automationId: 'stubborn' }, text: 'must be confirmed', method: 'set' },
  ], { locateTimeoutMs: 600, pollMs: 20 }));
  assert.equal(strictSet.payload.ok, false);
  assert.equal(strictSet.payload.error.code, 'FILL_UNVERIFIED');
  assert.match(strictSet.payload.error.message, /could not be verified/);
  assert.equal(strictSet.state.fields.stubborn, '');

  const unverifiedSet = await run(base([
    { op: 'fill', target: { automationId: 'stubborn' }, text: 'accepted without confirmation', method: 'set', verify: false },
  ]));
  assert.equal(unverifiedSet.payload.ok, true, JSON.stringify(unverifiedSet.payload.error));
  assert.match(unverifiedSet.payload.steps[0].detail, /\(unverified\)/);
  assert.ok(unverifiedSet.state.log.some(entry => entry.op === 'setValue'));

  const unknownTyped = await run(base([
    { op: 'fill', target: { role: 'Edit', name: 'Twin', nth: 0 }, text: 'ambiguous identity', method: 'type' },
  ], { locateTimeoutMs: 600, pollMs: 20 }));
  assert.equal(unknownTyped.payload.ok, false);
  assert.equal(unknownTyped.payload.error.code, 'FILL_UNVERIFIED');
  assert.match(unknownTyped.payload.error.message, /could not be verified/);
  assert.equal(unknownTyped.state.fields.twin1, 'ambiguous identity');

  const unverifiedTyped = await run(base([
    { op: 'fill', target: { role: 'Edit', name: 'Twin', nth: 0 }, text: 'accepted unverified', method: 'type', verify: false },
  ]));
  assert.equal(unverifiedTyped.payload.ok, true, JSON.stringify(unverifiedTyped.payload.error));
  assert.equal(unverifiedTyped.state.fields.twin1, 'accepted unverified');
  assert.match(unverifiedTyped.payload.steps[0].detail, /\(unverified\)/);
});

test('fill method paste uses the paste route and verifies long text', async () => {
  const longText = 'A'.repeat(140);
  const { state, payload } = await run(base([
    { op: 'fill', target: { automationId: 'notes' }, text: longText, method: 'paste' },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.fields.notes, longText);
  assert.ok(state.log.some(entry => entry.op === 'paste' && entry.text === longText));
  assert.equal(state.log.some(entry => entry.op === 'setValue'), false);
  assert.match(payload.steps[0].detail, /paste/);
});

test('an already focused field uses the fast keyboard replace route and press skips a redundant focus click', async () => {
  const { state, payload } = await run(base([
    { op: 'click', name: 'focus name field', target: { automationId: 'name' }, mode: 'pointer' },
    { op: 'fill', name: 'replace focused field', target: { automationId: 'name' }, text: 'Focused Path' },
    { op: 'press', name: 'submit from focused field', target: { automationId: 'name' }, key: 'Enter' },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.fields.name, 'Focused Path');
  assert.equal(state.enterCount, 1);
  const clicks = state.log.filter(entry => entry.op === 'click' && entry.id === '1/name');
  assert.equal(clicks.length, 1, 'fill and press should not click an already focused field again');
  assert.equal(state.log.some(entry => entry.op === 'setValue'), false);
  assert.ok(state.log.some(entry => entry.op === 'typeText' && entry.text === 'Focused Path'));
  assert.equal(payload.steps[1].via, 'focused+typeText');
  assert.equal(payload.steps[2].via, 'focused+pressKey');
  assert.match(payload.steps[1].detail, /focused\+typeText|typeText Edit "Name"/);
});

test('a focused press invalidates the cached tree so the next locator observes fresh state', async () => {
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'name' }, mode: 'pointer' },
    { op: 'fill', target: { automationId: 'name' }, text: 'before tab' },
    { op: 'press', target: { automationId: 'name' }, key: 'Tab' },
    { op: 'click', target: { automationId: 'increment' } },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  const tabAt = state.log.findIndex(entry => entry.op === 'pressKey' && entry.key === 'Tab');
  const invokeAt = state.log.findIndex((entry, index) => index > tabAt && entry.op === 'invoke' && entry.id === '1/increment');
  assert.ok(tabAt >= 0 && invokeAt > tabAt);
  assert.ok(state.log.slice(tabAt + 1, invokeAt).some(entry => entry.op === 'getAccessibilityTree'),
    'pressKey(Tab) on a focused target must force a fresh read before the next locator click');
});

test('click auto keeps UIA Invoke when explicit neutral pointer defaults are supplied', async () => {
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'increment' }, mode: 'auto', button: 'left', count: 1, holdMs: 0, useSystemInput: false },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.ok(state.log.some(entry => entry.op === 'invoke' && entry.id === '1/increment'));
  assert.equal(state.log.some(entry => entry.op === 'click'), false);
  assert.equal(payload.steps[0].via, 'invoke');
});

test('fill advance sends Tab after verification, so the next focused field needs no focus click', async () => {
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'name' }, mode: 'pointer' },
    { op: 'fill', target: { automationId: 'name' }, text: 'Ada Lovelace', advance: 'tab' },
    { op: 'fill', target: { automationId: 'notes' }, text: 'Next field without a click' },
    { op: 'press', key: 'Enter', repeat: 2 },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.fields.name, 'Ada Lovelace');
  assert.equal(state.fields.notes, 'Next field without a click');
  assert.equal(state.enterCount, 2);
  const notesClicks = state.log.filter(entry => entry.op === 'click' && entry.id === '1/notes');
  assert.equal(notesClicks.length, 0, 'advance:tab should make the next field already focused');
  assert.equal(payload.steps[1].via, 'focused+typeText');
  assert.match(payload.steps[1].detail, /advance tab/);
  assert.equal(payload.steps[2].via, 'focused+typeText');
  assert.ok(state.log.some(entry => entry.op === 'pressKey' && entry.key === 'Tab'));
  assert.equal(payload.timing.actionsByKind.pressKey.count, 5, 'both Ctrl+A presses, the Tab advance, and Enter ×2 are timed individually');
});

test('press keys executes a bounded keyboard macro without extra model steps or focus clicks', async () => {
  const { state, payload } = await run(base([
    { op: 'press', keys: [{ key: 'Tab' }, { key: 'Tab' }, { key: 'Enter', repeat: 2 }, { key: 'a', modifiers: ['ctrl'] }] },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(payload.steps[0].via, 'keyboard-macro');
  assert.match(payload.steps[0].detail, /keyboard macro \[Tab, Tab, Enter ×2, Ctrl\+A\]/);
  assert.equal(state.enterCount, 2);
  const presses = state.log.filter(entry => entry.op === 'pressKey').map(entry => [entry.key, entry.modifiers]);
  assert.deepEqual(presses, [['Tab', []], ['Tab', []], ['Enter', []], ['Enter', []], ['a', ['ctrl']]]);
  assert.equal(payload.timing.actionsByKind.pressKey.count, 5);
  assert.equal(payload.timing.actionsByKind.pressKey.ms >= 0, true);
  assert.equal(state.log.some(entry => entry.op === 'click'), false);
});

test('waitMode poll/events/auto select the documented watch strategy', async () => {
  const polled = await run(base([
    { op: 'click', target: { automationId: 'delayed' } },
    { op: 'wait', until: { text: 'Ready after delay' }, timeoutMs: 1200, intervalMs: 20, waitMode: 'poll' },
  ]), { delayedMs: 70 });
  assert.equal(polled.payload.ok, true, JSON.stringify(polled.payload.error));
  assert.equal(polled.state.log.some(entry => entry.op === 'getAccessibilityTree' && entry.showDiff === true), false);
  assert.equal(polled.payload.stats.eventWaits, 0);
  assert.match(polled.payload.steps[1].detail, /satisfied: text/);
  assert.doesNotMatch(polled.payload.steps[1].detail, /event-driven/);

  const autoLong = await run(base([
    { op: 'click', target: { automationId: 'delayed' } },
    { op: 'wait', until: { text: 'Ready after delay' }, timeoutMs: 1200, intervalMs: 20 },
  ]), { delayedMs: 50 });
  assert.equal(autoLong.payload.ok, true, JSON.stringify(autoLong.payload.error));
  assert.equal(autoLong.state.log.some(entry => entry.op === 'getAccessibilityTree' && entry.showDiff === true), false, 'auto keeps the measured-fast full polling path');
  assert.equal(autoLong.payload.stats.eventWaits, 0);
  assert.doesNotMatch(autoLong.payload.steps[1].detail, /event-driven/);

  const forcedEvents = await run(base([
    { op: 'click', target: { automationId: 'delayed' } },
    { op: 'wait', until: { text: 'Ready after delay' }, timeoutMs: 250, waitMode: 'events' },
  ]), { delayedMs: 40 });
  assert.equal(forcedEvents.payload.ok, true, JSON.stringify(forcedEvents.payload.error));
  assert.ok(forcedEvents.payload.stats.eventWaits >= 1);
  assert.ok(forcedEvents.payload.stats.diffReads >= 1);
  assert.match(forcedEvents.payload.steps[1].detail, /event-driven/);
});

test('event-driven waits time out cleanly and never mistake notifications for full snapshots', async () => {
  const { payload, state } = await run(base([
    { op: 'wait', until: { text: 'This state never arrives' }, timeoutMs: 180, waitMode: 'events' },
  ]));
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'WAIT_TIMEOUT');
  assert.match(payload.error.message, /Timed out after 180 ms/);
  assert.ok(payload.stats.diffReads >= 1);
  const diffEntries = state.log.filter(entry => entry.op === 'getAccessibilityTree' && entry.showDiff === true);
  assert.ok(diffEntries.length >= 1);
  assert.ok(diffEntries.some(entry => entry.__mockResult === 'none'));
});

test('event-driven waits fall back to bounded polling when a provider ignores showDiff', async () => {
  const { payload, state } = await run(base([
    { op: 'click', target: { automationId: 'delayed' } },
    { op: 'wait', until: { text: 'Ready after delay' }, timeoutMs: 800, waitMode: 'events', intervalMs: 20 },
  ]), { delayedMs: 60, ignoreShowDiff: true });
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.status, 'Status: Ready after delay');
  assert.equal(payload.stats.diffReads, 0);
  assert.doesNotMatch(payload.steps[1].detail, /event-driven/);
});

test('wait polls through a delayed UI transition and expect confirms without another delay', async () => {
  const started = Date.now();
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'delayed' } },
    { op: 'wait', until: { text: 'Ready after delay' }, timeoutMs: 1200, intervalMs: 20, waitMode: 'events' },
    { op: 'expect', until: { text: 'Status: Ready after delay' } },
    { op: 'expect', until: { text: 'Status: Working', absent: true } },
  ]), { delayedMs: 90 });
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.status, 'Status: Ready after delay');
  assert.ok(Date.now() - started >= 80);
  assert.equal(payload.stats.waits, 3);
  assert.match(payload.steps[1].detail, /satisfied: text "Ready after delay"/);
  assert.match(payload.steps[1].detail, /event-driven/);
  assert.match(payload.steps[2].detail, /confirmed:/);
  assert.ok(payload.stats.eventWaits >= 1);
  assert.ok(payload.stats.diffReads >= 1);
  assert.ok(state.log.some(entry => entry.op === 'getAccessibilityTree' && entry.showDiff === true));
});

test('ambiguous locators fail with candidates, nth disambiguates, and fill prefers the writable Edit over matching Text', async () => {
  const ambiguous = await run(base([{ op: 'click', target: 'Duplicate' }]));
  assert.equal(ambiguous.payload.ok, false);
  assert.equal(ambiguous.payload.error.code, 'LOCATOR_AMBIGUOUS');
  assert.equal(ambiguous.payload.error.step, 1);
  assert.equal(ambiguous.state.log.some(entry => entry.op === 'invoke'), false);
  assert.ok(ambiguous.payload.error.candidates.some(line => line.includes('dup-first')));
  assert.ok(ambiguous.payload.error.candidates.some(line => line.includes('dup-second')));

  const nth = await run(base([{ op: 'click', target: { name: 'Duplicate', nth: 1 } }]));
  assert.equal(nth.payload.ok, true, JSON.stringify(nth.payload.error));
  assert.equal(nth.state.status, 'Status: Second duplicate');
  assert.deepEqual(nth.state.log.find(entry => entry.op === 'invoke'), { op: 'invoke', id: '1/dup2' });

  const preferred = await run(base([{ op: 'fill', target: 'Name', text: 'Grace Hopper' }]));
  assert.equal(preferred.payload.ok, true, JSON.stringify(preferred.payload.error));
  assert.equal(preferred.state.fields.name, 'Grace Hopper');
  assert.ok(preferred.state.log.some(entry => entry.op === 'setValue' && entry.id === '1/name'));
});

test('pattern action, focus-and-press, scroll, and stable wait are supported', async () => {
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'toggle' }, action: 'Toggle.Toggle' },
    { op: 'expect', until: { text: 'Status: Toggled' } },
    { op: 'press', target: { automationId: 'name' }, key: 'x', modifiers: ['shift'] },
    { op: 'scroll', direction: 'down', lines: 4 },
    { op: 'wait', until: { stableMs: 120 }, timeoutMs: 800, intervalMs: 20, waitMode: 'events' },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(state.toggled, true);
  assert.ok(state.log.some(entry => entry.op === 'performAction' && entry.action === 'Toggle.Toggle'));
  assert.ok(state.log.some(entry => entry.op === 'pressKey' && entry.key === 'x' && entry.modifiers.includes('shift')));
  assert.deepEqual(state.lastScroll, { x: 500, y: 500, relative: true, deltaLinesX: 0, deltaLinesY: -4 });
  assert.equal(payload.steps[4].via, 'wait');
  assert.match(payload.steps[4].detail, /event-driven/);
  assert.ok(payload.stats.eventWaits >= 1);
  assert.ok(payload.stats.diffReads >= 1);
});

test('failure preserves completed steps, the failed step number, nearby candidates, and no replay', async () => {
  const { state, payload } = await run(base([
    { op: 'click', target: { automationId: 'increment' } },
    { op: 'wait', until: { text: 'Count: 1' }, timeoutMs: 300, intervalMs: 20 },
    { op: 'expect', name: 'impossible', until: { text: 'This text never appears' } },
  ]));
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'EXPECTATION_FAILED');
  assert.equal(payload.error.step, 3);
  assert.equal(payload.error.name, 'impossible');
  assert.equal(payload.steps.length, 2);
  assert.equal(state.count, 1);
  assert.ok(Array.isArray(payload.error.candidates) && payload.error.candidates.length > 0);
  const rendered = formatFailure(payload);
  assert.match(rendered, /DeepDive failed at step 3 \(expect \[impossible\]\) \[EXPECTATION_FAILED\]/);
  assert.match(rendered, /Completed steps:\n1\. click/);
  assert.match(rendered, /No failed action was replayed automatically/);
});

test('locator timeout reports missing target candidates without inventing success', async () => {
  const { payload, state } = await run(base([
    { op: 'click', target: { automationId: 'not-there' } },
  ], { locateTimeoutMs: 120, pollMs: 20 }));
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'LOCATOR_NOT_FOUND');
  assert.match(payload.error.message, /within 120 ms/);
  assert.ok(payload.error.candidates.some(line => line.includes('Button "Increment"')));
  assert.equal(state.log.some(entry => entry.op === 'invoke'), false);
});

test('observe returns bounded evidence and only show:true screenshots are attached', async () => {
  const { payload, images } = await run(base([
    { op: 'observe', show: true, include: 'automationId="(save|stubborn)"', details: true },
    { op: 'screenshot' },
    { op: 'screenshot', show: false },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(images.length, 1);
  assert.equal(images[0].width, 800);
  assert.equal(images[0].height, 600);
  assert.equal(payload.stats.screenshots, 2);
  assert.equal(payload.observation.nodeCount >= 15, true);
  assert.equal(payload.observation.step, 1);
  assert.equal(payload.observation.lines.length, 2);
  assert.ok(payload.observation.lines.some(line => line.includes('Button "Save"')));
  const text = formatSuccess(payload, { imageCount: images.length });
  assert.match(text, /DeepDive completed:/);
  assert.match(text, /Observation from step 1/);
  assert.match(text, /Attached 1 screenshot image/);
  assert.match(text, /Work: 3 step\(s\) in one call/);
});

test('an observation taken before a later mutation is not returned as final evidence', async () => {
  const { payload } = await run(base([
    { op: 'observe', show: true },
    { op: 'click', target: { automationId: 'increment' } },
  ]));
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(payload.observation, undefined);
  const text = formatSuccess(payload);
  assert.equal(text.includes('Observation from step 1'), false);
  assert.equal(text.includes('Status: Idle'), false);
});

test('window selection: ambiguity is rejected and an explicit selector picks the intended window', async () => {
  const windows = [
    { windowId: 'mock-1', title: 'DeepDive Fixture', bounds: { x: 10, y: 20, width: 800, height: 600 }, isOnScreen: true },
    { windowId: 'mock-2', title: 'Other Scratch', bounds: { x: 0, y: 0, width: 400, height: 300 }, isOnScreen: true },
  ];
  const ambiguous = await run(base([{ op: 'observe' }], { window: undefined }), { windows });
  assert.equal(ambiguous.payload.ok, false);
  assert.equal(ambiguous.payload.error.code, 'WINDOW_AMBIGUOUS');
  assert.match(ambiguous.payload.error.message, /DeepDive Fixture/);
  assert.match(ambiguous.payload.error.message, /Other Scratch/);

  const selected = await run(base([{ op: 'observe' }], { window: 'Scratch' }), { windows });
  assert.equal(selected.payload.ok, true, JSON.stringify(selected.payload.error));
  assert.equal(selected.payload.window.id, 'mock-2');
  assert.ok(selected.state.log.some(entry => entry.op === 'getWindow' && entry.windowId === 'mock-2'));
});

test('locked sessions and missing windows fail before any input is dispatched', async () => {
  const lockedMock = createMockCua();
  lockedMock.state.capabilities.sessionLocked = true;
  const locked = await engineMain(lockedMock.cua, normalizePlan(base([{ op: 'click', target: 'Save' }])), () => {});
  assert.equal(locked.payload.ok, false);
  assert.equal(locked.payload.error.code, 'SESSION_LOCKED');
  assert.equal(lockedMock.state.log.some(entry => entry.op === 'getApp'), false);
  assert.equal(lockedMock.state.log.some(entry => entry.op === 'invoke'), false);

  const empty = await run(base([{ op: 'observe' }]), { windows: [] });
  assert.equal(empty.payload.ok, false);
  assert.equal(empty.payload.error.code, 'NO_WINDOWS');
});

test('normalizePlan applies defaults and rejects malformed or ambiguous plans with actionable messages', () => {
  const plan = normalizePlan(base([{ op: 'observe' }]));
  assert.equal(plan.timeoutMs, DEFAULTS.timeoutMs);
  assert.equal(plan.locateTimeoutMs, DEFAULTS.locateTimeoutMs);
  assert.equal(plan.pollMs, DEFAULTS.pollMs);
  assert.equal(plan.maxElements, DEFAULTS.maxElements);
  assert.equal(plan.maxDepth, DEFAULTS.maxDepth);
  assert.equal(plan.waitMode, 'auto');
  assert.equal(plan.steps[0].op, 'observe');
  const shorthand = normalizePlan(base([{ op: 'click', target: { text: 'Save', nth: 0 } }]));
  assert.deepEqual(shorthand.steps[0].target, { text: 'Save', match: 'contains', nth: 0 });
  const macros = normalizePlan(base([
    { op: 'fill', target: 'Name', text: 'Ada', advance: 'tab' },
    { op: 'press', keys: [{ key: 'Tab' }, { key: 'Enter', repeat: 2, modifiers: [] }] },
    { op: 'wait', until: { text: 'Ready' }, waitMode: 'events' },
  ], { waitMode: 'auto' }));
  assert.equal(macros.steps[0].advance, 'tab');
  assert.deepEqual(macros.steps[1].keys, [
    { key: 'Tab', repeat: 1 },
    { key: 'Enter', modifiers: [], repeat: 2 },
  ]);
  assert.equal(macros.steps[2].waitMode, 'events');

  const bad = [
    [{ ...base([]), steps: [] }, /1–40/],
    [base([{ op: 'teleport' }]), /op must be one of/],
    [base([{ op: 'observe', nonsense: true }]), /unknown field\(s\) "nonsense"/],
    [base([{ op: 'click' }]), /target is required/],
    [base([{ op: 'click', target: 'Save', argument: 1 }]), /argument requires action/],
    [base([{ op: 'click', target: 'Save', count: 2, button: 'right' }]), /double-click with the left button/],
    [base([{ op: 'click', target: { nth: 0 } }]), /needs at least one matching field/],
    [base([{ op: 'fill', target: 'Name', text: 'x', method: 'teleport' }]), /method must be one of/],
    [base([{ op: 'press', key: 'x', modifiers: ['win'] }]), /is not a supported modifier/],
    [base([{ op: 'press', key: 'x', modifiers: ['ctrl', 'control'] }]), /duplicate modifier/],
    [base([{ op: 'press' }]), /exactly one of key or keys/],
    [base([{ op: 'press', key: 'x', keys: [{ key: 'Tab' }] }]), /exactly one of key or keys/],
    [base([{ op: 'press', keys: [] }]), /1–20 key chords/],
    [base([{ op: 'press', key: 'Tab', repeat: 21 }]), /between 1 and 20/],
    [base([{ op: 'press', keys: [{ key: 'Enter', repeat: 20 }, { key: 'Tab', repeat: 11 }] }]), /limit 30/],
    [base([{ op: 'press', keys: [{ key: 'Tab' }], modifiers: ['ctrl'] }]), /belong inside each keys/],
    [base([{ op: 'fill', target: 'Name', text: 'x', advance: 'jump' }]), /advance must be one of/],
    [base([{ op: 'wait', until: { text: 'x' }, waitMode: 'telepathy' }]), /waitMode must be one of/],
    [{ ...base([{ op: 'observe' }]), waitMode: 'telepathy' }, /waitMode must be one of/],
    [base([{ op: 'wait', until: {} }]), /needs at least one condition/],
    [base([{ op: 'wait', until: { absent: true } }]), /absent only applies/],
    [base([{ op: 'observe', include: '[' }]), /not a valid regular expression/],
    [base([{ op: 'fill', target: 'Name', text: 'x'.repeat(20001) }]), /20001 characters|20000/],
    [{ ...base([{ op: 'observe' }]), extra: 1 }, /unknown field\(s\) "extra"/],
    [{ ...base([{ op: 'observe' }]), app: '' }, /at least 1|between 1|must be/],
    [{ ...base([{ op: 'observe' }]), window: {} }, /must include id, title, or both/],
  ];
  for (const [args, pattern] of bad) {
    assert.throws(() => normalizePlan(args), error => error instanceof DeepDiveInputError && pattern.test(error.message), JSON.stringify(args).slice(0, 180));
  }
});

test('program serialization and payload extraction preserve the last valid DeepDive payload', () => {
  const plan = normalizePlan(base([{ op: 'observe' }]));
  const program = buildProgram(plan);
  assert.match(program, /await \(async \(\) => \{/);
  assert.match(program, /const __deepdiveEngine = \(async function engineMain/);
  assert.ok(program.includes(PAYLOAD_MARKER));
  assert.ok(program.includes('for (const __deepdiveImage of __deepdiveOut.images) inspect(__deepdiveImage);'));

  const first = { ok: false, error: { message: 'old' } };
  const second = { ok: true, steps: [], timing: { totalMs: 1 }, stats: {} };
  const content = [
    { type: 'image', attachment: { attachmentId: 'img' } },
    { type: 'text', text: `debug line\n${PAYLOAD_MARKER}${JSON.stringify(first)}` },
    { type: 'text', text: `generated output ${PAYLOAD_MARKER}${JSON.stringify(second)}\n(program finished)` },
    { type: 'text', text: `${PAYLOAD_MARKER}{not json}` },
  ];
  assert.deepEqual(extractPayload(content), second);
  assert.equal(extractPayload(content.filter(block => block.type !== 'text')), undefined);
  assert.equal(extractPayload(undefined), undefined);
});

test('Host tool runs cua_run_code, forwards summary plus images, and preserves nested call logging identity', async () => {
  const payload = {
    ok: true,
    description: 'Open a note',
    app: 'mock-app',
    window: { id: 'w1', title: 'Scratch' },
    steps: [{ n: 1, op: 'observe', ms: 5, detail: 'observed 3 element(s)', via: 'observe' }],
    stats: { steps: 1, actions: 0, reads: 1, waits: 0, screenshots: 0 },
    timing: { totalMs: 5, readMs: 4, actionMs: 0, waitMs: 0, screenshotMs: 0 },
  };
  const image = { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 123, width: 20, height: 10 } };
  const calls = [];
  let getArgs;
  const ctx = {
    tools: {
      get(name, scope) {
        getArgs = { name, scope };
        return name === 'cua_run_code' ? { name } : undefined;
      },
      async execute(input) {
        calls.push(input);
        return {
          results: [{ callId: input.calls[0].id, result: { isError: false, value: null, content: [{ type: 'text', text: `noise\n${PAYLOAD_MARKER}${JSON.stringify(payload)}` }, image] } }],
          additionalContexts: [],
          concluded: false,
        };
      },
    },
  };
  const tool = createDeepDiveTool(ctx);
  assert.equal(tool.name, 'deepdive_run');
  assert.equal(tool.isConcurrencySafe?.({}), false);
  const args = base([{ op: 'observe' }]);
  const exec = { agent: { id: 'agent-1' }, callId: 'call-42', signal: new AbortController().signal, host: undefined };
  const value = await tool.execute(args, exec);
  assert.equal(getArgs.name, 'cua_run_code');
  assert.equal(getArgs.scope, exec.agent);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, exec.agent);
  assert.equal(calls[0].calls[0].id, 'call-42');
  assert.equal(calls[0].calls[0].name, 'cua_run_code');
  assert.equal(calls[0].log, undefined);
  const nestedArgs = JSON.parse(calls[0].calls[0].arguments);
  assert.equal(nestedArgs.description, args.description);
  assert.equal(nestedArgs.timeoutMs, 90000);
  assert.match(nestedArgs.code, /__DEEPDIVE_RESULT_V1__/);
  assert.equal(value.blocks.length, 2);
  assert.equal(value.blocks[1], image);
  assert.match(value.blocks[0].text, /DeepDive completed: \d+ ms wall \(engine 5 ms\); 1 step\(s\) executed in one tool call/);
  assert.match(value.blocks[0].text, /Attached 1 screenshot image/);
  assert.deepEqual(tool.output.render(args, value), value.blocks);
});

test('Host tool turns a failed DeepDive payload into an error and rejects unavailable compositions', async () => {
  const failed = {
    ok: false,
    window: { id: 'w1', title: 'Scratch' },
    steps: [{ n: 1, op: 'click', ms: 10, detail: 'invoke → Button "Save"', via: 'invoke' }],
    stats: { steps: 1, actions: 1, reads: 1, waits: 0, screenshots: 0 },
    timing: { totalMs: 10, readMs: 3, actionMs: 4, waitMs: 0, screenshotMs: 0 },
    error: { code: 'LOCATOR_NOT_FOUND', step: 2, op: 'click', message: 'No element matched "Missing" within 120 ms', candidates: ['Button "Save" automationId="save"'] },
  };
  const ctx = {
    tools: {
      get: name => name === 'cua_run_code' ? { name } : undefined,
      async execute(input) {
        return {
          results: [{ callId: input.calls[0].id, result: { isError: false, value: null, content: [{ type: 'text', text: PAYLOAD_MARKER + JSON.stringify(failed) }] } }],
          additionalContexts: [],
          concluded: false,
        };
      },
    },
  };
  const tool = createDeepDiveTool(ctx);
  const exec = { agent: { id: 'agent-1' }, callId: 'call-9', signal: new AbortController().signal, host: undefined };
  await assert.rejects(tool.execute(base([{ op: 'click', target: 'Missing' }]), exec), error => {
    assert.match(error.message, /DeepDive failed at step 2 \(click\) \[LOCATOR_NOT_FOUND\]/);
    assert.match(error.message, /Button "Save"/);
    assert.match(error.message, /Completed steps/);
    return true;
  });

  const noCua = createDeepDiveTool({ tools: { get: () => undefined, execute: async () => { throw new Error('must not dispatch'); } } });
  await assert.rejects(noCua.execute(base([{ op: 'observe' }]), exec), /requires a direct cua_run_code/);
  await assert.rejects(noCua.execute(base([{ op: 'observe' }]), { ...exec, agent: undefined }), /agent-owned/);

  const transport = createDeepDiveTool({
    tools: {
      get: () => ({ name: 'cua_run_code' }),
      async execute(input) {
        return { results: [{ callId: input.calls[0].id, result: { isError: true, value: null, error: { message: 'program aborted', info: { name: 'Error', code: 'ABORTED' } }, content: [] } }], additionalContexts: [], concluded: false };
      },
    },
  });
  await assert.rejects(transport.execute(base([{ op: 'observe' }]), exec), /could not finish its cua_run_code program: program aborted/);
});

test('formatting remains readable with no steps and no optional evidence', () => {
  const text = formatSuccess({
    ok: true,
    window: { id: 'w', title: '' },
    steps: [],
    stats: { steps: 0, actions: 0, reads: 0, waits: 0, screenshots: 0 },
    timing: { totalMs: 0, readMs: 0, actionMs: 0, waitMs: 0, screenshotMs: 0 },
  });
  assert.match(text, /Window: "\(untitled\)" \[w\]/);
  assert.match(text, /Timing: total 0 ms/);
  const failure = formatFailure({ error: { code: 'X', message: 'broken' }, window: undefined, steps: [], stats: {}, timing: {} });
  assert.match(failure, /DeepDive failed before the first step \[X\]: broken/);
  assert.match(failure, /Window: \(not selected\)/);
});
