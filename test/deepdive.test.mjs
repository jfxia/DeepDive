import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test as nodeTest } from 'node:test';

import { engineMain } from '../src/engine.mjs';
import { createOcrHandler, startLocalBridge } from '../src/bridge.mjs';
import { formatFailure, formatPilotFailure, formatPilotSuccess, formatSuccess } from '../src/format.mjs';
import { DEFAULTS, DeepDiveInputError, normalizePlan } from '../src/plan.mjs';
import { createDeepDiveTool } from '../src/plugin.mjs';
import { pilotMain } from '../src/pilot-engine.mjs';
import { buildPilotPrompt, createPilotPolicy, extractJsonObject, interpretPilotDecision, normalizePilotArgs } from '../src/pilot-host.mjs';
import { PAYLOAD_MARKER, buildPilotProgram, buildProgram, extractPayload } from '../src/program.mjs';
import { createMockCua } from './mock-cua.mjs';

async function run(args, mockOptions) {
  const mock = createMockCua(mockOptions);
  const plan = normalizePlan(args);
  const outcome = await engineMain(mock.cua, plan, () => {});
  return { ...mock, plan, ...outcome };
}

const base = (steps, extra = {}) => ({ description: 'Exercise the DeepDive fixture', app: 'mock-app', steps, ...extra });
const never = () => new Promise(() => {});
const TEST_TIMEOUT_MS = 5000;
const test = (name, fn) => nodeTest(name, { timeout: TEST_TIMEOUT_MS }, fn);

