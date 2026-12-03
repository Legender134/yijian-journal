'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const { closeApp, handoffToMain } = require('../scripts/lib/electron-harness.cjs');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/smoke.cjs'), 'utf8');
function setup({ close, force } = {}) {
  const data = path.resolve('synthetic');
  const calls = [],
    application = new EventEmitter();
  application.close =
    close ||
    (async () => {
      calls.push('close');
      application.emit('close');
    });
  application.evaluate = async (fn, expected) => {
    calls.push(['force', expected]);
    return fn(
      {
        app: {
          getPath: () => data,
          exit:
            force ||
            (() => {
              application.emit('close');
              calls.push('exit');
            }),
        },
      },
      expected,
    );
  };
  const session = { app: application, appPid: 42, data };
  const closeTest = () => closeApp(session, {
    kill: (pid, signal) => calls.push(['kill', pid, signal]),
    gracefulTimeoutMs: 2,
    forceTimeoutMs: 4,
  });
  return { calls, session, closeTest };
}
test('smoke shutdown preserves the normal acknowledgement path without force', async () => {
  const s = setup();
  await s.closeTest();
  assert.deepEqual(s.calls, ['close']);
  assert.equal(s.session.app, null);
});
test('a refused synthetic quit is bounded, force-closes only its fixture and still fails the test', async () => {
  const s = setup({ close: () => new Promise(() => {}) });
  await assert.rejects(s.closeTest(), /graceful shutdown/);
  assert.deepEqual(s.calls, [['force', s.session.data], 'exit']);
  assert.equal(s.session.app, null);
});
test('a nonresponsive synthetic main process is terminated by its launch identity without reporting success', async () => {
  const s = setup({ close: () => new Promise(() => {}), force: () => new Promise(() => {}) });
  await assert.rejects(s.closeTest(), /graceful shutdown/);
  assert(s.calls.some((r) => Array.isArray(r) && r[0] === 'kill' && r[1] === 42 && r[2] === 'SIGKILL'));
});
test('the first smoke failure is printed before teardown can hide it', () => {
  const catchAt = source.lastIndexOf("console.error('Electron smoke failed before cleanup:'");
  assert(catchAt > 0);
  assert(source.indexOf('await closeApp(session);', catchAt) > catchAt);
});

test.afterEach(() => {
  delete globalThis.smokeHandoffPreparation;
  delete globalThis.smokeNativeHandoff;
});

function handoffSetup({ closed = false, restoreLate = false, delayed = false } = {}) {
  const windows = [];
  let minimized = false;
  const destination = {
    webContents: { getURL: () => 'file:///index.html' },
    minimize: () => {
      minimized = true;
    },
    isVisible: () => !minimized,
    isMinimized: () => minimized,
    isFocused: () => !minimized,
  };
  const companion = new EventEmitter();
  companion.webContents = { getURL: () => 'file:///index.html?compact=1' };
  if (!closed) windows.push(destination);
  windows.push(companion);
  const session = {
    nativeHandoffs: [],
    app: { evaluate: async (fn) => fn({ BrowserWindow: { getAllWindows: () => windows } }) },
  };
  const trigger = {
    click: async () => {
      const handoff = () => {
        if (!restoreLate) {
          if (closed) windows.unshift(destination);
          minimized = false;
        }
        companion.emit('hide');
        if (restoreLate) {
          if (closed) windows.unshift(destination);
          minimized = false;
        }
      };
      if (delayed) setTimeout(handoff, 5);
      else handoff();
    },
  };
  return { session, trigger };
}

test('native handoff regression minimizes an existing main and observes it before hiding the companion', async () => {
  const s = handoffSetup();
  await handoffToMain(s.session, s.trigger);
  assert.equal(s.session.nativeHandoffs[0].preparation, 'minimized');
  assert.equal(s.session.nativeHandoffs[0].atSourceHide.visible, true);
});

test('native acceptance waits for asynchronous first-frame handoff after a click returns', async () => {
  const s = handoffSetup({ closed: true, delayed: true });
  await handoffToMain(s.session, s.trigger);
  assert.equal(s.session.nativeHandoffs[0].atSourceHide.visible, true);
});

