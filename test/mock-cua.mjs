/** Deterministic in-memory CUA mock for exercising the DeepDive engine without a desktop. */

function quote(value) {
  return JSON.stringify(String(value));
}

export function createMockCua(options = {}) {
  const state = {
    count: 0,
    fields: { name: '', notes: '', stubborn: '', twin1: '', twin2: '' },
    focused: undefined,
    selectAll: false,
    status: 'Status: Idle',
    delayedMs: options.delayedMs ?? 120,
    log: [],
    reads: 0,
    setValueIgnored: new Set(options.setValueIgnored ?? ['1/stubborn']),
    windows: options.windows ?? [{ windowId: 'mock-1', title: 'DeepDive Fixture', bounds: { x: 10, y: 20, width: 800, height: 600 }, isOnScreen: true }],
    capabilities: { platform: 'windows', sessionLocked: false, methods: ['invoke', 'setValue', 'typeText', 'paste', 'pressKey', 'click', 'scroll', 'screenshot'] },
    readDelayMs: options.readDelayMs ?? 0,
    failRead: options.failRead ?? false,
    ignoreShowDiff: options.ignoreShowDiff ?? false,
    diffArmed: false,
    diffKey: undefined,
    pendingNotifications: [],
    focusOrder: ['1/name', '1/notes', '1/stubborn', '1/twin1', '1/twin2'],
  };

  const record = (op, value) => state.log.push({ op, ...value });
  const notify = text => {
    if (state.diffArmed) state.pendingNotifications.push(text);
  };

  function makeTree() {
    const lines = [
      `- [1/root] Window focused ${quote('DeepDive Fixture')} patterns=["ScrollItem", "Window"] bounds=[10,20,800,600]`,
      `  - [1/heading] Text ${quote('DeepDive Fixture')} = ${quote('DeepDive Fixture')} patterns=["Text"]`,
      `  - [1/name-label] Text ${quote('Name')} = ${quote('Name')} patterns=["Text"]`,
      `  - [1/name] Edit ${state.focused === '1/name' ? 'focused ' : ''}valueWritable=true selectionWritable=true "Name"${state.fields.name === '' ? '' : ` = ${quote(state.fields.name)}`} helpText="Enter a name" automationId="name" patterns=["ScrollItem", "Value", "Text"]`,
      `  - [1/increment] Button "Increment" automationId="increment" patterns=["Invoke", "ScrollItem"]`,
      `  - [1/delayed] Button "Delayed status" automationId="delayed" patterns=["Invoke", "ScrollItem"]`,
      `  - [1/count] Text ${quote(`Count: ${state.count}`)} = ${quote(`Count: ${state.count}`)} automationId="count" patterns=["Text"]`,
      `  - [1/notes-label] Text "Notes" = "Notes" patterns=["Text"]`,
      `  - [1/notes] Edit ${state.focused === '1/notes' ? 'focused ' : ''}valueWritable=true selectionWritable=true "Notes"${state.fields.notes === '' ? '' : ` = ${quote(state.fields.notes)}`} helpText="Write a short note" automationId="notes" patterns=["ScrollItem", "Value", "Text"]`,
      `  - [1/stubborn-label] Text "Stubborn" = "Stubborn" patterns=["Text"]`,
      `  - [1/stubborn] Edit ${state.focused === '1/stubborn' ? 'focused ' : ''}valueWritable=true selectionWritable=true "Stubborn"${state.fields.stubborn === '' ? '' : ` = ${quote(state.fields.stubborn)}`} helpText="Mock ignores setValue" automationId="stubborn" patterns=["Value", "Text"]`,
      `  - [1/twin1] Edit ${state.focused === '1/twin1' ? 'focused ' : ''}valueWritable=true selectionWritable=true "Twin"${state.fields.twin1 === '' ? '' : ` = ${quote(state.fields.twin1)}`} patterns=["Value", "Text"]`,
      `  - [1/twin2] Edit ${state.focused === '1/twin2' ? 'focused ' : ''}valueWritable=true selectionWritable=true "Twin"${state.fields.twin2 === '' ? '' : ` = ${quote(state.fields.twin2)}`} patterns=["Value", "Text"]`,
      `  - [1/save] Button "Save" automationId="save" patterns=["Invoke", "ScrollItem"]`,
      `  - [1/reset] Button "Reset" automationId="reset" patterns=["Invoke", "ScrollItem"]`,
      `  - [1/status] Text ${quote(state.status)} = ${quote(state.status)} automationId="status" patterns=["Text"]`,
      `  - [1/dup1] Button "Duplicate" automationId="dup-first" patterns=["Invoke"]`,
      `  - [1/dup2] Button "Duplicate" automationId="dup-second" patterns=["Invoke"]`,
      `  - [1/toggle] CheckBox "Enable feature" automationId="toggle" patterns=["Toggle"]`,
    ];
    if (state.focused === '1/dup-second') lines.push('  - [1/marker] Text "Second duplicate focused" = "Second duplicate focused" patterns=["Text"]');
    return lines.join('\n');
  }

  function readValueById(id) {
    if (id === '1/name') return state.fields.name;
    if (id === '1/notes') return state.fields.notes;
    if (id === '1/stubborn') return state.fields.stubborn;
    if (id === '1/twin1') return state.fields.twin1;
    if (id === '1/twin2') return state.fields.twin2;
    return undefined;
  }

  function writeValueById(id, value) {
    if (id === '1/name') state.fields.name = value;
    else if (id === '1/notes') state.fields.notes = value;
    else if (id === '1/stubborn') state.fields.stubborn = value;
    else if (id === '1/twin1') state.fields.twin1 = value;
    else if (id === '1/twin2') state.fields.twin2 = value;
  }

  function activate(id) {
    if (id === '1/increment') {
      state.count += 1;
      state.status = `Status: Incremented to ${state.count}`;
    } else if (id === '1/delayed') {
      state.status = 'Status: Working';
      const expected = state.status;
      setTimeout(() => {
        if (state.status === expected) {
          state.status = 'Status: Ready after delay';
          notify('PropertyChanged [status] "Status: Ready after delay"');
        }
      }, state.delayedMs);
    } else if (id === '1/save') {
      const savedName = state.fields.name;
      const savedNotes = state.fields.notes;
      state.status = `Status: Saved ${savedName || '(anonymous)'} (${savedNotes.length} note chars)`;
    } else if (id === '1/reset') {
      state.count = 0;
      state.fields = { name: '', notes: '', stubborn: '', twin1: '', twin2: '' };
      state.status = 'Status: Idle';
    } else if (id === '1/dup1') {
      state.status = 'Status: First duplicate';
    } else if (id === '1/dup2') {
      state.status = 'Status: Second duplicate';
    } else if (id === '1/toggle') {
      state.toggled = true;
      state.status = 'Status: Toggled';
    }
    notify(`ChildrenReordered [${id}] ${state.status}`);
  }

  async function settleRead(opts = {}) {
    state.reads += 1;
    if (state.readDelayMs > 0) await new Promise(resolve => setTimeout(resolve, state.readDelayMs));
    if (state.failRead) throw new Error('mock accessibility read failure');
    if (opts.showDiff === true && !state.ignoreShowDiff) {
      const key = JSON.stringify({ maxElements: opts.maxElements ?? null, maxDepth: opts.maxDepth ?? null, details: opts.details ?? false });
      if (!state.diffArmed || state.diffKey !== key) {
        state.diffArmed = true;
        state.diffKey = key;
        state.pendingNotifications.length = 0;
        return { kind: 'full', text: makeTree() };
      }
      const pending = state.pendingNotifications.splice(0);
      if (pending.length > 0) return { kind: 'changed', text: pending.join('\n') };
      return { kind: 'none', text: 'No UIA notifications received.' };
    }
    state.diffArmed = false;
    state.diffKey = undefined;
    state.pendingNotifications.length = 0;
    return { kind: 'full', text: makeTree() };
  }

  const win = {
    windowId: 'mock-1',
    async getAccessibilityTree(opts) {
      const result = await settleRead(opts);
      record('getAccessibilityTree', { ...opts, __mockResult: result.kind });
      return result.text;
    },
    async getScreenshot() {
      record('getScreenshot', {});
      return { attachmentId: 'mock-image', path: 'mock-screenshot.png', width: 800, height: 600 };
    },
    async invoke(id) {
      record('invoke', { id });
      activate(id);
      return { dispatched: true };
    },
    async performAction(id, action, argument) {
      record('performAction', { id, action, argument });
      activate(id);
      return { dispatched: true };
    },
    async click(id, opts = {}) {
      record('click', { id, ...opts });
      if (readValueById(id) !== undefined) {
        state.focused = id;
        state.selectAll = false;
        notify(`PropertyChanged [focused] ${id}`);
      } else if (options.backgroundClickActivates !== false) {
        activate(id);
      }
      return { dispatched: true };
    },
    async setValue(id, value) {
      record('setValue', { id, value });
      if (!state.setValueIgnored.has(id)) {
        writeValueById(id, value);
        notify(`ValueChanged [${id}] ${value}`);
      }
      return { dispatched: true };
    },
    async typeText(text) {
      record('typeText', { text });
      if (state.focused !== undefined) {
        const current = readValueById(state.focused) ?? '';
        writeValueById(state.focused, state.selectAll ? text : current + text);
        state.selectAll = false;
        notify(`ValueChanged [${state.focused}]`);
      }
      return { dispatched: true };
    },
    async paste(text) {
      record('paste', { text });
      if (state.focused !== undefined) {
        writeValueById(state.focused, text);
        state.selectAll = false;
        notify(`ValueChanged [${state.focused}]`);
      }
      return { dispatched: true };
    },
    async pressKey(key, modifiers = []) {
      record('pressKey', { key, modifiers });
      const mods = modifiers.map(modifier => modifier.toLowerCase());
      if (mods.includes('ctrl') && String(key).toLowerCase() === 'a') {
        state.selectAll = true;
      } else if (key === 'Backspace') {
        if (state.focused !== undefined) {
          writeValueById(state.focused, '');
          notify(`ValueChanged [${state.focused}]`);
        }
        state.selectAll = false;
      } else if (key === 'Tab') {
        const order = state.focusOrder;
        const current = order.indexOf(state.focused);
        const step = mods.includes('shift') ? -1 : 1;
        state.focused = order[(current < 0 ? 0 : current + step + order.length) % order.length];
        state.selectAll = false;
        notify(`PropertyChanged [focused] ${state.focused}`);
      } else if (key === 'Enter') {
        state.enterCount = (state.enterCount ?? 0) + 1;
      }
      return { dispatched: true };
    },
    async scroll(opts) {
      record('scroll', opts);
      state.lastScroll = opts;
      return { dispatched: true };
    },
  };

  const app = {
    appHandle: 'mock-app',
    async getWindows() {
      record('getWindows', {});
      return state.windows;
    },
    async getWindow(windowId) {
      record('getWindow', { windowId });
      if (String(windowId) !== 'mock-1' && options.strictWindows === true) throw new Error(`unknown mock window ${windowId}`);
      return win;
    },
  };

  const cua = {
    async getCapabilities() {
      record('getCapabilities', {});
      return state.capabilities;
    },
    async getApp(selector) {
      record('getApp', { selector });
      return app;
    },
  };

  return { cua, state, win, app };
}