function withDeadline(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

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
  assert.deepEqual(state.lastScroll, { x: 500, y: 500, normalized: true, deltaLinesX: 0, deltaLinesY: -4 });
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
  assert.equal(nestedArgs.timeoutMs, 94000);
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

function createDualWindowSession() {
  const first = createMockCua();
  const second = createMockCua();
  second.state.windows = [{
    windowId: 'mock-2', title: 'Second Fixture', bounds: { x: 30, y: 40, width: 800, height: 600 }, isOnScreen: true,
  }];
  second.win.windowId = 'mock-2';
  const app = {
    appHandle: 'dual-app',
    async getWindows() { return [...first.state.windows, ...second.state.windows]; },
    async getWindow(windowId) {
      if (String(windowId) === 'mock-1') return first.win;
      if (String(windowId) === 'mock-2') return second.win;
      throw new Error(`unknown window ${windowId}`);
    },
  };
  const cua = {
    async getCapabilities() { return first.state.capabilities; },
    async getApp() { return app; },
  };
  return { cua, first, second, app };
}

test('named windows keep independent trees and switch implicitly from each step', async () => {
  const session = createDualWindowSession();
  const plan = normalizePlan(base([
    { op: 'click', name: 'increment primary', target: { automationId: 'increment' } },
    { op: 'click', name: 'increment second', window: 'second', target: { automationId: 'increment' } },
    { op: 'click', name: 'increment second again', window: 'second', target: { automationId: 'increment' } },
    { op: 'expect', until: { text: 'Count: 1' } },
    { op: 'expect', window: 'second', until: { text: 'Count: 2' } },
    { op: 'observe', name: 'second evidence', window: 'second', show: true, include: 'Count:' },
    { op: 'click', name: 'increment primary again', target: { automationId: 'increment' } },
    { op: 'observe', name: 'second final evidence', window: 'second', show: true, include: 'Count:' },
  ], {
    window: 'DeepDive Fixture',
    windows: { second: { window: 'Second Fixture' } },
  }));
  assert.equal(plan.windows.second.window, 'Second Fixture');
  const outcome = await engineMain(session.cua, plan, () => {});
  const { payload } = outcome;
  assert.equal(payload.ok, true, JSON.stringify(payload.error));
  assert.equal(session.first.state.count, 2);
  assert.equal(session.second.state.count, 2);
  assert.equal(payload.window.title, 'DeepDive Fixture');
  assert.deepEqual(payload.windows.map(item => item.name), ['main', 'second']);
  assert.equal(payload.windows[1].title, 'Second Fixture');
  assert.equal(payload.steps[1].window, 'second');
  assert.equal(payload.stats.windowsUsed, 2);
  assert.ok(payload.observation.lines.some(line => line.includes('Count: 2')));
  assert.equal(payload.observation.lines.some(line => line.includes('Count: 1')), false);
  const formatted = formatSuccess(payload);
  assert.match(formatted, /click \[window:second\] \[increment second\]/);
  assert.match(formatted, /2 windows/);
});

test('named window arguments are validated before any CUA dispatch', () => {
  assert.throws(() => normalizePlan(base([{ op: 'observe', window: 'missing' }])), /unknown target "missing"/);
  assert.throws(() => normalizePlan(base([{ op: 'observe' }], { windows: { main: { window: 'Other' } } })), /name "main" is reserved/);
  assert.throws(() => normalizePlan(base([{ op: 'observe' }], { windows: { second: {} } })), /needs app, window, or both/);
  assert.throws(() => normalizePlan(base([{ op: 'observe', window: '1bad' }])), /must be "main"/);
  const plan = normalizePlan(base([{ op: 'observe', window: 'second' }], {
    windows: { second: { app: 'other-app', window: { title: 'Other Window' } } },
  }));
  assert.deepEqual(plan.windows.second, { app: 'other-app', window: { title: 'Other Window' } });
  assert.throws(() => normalizePlan(base([{ op: 'observe' }], { vision: 'maybe' })), /vision/);
});

test('vision fallback clicks OCR coordinates only after the accessibility locator misses', async () => {
  const mock = createMockCua();
  let bridgeCalls = 0;
  const bridge = await startLocalBridge(async (url, body) => {
    assert.equal(url, '/vision/ocr');
    bridgeCalls += 1;
    assert.equal(body.path, 'mock-screenshot.png');
    return {
      ok: true, language: 'en', width: 800, height: 600,
      lines: [{
        text: 'Vlsual Only', x: 100, y: 40, width: 105, height: 24,
        words: [
          { text: 'Vlsual', x: 100, y: 40, width: 60, height: 24 },
          { text: 'Only', x: 165, y: 40, width: 40, height: 24 },
        ],
      }],
    };
  });
  try {
    const plan = normalizePlan(base([
      { op: 'click', target: 'Visual Only' },
      { op: 'observe', show: true },
    ], { locateTimeoutMs: 120, pollMs: 20 }));
    plan.visionBridge = { url: bridge.url, token: bridge.token };
    const outcome = await engineMain(mock.cua, plan, () => {});
    assert.equal(outcome.payload.ok, true, JSON.stringify(outcome.payload.error));
    assert.equal(bridgeCalls, 1);
    assert.equal(outcome.payload.steps[0].via, 'vision-click');
    assert.match(outcome.payload.steps[0].detail, /OCR "Vlsual Only" @ \(153,52\)/);
    assert.equal(outcome.payload.stats.visionCalls, 1);
    assert.equal(outcome.payload.stats.visionHits, 1);
    assert.ok(outcome.payload.timing.visionMs >= 0);
    assert.ok(outcome.payload.steps[0].timing.visionMs >= 0);
    const click = mock.state.log.find(entry => entry.op === 'click');
    assert.deepEqual(click.id, [153, 52]);
    const formatted = formatSuccess(outcome.payload);
    assert.match(formatted, /vision-click → OCR/);
    assert.match(formatted, /1 OCR fallback/);
  } finally {
    await bridge.close();
  }

  const disabled = await run(base([{ op: 'click', target: 'Visual Only' }], { vision: 'off', locateTimeoutMs: 120, pollMs: 20 }));
  assert.equal(disabled.payload.ok, false);
  assert.equal(disabled.payload.error.code, 'LOCATOR_NOT_FOUND');
  assert.equal(disabled.payload.stats.visionCalls, 0);
  assert.equal(disabled.state.log.some(entry => entry.op === 'getScreenshot'), false);
});

function createFakeLlm(replies) {
  const calls = [];
  return {
    calls,
    llm: {
      stream(options) {
        calls.push(options);
        const reply = replies.shift();
        if (reply === undefined) throw new Error('fake LLM has no queued reply');
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text: reply };
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    },
  };
}

test('deepdive_pilot arguments and decision parser reuse bounded plan validation', () => {
  const plan = normalizePilotArgs({ description: 'Pilot fixture', goal: 'Increment and save', app: 'mock-app' });
  assert.equal(plan.maxSteps, 16);
  assert.equal(plan.maxModelCalls, 8);
  assert.equal(plan.observeLimit, 100);
  assert.equal(plan.timeoutMs, 120000);
  assert.equal(plan.vision, 'auto');
  assert.equal(plan.windows, undefined);
  assert.throws(() => normalizePilotArgs({ description: 'x', goal: '', app: 'mock-app' }), /goal/);
  assert.throws(() => normalizePilotArgs({ description: 'x', goal: 'y', app: 'mock-app', maxSteps: 41 }), /maxSteps/);
  assert.throws(() => normalizePilotArgs({ description: 'x', goal: 'y', app: 'mock-app', surprise: true }), /unknown field/);
  assert.throws(() => normalizePilotArgs({ description: 'x', goal: 'y', app: 'mock-app', windows: { second: {} } }), /app, window, or both/);

  const fenced = extractJsonObject('I will do it.\n```json\n{"thought":"go","actions":[]}\n```');
  assert.equal(fenced.thought, 'go');
  assert.throws(() => extractJsonObject('no object here'), /valid JSON object/);
  const action = interpretPilotDecision('{"thought":"fill it","actions":[{"op":"fill","target":"Name","text":"Ada","advance":"tab"}]}', plan, 4);
  assert.equal(action.kind, 'actions');
  assert.equal(action.actions[0].advance, 'tab');
  assert.throws(() => interpretPilotDecision('{"actions":[]}', plan), /1–6 steps/);
  assert.throws(() => interpretPilotDecision(`{"actions":[${Array.from({ length: 7 }, () => '{"op":"observe"}').join(',')}]}`, plan), /1–6 steps/);
  assert.throws(() => interpretPilotDecision('{"actions":[{"op":"click","target":"Go"}]}', plan, 0), /only 0 step/);
  assert.throws(() => interpretPilotDecision('{"actions":[{"op":"click","window":"unknown","target":"Go"}]}', plan), /unknown target "unknown"/);
  const done = interpretPilotDecision('{"thought":"done","done":true,"success":true,"summary":"Count is 1","evidence":"Count: 1"}', plan);
  assert.equal(done.kind, 'done');
  assert.equal(done.success, true);
});

test('pilot policy streams internal decisions, validates actions, accumulates usage, and finishes', async () => {
  const plan = normalizePilotArgs({ description: 'Pilot policy', goal: 'Click Increment once', app: 'mock-app', maxSteps: 3, maxModelCalls: 4 });
  const fake = createFakeLlm([
    'Here is my plan:\n```json\n{"thought":"Increment the counter","actions":[{"op":"click","target":{"automationId":"increment"}}]}\n```',
    '{"thought":"The counter now reads one","done":true,"success":true,"summary":"Incremented once","evidence":"Count: 1"}',
  ]);
  const policy = createPilotPolicy({ ctx: { llm: fake.llm }, plan, selection: { provider: 'fake-provider', model: 'fake-model' }, signal: new AbortController().signal });
  const observation = {
    observation: { window: { id: 'w1', title: 'DeepDive Fixture' }, windows: [], text: { nodeCount: 3, lines: ['- Button "Increment" automationId="increment"'], omitted: 0 } },
    remainingMs: 60000,
  };
  const first = await policy.handle(observation);
  assert.equal(first.type, 'actions');
  assert.equal(first.actions[0].target.automationId, 'increment');
  assert.equal(policy.state.modelCalls, 1);
  assert.equal(policy.state.stepsCommitted, 1);
  assert.equal(fake.calls[0].provider, 'fake-provider');
  assert.match(fake.calls[0].system, /DeepDive Pilot/);
  assert.match(fake.calls[0].messages[0].content[0].text, /Click Increment once/);
  assert.match(fake.calls[0].messages[0].content[0].text, /Button "Increment"/);

  const second = await policy.handle({
    ...observation,
    lastResult: { ok: true, steps: [{ op: 'click', ms: 8, detail: 'invoke → Button "Increment"' }] },
  });
  assert.equal(second.type, 'done');
  assert.equal(second.success, true);
  assert.equal(second.evidence, 'Count: 1');
  assert.equal(policy.state.modelCalls, 2);
  assert.equal(policy.state.stepsExecuted, 1);
  assert.equal(policy.state.done, true);
  assert.equal(policy.state.history[0].result.ok, true);
  assert.match(fake.calls[1].messages[0].content[0].text, /result: ok=true/);
  assert.deepEqual(policy.state.usage, { inputTokens: 20, outputTokens: 10, totalTokens: 30 });

  const prompt = buildPilotPrompt(plan, policy.state, { ...observation, remainingMs: 1234 }, { finalCall: true });
  assert.match(prompt, /THIS IS THE FINAL MODEL CALL/);
  assert.match(prompt, /BUDGET: stepsReserved=1\/3/);
});

test('pilot policy retries malformed JSON and refuses final-call action-only replies', async () => {
  const plan = normalizePilotArgs({ description: 'Pilot retry', goal: 'Click Go', app: 'mock-app', maxSteps: 3, maxModelCalls: 4 });
  const fake = createFakeLlm([
    'I forgot the required JSON.',
    '{"thought":"go","actions":[{"op":"click","target":"Go"}]}',
  ]);
  const policy = createPilotPolicy({ ctx: { llm: fake.llm }, plan, selection: { provider: 'fake', model: 'fake' }, signal: new AbortController().signal });
  const body = { observation: { window: { id: 'w', title: 'Demo' }, windows: [], text: { nodeCount: 1, lines: ['- Button "Go"'], omitted: 0 } }, remainingMs: 60000 };
  const reply = await policy.handle(body);
  assert.equal(reply.type, 'actions');
  assert.equal(policy.state.modelCalls, 2);
  assert.match(fake.calls[1].messages[0].content[0].text, /CORRECTION:/);

  const lastPlan = normalizePilotArgs({ description: 'Pilot final', goal: 'Click Go', app: 'mock-app', maxSteps: 3, maxModelCalls: 1 });
  const lastFake = createFakeLlm(['{"thought":"go","actions":[{"op":"click","target":"Go"}]}']);
  const lastPolicy = createPilotPolicy({ ctx: { llm: lastFake.llm }, plan: lastPlan, selection: { provider: 'fake', model: 'fake' }, signal: new AbortController().signal });
  const refused = await lastPolicy.handle(body);
  assert.equal(refused.type, 'fail');
  assert.match(refused.message, /final model call/);
  assert.equal(lastPolicy.state.stepsCommitted, 0);
  assert.equal(lastPolicy.state.modelCalls, 1);
});

test('pilotMain runs the observe-decide-act loop inside one program and reports a completed goal', async () => {
  const mock = createMockCua();
  const requests = [];
  const bridge = await startLocalBridge(async (url, body) => {
    if (url === '/progress') return { ok: true };
    assert.equal(url, '/pilot/decide');
    requests.push(body);
    if (requests.length === 1) {
      assert.ok(body.observation.text.lines.some(line => line.includes('Increment')));
      return { type: 'actions', actions: [{ op: 'click', target: { automationId: 'increment' } }] };
    }
    assert.equal(body.lastResult.ok, true);
    assert.equal(body.lastResult.steps.length, 1);
    return { type: 'done', success: true, summary: 'Incremented once', evidence: 'Count: 1' };
  });
  try {
    const plan = normalizePilotArgs({
      description: 'Pilot loop', goal: 'Increment once', app: 'mock-app', maxSteps: 3, maxModelCalls: 3, vision: 'off', locateTimeoutMs: 100, pollMs: 20,
    });
    plan.bridge = { url: bridge.url, token: bridge.token };
    const outcome = await pilotMain(mock.cua, plan, () => {}, engineMain);
    assert.equal(outcome.payload.ok, true, JSON.stringify(outcome.payload.error));
    assert.equal(outcome.payload.status, 'done');
    assert.equal(outcome.payload.summary, 'Incremented once');
    assert.equal(outcome.payload.evidence, 'Count: 1');
    assert.equal(mock.state.count, 1);
    assert.equal(outcome.payload.steps.length, 1);
    assert.equal(outcome.payload.steps[0].op, 'click');
    assert.equal(mock.state.log.filter(entry => entry.op === 'getCapabilities').length, 1, 'pilot reuses capabilities across its engine calls');
    assert.equal(mock.state.log.filter(entry => entry.op === 'getApp').length, 1, 'pilot reuses the app handle');
    assert.equal(mock.state.log.filter(entry => entry.op === 'getWindows').length, 1, 'a pinned window id does not re-enumerate windows');
    assert.equal(mock.state.log.filter(entry => entry.op === 'getWindow').length, 1, 'pilot reuses the window handle');
    assert.ok(mock.state.log.filter(entry => entry.op === 'getAccessibilityTree').length >= 3, 'each pilot round still reads a fresh tree');
    assert.equal(requests.length, 2);
    assert.ok(requests[0].remainingMs > 0);
    const formatted = formatPilotSuccess(outcome.payload, { policy: { modelCalls: 2, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 }, history: [] }, hostElapsedMs: 500 });
    assert.match(formatted, /DeepDive Pilot completed/);
    assert.match(formatted, /2 internal model call/);
    assert.match(formatted, /Evidence: Count: 1/);
  } finally {
    await bridge.close();
  }
});