test('native handoff regression lets the real click recreate a closed main before source hide', async () => {
  const s = handoffSetup({ closed: true });
  await handoffToMain(s.session, s.trigger);
  assert.equal(s.session.nativeHandoffs[0].preparation, 'closed');
  assert.equal(s.session.nativeHandoffs[0].atSourceHide.visible, true);
});

test('a main restored only after source hide still fails native handoff acceptance', async () => {
  for (const closed of [false, true]) {
    const s = handoffSetup({ closed, restoreLate: true });
    await assert.rejects(handoffToMain(s.session, s.trigger), /visible/);
  }
});

const smokeSource = (name) => fs.readFileSync(path.join(__dirname, '../scripts', name + '-smoke.cjs'), 'utf8');

test('compact launchers observe a late window failure when their click rejects first', async () => {
  for (const [script, page] of [['place-map', 'win'], ['task-completion', 'main']]) {
    const expression = smokeSource(script).match(/\[(?:small|compact)\] = await (Promise\.all\(\[[\s\S]*?\]\));/);
    assert.ok(expression, script);
    const calls = [];
    let rejectWindow;
    const app = { waitForEvent(event) {
      calls.push(event);
      return { then(_resolve, reject) { rejectWindow = reject; } };
    } };
    const button = {
      locator(selector) { calls.push(selector); return this; },
      first() { return this; },
      async click() { throw Error('click failed'); },
    };
    await assert.rejects(vm.runInNewContext(expression[1], { app, [page]: button }), /click failed/);
    assert.deepEqual(calls, ['window', '[data-action="compact"]']);
    assert.equal(typeof rejectWindow, 'function');
    rejectWindow(Error('window timeout after click'));
  }
});

// Execute the wrapper's real installation, action and finally block with a synthetic main process.
function wrappedScenario(script, channel, endMarker) {
  const body = smokeSource(script);
  const wrap = body.indexOf("__yijianTestIpc.wrap('" + channel + "'");
  const start = body.lastIndexOf('await app.evaluate(', wrap);
  const end = body.indexOf(endMarker, wrap);
  assert.ok(start >= 0 && wrap > start && end > wrap);
  return '(async () => {' + body.slice(start, end) + '})()';
}

test('the gift smoke releases even an unfinished original read and restores its channel on UI failure', async () => {
  const channel = 'journal:save-details';
  const scenario = wrappedScenario('gift-identity', channel, 'await page.evaluate(() => window.journal.bootstrap()');
  for (const alreadyRead of [true, false]) {
    const original = Promise.withResolvers(), restored = [];
    let wrapper, receipt;
    const context = {
      app: { evaluate: (fn) => fn() },
      __yijianTestIpc: { wrap: (name, fn) => { assert.equal(name, channel); wrapper = fn; },
        restore: (name) => restored.push(name) },
      async editGift() {
        receipt = wrapper(() => original.promise);
        if (alreadyRead) original.resolve('saved receipt');
        throw Error('gift action failed');
      },
    };
    await assert.rejects(vm.runInNewContext(scenario, context), /gift action failed/);
    assert.deepEqual(restored, [channel]);
    original.resolve('saved receipt');
    assert.equal(await receipt, 'saved receipt');
    assert.equal(Object.hasOwn(context, 'giftReadGate'), false);
  }
});

test('the export smoke restores its channel when a click or an assertion fails', async () => {
  const channel = 'journal:protection-export';
  const scenario = wrappedScenario('export-target-feedback', channel, 'await quit();');
  for (const clickFails of [true, false]) {
    const hooks = [];
    const context = {
      assert, m: { dataRoot: 'fixture' }, temp: 'temp', file: 'one', renamed: 'two',
      process: { env: { YIJIAN_TEST_DATA: 'fixture', TEMP: 'temp' } },
      app: { evaluate: (fn, args) => fn({ dialog: {} }, args) },
      __yijianTestIpc: { wrap: (name) => hooks.push(['wrap', name]), restore: (name) => hooks.push(['restore', name]) },
      async clickExport() {
        if (clickFails) throw Error('export click failed');
        return { ok: true };
      },
    };
    await assert.rejects(vm.runInNewContext(scenario, context), clickFails ? /export click failed/ : { code: 'ERR_ASSERTION' });
    assert.deepEqual(hooks, [['wrap', channel], ['restore', channel]]);
  }
});