test('pilotMain surfaces a blocked decision and failed action results to the next decision', async () => {
  const mock = createMockCua();
  let calls = 0;
  const bridge = await startLocalBridge(async (url, body) => {
    if (url === '/progress') return { ok: true };
    calls += 1;
    if (calls === 1) return { type: 'actions', actions: [{ op: 'click', target: 'Missing target' }] };
    assert.equal(body.lastResult.ok, false);
    assert.equal(body.lastResult.error.code, 'LOCATOR_NOT_FOUND');
    return { type: 'done', success: false, summary: 'The target is not available' };
  });
  try {
    const plan = normalizePilotArgs({
      description: 'Pilot blocked', goal: 'Click a missing target', app: 'mock-app', maxSteps: 3, maxModelCalls: 3, vision: 'off', locateTimeoutMs: 100, pollMs: 20,
    });
    plan.bridge = { url: bridge.url, token: bridge.token };
    const outcome = await pilotMain(mock.cua, plan, () => {}, engineMain);
    assert.equal(outcome.payload.ok, false);
    assert.equal(outcome.payload.status, 'blocked');
    assert.equal(outcome.payload.error.code, 'PILOT_BLOCKED');
    assert.equal(outcome.payload.steps.length, 0);
    const formatted = formatPilotFailure(outcome.payload, { policy: { modelCalls: 2, usage: {}, history: [] } });
    assert.match(formatted, /DeepDive Pilot blocked \[PILOT_BLOCKED\]/);
    assert.match(formatted, /The target is not available/);
  } finally {
    await bridge.close();
  }
  const code = buildPilotProgram({ description: 'serialize pilot' });
  assert.match(code, /const __deepdivePilot/);
  assert.ok(code.includes(PAYLOAD_MARKER));
});

test('engine heartbeats expose step and native context without carrying typed text', async () => {
  const mock = createMockCua();
  const events = [];
  let complete;
  let setValueStart;
  const completed = new Promise(resolve => { complete = resolve; });
  const setValue = new Promise(resolve => { setValueStart = resolve; });
  const bridge = await startLocalBridge(async (url, body) => {
    assert.equal(url, '/progress');
    events.push(body);
    if (body.phase === 'step-complete') complete(body);
    if (body.phase === 'native-start' && body.nativeKind === 'setValue') setValueStart(body);
    return { ok: true };
  });
  try {
    const plan = normalizePlan(base([
      { op: 'fill', name: 'Enter a private note', target: { automationId: 'notes' }, text: 'PRIVATE-VALUE-42' },
    ]));
    plan.progressBridge = { url: bridge.url, token: bridge.token };
    const outcome = await engineMain(mock.cua, plan, () => {});
    assert.equal(outcome.payload.ok, true, JSON.stringify(outcome.payload.error));
    const [completedEvent, nativeEvent] = await withDeadline(Promise.all([completed, setValue]), 1500, 'engine heartbeats');
    assert.equal(completedEvent.step, 1);
    assert.equal(completedEvent.op, 'fill');
    assert.equal(completedEvent.name, 'Enter a private note');
    assert.equal(nativeEvent.step, 1);
    assert.equal(nativeEvent.op, 'fill');
    assert.equal(nativeEvent.nativeKind, 'setValue');
    assert.equal(nativeEvent.mutating, true);
    for (const event of events) {
      assert.equal(Object.hasOwn(event, 'text'), false);
      assert.equal(Object.hasOwn(event, 'value'), false);
      assert.equal(Object.hasOwn(event, 'locator'), false);
      assert.equal(Object.hasOwn(event, 'target'), false);
      assert.equal(JSON.stringify(event).includes('PRIVATE-VALUE-42'), false);
    }
  } finally {
    await bridge.close();
  }
});

test('a hung native read returns NATIVE_TIMEOUT with step diagnostics inside the workflow budget', async () => {
  const mock = createMockCua();
  mock.win.getAccessibilityTree = never;
  const started = Date.now();
  const outcome = await withDeadline(engineMain(mock.cua, normalizePlan(base([
    { op: 'observe', name: 'Hung read' },
  ], { timeoutMs: 1000, vision: 'off' })), () => {}), 2500, 'hung read');
  const elapsed = Date.now() - started;
  assert.equal(outcome.payload.ok, false);
  assert.equal(outcome.payload.error.code, 'NATIVE_TIMEOUT');
  assert.equal(outcome.payload.error.nativeKind, 'getAccessibilityTree');
  assert.equal(outcome.payload.error.outcome, 'not-completed');
  assert.equal(outcome.payload.error.step, 1);
  assert.equal(outcome.payload.error.op, 'observe');
  assert.equal(outcome.payload.error.name, 'Hung read');
  assert.equal(outcome.payload.steps.length, 0);
  assert.match(outcome.payload.error.message, /read-only call was abandoned/);
  assert.ok(typeof outcome.payload.error.waitedMs === 'number' && outcome.payload.error.waitedMs > 0);
  assert.ok(elapsed < 2000, `hung read took ${elapsed} ms`);
});

test('a hung native action reports an unknown outcome and is never retried', async () => {
  const mock = createMockCua();
  mock.win.invoke = function invoke(id) {
    mock.state.log.push({ op: 'invoke', id });
    return never();
  };
  const started = Date.now();
  const outcome = await withDeadline(engineMain(mock.cua, normalizePlan(base([
    { op: 'click', name: 'Hung invoke', target: { automationId: 'increment' } },
  ], { timeoutMs: 1000, vision: 'off' })), () => {}), 2500, 'hung invoke');
  const elapsed = Date.now() - started;
  assert.equal(outcome.payload.ok, false);
  assert.equal(outcome.payload.error.code, 'ACTION_OUTCOME_UNKNOWN');
  assert.equal(outcome.payload.error.nativeKind, 'invoke');
  assert.equal(outcome.payload.error.outcome, 'unknown');
  assert.equal(outcome.payload.error.step, 1);
  assert.equal(outcome.payload.error.op, 'click');
  assert.match(outcome.payload.error.message, /outcome is unknown; inspect the application state before retrying/);
  assert.equal(outcome.payload.steps.length, 0);
  assert.equal(mock.state.log.filter(entry => entry.op === 'invoke').length, 1);
  assert.match(formatFailure(outcome.payload), /ACTION_OUTCOME_UNKNOWN/);
  assert.match(formatFailure(outcome.payload), /No failed action was replayed automatically/);
  assert.ok(elapsed < 2000, `hung action took ${elapsed} ms`);
});

test('a timed-out app selection reports that the application may still be launching', async () => {
  const mock = createMockCua();
  mock.cua.getApp = function getApp(selector) {
    mock.state.log.push({ op: 'getApp', selector });
    return never();
  };
  const started = Date.now();
  const outcome = await withDeadline(engineMain(mock.cua, normalizePlan(base([
    { op: 'observe', name: 'After app selection' },
  ], { timeoutMs: 1000, vision: 'off' })), () => {}), 2500, 'hung app selection');
  const elapsed = Date.now() - started;
  assert.equal(outcome.payload.ok, false);
  assert.equal(outcome.payload.error.code, 'ACTION_OUTCOME_UNKNOWN');
  assert.equal(outcome.payload.error.nativeKind, 'getApp');
  assert.equal(outcome.payload.error.outcome, 'unknown');
  assert.equal(outcome.payload.error.step, undefined);
  assert.match(outcome.payload.error.message, /outcome is unknown; inspect the application state before retrying/);
  assert.equal(outcome.payload.steps.length, 0);
  assert.equal(mock.state.log.filter(entry => entry.op === 'getApp').length, 1);
  assert.ok(elapsed < 2000, `hung app selection took ${elapsed} ms`);
});

test('a stalled showDiff probe fails with NATIVE_TIMEOUT instead of masking it as a wait timeout', async () => {
  const mock = createMockCua();
  const normalRead = mock.win.getAccessibilityTree.bind(mock.win);
  let stalledProbes = 0;
  mock.win.getAccessibilityTree = opts => {
    if (opts?.showDiff === true) {
      stalledProbes += 1;
      return never();
    }
    return normalRead(opts);
  };
  const started = Date.now();
  const outcome = await withDeadline(engineMain(mock.cua, normalizePlan(base([
    { op: 'wait', name: 'Watch a stalled provider', until: { text: 'Count: 99' }, timeoutMs: 200, waitMode: 'events' },
  ], { timeoutMs: 1000, vision: 'off' })), () => {}), 2000, 'stalled showDiff');
  const elapsed = Date.now() - started;
  assert.equal(outcome.payload.ok, false);
  assert.equal(outcome.payload.error.code, 'NATIVE_TIMEOUT');
  assert.equal(outcome.payload.error.nativeKind, 'getAccessibilityTree');
  assert.equal(outcome.payload.error.outcome, 'not-completed');
  assert.equal(outcome.payload.error.op, 'wait');
  assert.equal(stalledProbes, 1);
  assert.ok(elapsed < 2000, `stalled watch took ${elapsed} ms`);
});

test('Host failure diagnostics include the last bridge progress heartbeat', async () => {
  let posted = false;
  const ctx = {
    tools: {
      get: name => name === 'cua_run_code' ? { name } : undefined,
      async execute(input) {
        const nestedArgs = JSON.parse(input.calls[0].arguments);
        const found = /"progressBridge":(\{[^}]+\})/.exec(nestedArgs.code);
        assert.ok(found, 'the serialized plan carries the progress bridge');
        const bridge = JSON.parse(found[1]);
        const timestamp = Date.now();
        const postProgress = async event => {
          const response = await fetch(`${bridge.url}/progress`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-deepdive-bridge': bridge.token },
            body: JSON.stringify({ run: timestamp, at: timestamp, step: 1, op: 'click', name: 'Save', window: 'main', ...event }),
          });
          assert.equal(response.status, 200);
          await response.arrayBuffer();
        };
        await postProgress({ seq: 2, elapsedMs: 123, phase: 'native-start', nativeKind: 'invoke', mutating: true });
        await postProgress({ seq: 1, elapsedMs: 100, phase: 'step-start' });
        posted = true;
        return {
          results: [{ callId: input.calls[0].id, result: { isError: true, value: null, error: { message: 'program aborted' }, content: [] } }],
          additionalContexts: [],
          concluded: false,
        };
      },
    },
  };
  const exec = { agent: { id: 'agent-progress' }, callId: 'call-progress', signal: new AbortController().signal };
  await assert.rejects(withDeadline(createDeepDiveTool(ctx).execute(base([
    { op: 'click', name: 'Save', target: 'Save' },
  ]), exec), 2000, 'Host progress failure'), error => {
    assert.match(error.message, /Last progress: step 1 \(click: Save\): waiting for native invoke action since engine elapsed 123 ms; heartbeat received \d+ ms ago/);
    return true;
  });
  assert.equal(posted, true);
});

test('Host safety guard returns even when the nested dispatcher ignores cancellation', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let releaseDispatch;
  const ignored = new Promise(resolve => { releaseDispatch = resolve; });
  let markStarted;
  const dispatchStarted = new Promise(resolve => { markStarted = resolve; });
  const ctx = {
    tools: {
      get: name => name === 'cua_run_code' ? { name } : undefined,
      execute(input) {
        markStarted(input);
        return ignored.then(() => ({
          results: [{ callId: input.calls[0].id, result: { isError: true, value: null, error: { message: 'late nested failure' }, content: [] } }],
          additionalContexts: [],
          concluded: false,
        }));
      },
    },
  };
  const exec = { agent: { id: 'agent-safety' }, callId: 'call-safety', signal: new AbortController().signal };
  mock.timers.enable({ apis: ['setTimeout'] });
  let fallbackTimer;
  try {
    const pending = createDeepDiveTool(ctx).execute(base([{ op: 'observe' }], { timeoutMs: 1000 }), exec);
    await dispatchStarted;
    mock.timers.tick(11000);
    const fallback = new Promise(resolve => {
      fallbackTimer = realSetTimeout(() => {
        releaseDispatch();
        resolve('dispatcher settled late');
      }, 1000);
    });
    const outcome = await Promise.race([
      pending.then(value => ({ value }), error => ({ error })),
      fallback,
    ]);
    if (outcome === 'dispatcher settled late') {
      await pending.catch(() => {});
      assert.fail('Host safety guard waited for a dispatcher that ignored cancellation');
    }
    assert.ok(outcome.error);
    assert.match(outcome.error.message, /DeepDive host safety timeout after 11000 ms.*Last progress:/);
  } finally {
    realClearTimeout(fallbackTimer);
    mock.timers.reset();
  }
});

test('a cancellation queued before dispatch does not start the nested tool', async () => {
  const controller = new AbortController();
  let gets = 0;
  let executeCalls = 0;
  const ctx = {
    tools: {
      get(name) {
        if (name !== 'cua_run_code') return undefined;
        gets += 1;
        if (gets === 2) queueMicrotask(() => controller.abort(new Error('cancelled during setup')));
        return { name };
      },
      async execute() {
        executeCalls += 1;
        throw new Error('a cancelled dispatch must not start');
      },
    },
  };
  const exec = { agent: { id: 'agent-queued-cancel' }, callId: 'call-queued-cancel', signal: controller.signal };
  await assert.rejects(withDeadline(createDeepDiveTool(ctx).execute(base([
    { op: 'observe' },
  ]), exec), 2000, 'queued cancellation'), /cancelled before completion/);
  assert.equal(gets, 2);
  assert.equal(executeCalls, 0);
});

test('pilot model timeouts bound silent and stalled streams even when the provider ignores abort', async () => {
  const plan = normalizePilotArgs({ description: 'Pilot model timeout', goal: 'Inspect the window', app: 'mock-app', maxSteps: 3, maxModelCalls: 4 });
  const body = {
    observation: { window: { id: 'w', title: 'Demo' }, windows: [], text: { nodeCount: 1, lines: ['- Button "Go"'], omitted: 0 } },
    remainingMs: 60000,
  };
  const selection = { provider: 'fake', model: 'fake' };
  const silent = {
    llm: {
      stream() {
        return {
          [Symbol.asyncIterator]() { return this; },
          next() { return never(); },
        };
      },
    },
  };
  let policy = createPilotPolicy({
    ctx: silent, plan, selection, signal: new AbortController().signal,
    modelTimeouts: { callMs: 80, firstTokenMs: 20 },
  });
  let started = Date.now();
  let reply = await withDeadline(policy.handle(body), 800, 'silent pilot stream');
  assert.equal(reply.type, 'fail');
  assert.match(reply.message, /produced no output within 20 ms/);
  assert.ok(Date.now() - started < 500);

  let yielded = false;
  const stalledAfterFirstChunk = {
    llm: {
      stream() {
        return {
          [Symbol.asyncIterator]() { return this; },
          next() {
            if (!yielded) {
              yielded = true;
              return Promise.resolve({ done: false, value: { type: 'text-delta', index: 0, text: '{"thought":' } });
            }
            return never();
          },
          return() { return Promise.resolve({ done: true }); },
        };
      },
    },
  };
  policy = createPilotPolicy({
    ctx: stalledAfterFirstChunk, plan, selection, signal: new AbortController().signal,
    modelTimeouts: { callMs: 500, firstTokenMs: 20 },
  });
  started = Date.now();
  reply = await withDeadline(policy.handle({ ...body, remainingMs: 35 }), 800, 'stalled pilot stream');
  assert.equal(reply.type, 'fail');
  const stallLimit = /timed out after (\d+) ms/.exec(reply.message);
  assert.ok(stallLimit, reply.message);
  assert.ok(Number(stallLimit[1]) > 0 && Number(stallLimit[1]) <= 35, reply.message);
  assert.ok(Date.now() - started < 500);

  let attempts = 0;
  const retriesShareTheBudget = {
    llm: {
      stream() {
        attempts += 1;
        const thisAttempt = attempts;
        return (async function* () {
          if (thisAttempt === 1) {
            yield { type: 'block-start', index: 0, blockType: 'text' };
            await new Promise(resolve => setTimeout(resolve, 70));
            yield { type: 'text-delta', index: 0, text: 'not a valid decision' };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          await never();
        })();
      },
    },
  };
  policy = createPilotPolicy({
    ctx: retriesShareTheBudget, plan, selection, signal: new AbortController().signal,
    modelTimeouts: { callMs: 1000, firstTokenMs: 500 },
  });
  started = Date.now();
  reply = await withDeadline(policy.handle({ ...body, remainingMs: 200 }), 800, 'pilot retry budget');
  assert.equal(reply.type, 'fail');
  assert.equal(attempts, 2);
  const remaining = /(?:timed out after|produced no output within) (\d+) ms/.exec(reply.message);
  assert.ok(remaining, reply.message);
  assert.ok(Number(remaining[1]) < 180, `retry reused the original time budget: ${reply.message}`);
  assert.ok(Date.now() - started < 500);

  let preAbortedStreamCalls = 0;
  const preAbortedController = new AbortController();
  preAbortedController.abort(new Error('caller cancelled the pilot test'));
  const preAborted = {
    llm: {
      stream() {
        preAbortedStreamCalls += 1;
        return {
          [Symbol.asyncIterator]() { return this; },
          next() { return never(); },
        };
      },
    },
  };
  policy = createPilotPolicy({
    ctx: preAborted, plan, selection, signal: preAbortedController.signal,
    modelTimeouts: { callMs: 500, firstTokenMs: 20 },
  });
  reply = await withDeadline(policy.handle(body), 500, 'pre-aborted pilot stream');
  assert.equal(reply.type, 'fail');
  assert.match(reply.message, /caller cancelled the pilot test/);
  assert.equal(preAbortedStreamCalls, 0);
  assert.equal(policy.state.modelCalls, 0);
});

test('pilotMain post requests honor the remaining pilot budget', async () => {
  const mock = createMockCua();
  let sawAbort = false;
  let markAborted;
  const aborted = new Promise(resolve => { markAborted = resolve; });
  const bridge = await startLocalBridge(async (url, body, context = {}) => {
    if (url === '/progress') return { ok: true };
    assert.equal(url, '/pilot/decide');
    return await new Promise((_resolve, reject) => {
      const onAbort = () => {
        sawAbort = true;
        markAborted();
        reject(new Error('pilot decision request aborted'));
      };
      if (context.signal?.aborted) onAbort();
      else context.signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  try {
    const plan = normalizePilotArgs({
      description: 'Pilot post budget', goal: 'Inspect the window', app: 'mock-app', maxSteps: 3, maxModelCalls: 3, vision: 'off', timeoutMs: 1200,
    });
    plan.bridge = { url: bridge.url, token: bridge.token };
    const started = Date.now();
    const outcome = await withDeadline(pilotMain(mock.cua, plan, () => {}, engineMain), 2500, 'pilot post budget');
    const elapsed = Date.now() - started;
    assert.equal(outcome.payload.ok, false);
    assert.equal(outcome.payload.status, 'failed');
    await Promise.race([aborted, new Promise(resolve => setTimeout(resolve, 1000))]);
    assert.equal(sawAbort, true, 'the Host decision handler observes the cancelled request');
    assert.ok(elapsed < 2500, `pilot decision timeout took ${elapsed} ms`);
  } finally {
    await bridge.close();
  }
});

test('bridge close aborts in-flight handlers and settles promptly', async () => {
  let startHandler;
  const started = new Promise(resolve => { startHandler = resolve; });
  let handlerSawAbort = false;
  const bridge = await startLocalBridge(async (url, body, context = {}) => {
    if (url === '/progress') return { ok: true };
    startHandler();
    return await new Promise((_resolve, reject) => {
      const onAbort = () => {
        handlerSawAbort = true;
        reject(new Error('bridge handler aborted'));
      };
      if (context.signal?.aborted) onAbort();
      else context.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }, { closeGraceMs: 100 });
  let requestSettled = false;
  const pending = fetch(`${bridge.url}/hold`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-deepdive-bridge': bridge.token },
    body: '{}',
  }).then(() => { requestSettled = true; }, () => { requestSettled = true; });
  await started;
  const closeStarted = Date.now();
  await bridge.close();
  const closeElapsed = Date.now() - closeStarted;
  assert.equal(handlerSawAbort, true);
  assert.ok(closeElapsed < 1000, `bridge close took ${closeElapsed} ms`);
  await pending;
  assert.equal(requestSettled, true);
});

test('the Windows OCR handler passes the Host timeout and abort signal to its child process', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'deepdive-ocr-'));
  const imagePath = path.join(directory, 'screen.png');
  await fs.writeFile(imagePath, 'fake image');
  let startHandler;
  const started = new Promise(resolve => { startHandler = resolve; });
  let seenOptions;
  const controller = new AbortController();
  const handler = createOcrHandler({
    scriptPath: 'ocr-windows.ps1',
    platform: 'win32',
    powershell: 'powershell.exe',
    execFile(command, args, options) {
      seenOptions = options;
      startHandler({ command, args });
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('child process aborted')), { once: true });
      });
    },
  });
  const pending = handler('/vision/ocr', { path: imagePath }, { signal: controller.signal })
    .then(value => ({ ok: true, value }), error => ({ ok: false, error }));
  try {
    await started;
    assert.equal(seenOptions.timeout, 10000);
    assert.equal(seenOptions.signal, controller.signal);
    controller.abort(new Error('test abort'));
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.error.message, /Windows OCR helper failed: child process aborted/);
  } finally {
    controller.abort();
    await pending;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('OCR fallback requests stop at the remaining workflow deadline', async () => {
  const mock = createMockCua();
  let calls = 0;
  const bridge = await startLocalBridge(async (url, body, context = {}) => {
    assert.equal(url, '/vision/ocr');
    calls += 1;
    return await new Promise((_resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(new Error('OCR request aborted')), { once: true });
    });
  });
  try {
    const plan = normalizePlan(base([
      { op: 'click', name: 'OCR budget', target: 'Visual Only' },
    ], { timeoutMs: 1000, locateTimeoutMs: 100, pollMs: 20 }));
    plan.visionBridge = { url: bridge.url, token: bridge.token };
    const started = Date.now();
    const outcome = await withDeadline(engineMain(mock.cua, plan, () => {}), 2000, 'OCR budget');
    const elapsed = Date.now() - started;
    assert.equal(outcome.payload.ok, false);
    assert.equal(outcome.payload.error.code, 'BUDGET_EXHAUSTED');
    assert.equal(outcome.payload.error.op, 'click');
    assert.equal(calls, 1);
    assert.ok(elapsed < 1600, `OCR budget stop took ${elapsed} ms`);
  } finally {
    await bridge.close();
  }
});
