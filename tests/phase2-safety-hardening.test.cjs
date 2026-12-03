'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { Saves } = require('../src/core/saves.cjs');
const { Store } = require('../src/core/store.cjs');
const { bindHistoricalBackup } = require('../src/core/migration-recovery.cjs');
const { WindowLayout } = require('../src/core/window-layout.cjs');
const catalog = require('../src/data/catalog.cjs');
const repo = path.join(__dirname, '..');
const { registerJournalHandlers } = require('../src/main/ipc-journal-handlers.cjs');
const { registerProtectionHandlers } = require('../src/main/ipc-protection-handlers.cjs');
const { registeredHandler } = require('./main-ipc-fixture.cjs');
const recovery = fs.readFileSync(path.join(repo, 'src/renderer/startup-recovery.js'), 'utf8');

let createRendererFixture;
test.before(async () => {
  ({ createRendererFixture } = await import('./renderer-fixture.mjs'));
});

function fixture(t) {
  const parent = path.join(repo, '.test-data');
  fs.mkdirSync(parent, { recursive: true });
  assert.equal(fs.lstatSync(parent).isSymbolicLink(), false);
  const dir = fs.mkdtempSync(path.join(parent, 'phase2-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function contents(dir) {
  return Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}
function saveFixture(dir) {
  const source = path.join(dir, 'SaveGames');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, '1.sav'), 'selected one');
  fs.writeFileSync(path.join(source, '2.sav'), 'selected two');
  const saves = new Saves(path.join(dir, 'backups'));
  const backup = saves.capture(source);
  fs.writeFileSync(path.join(source, '1.sav'), 'live one');
  fs.writeFileSync(path.join(source, '2.sav'), 'live two');
  return { saves, source, backup };
}

test('restore rejects an unreadable safety manifest before recording intent or touching a live file', (t) => {
  const { saves, source, backup } = saveFixture(fixture(t));
  fs.writeFileSync(path.join(source, 'e\u0301.sav'), 'decomposed filename');
  const before = contents(source);
  const writes = t.mock.method(saves, '_replaceFile');
  assert.throws(() => saves.restore(backup.id, source), /清单/);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(fs.existsSync(saves.operationFile), false);
  assert.deepEqual(contents(source), before);
  assert.equal(saves.busy, false);
});
test('restore re-reads the safety copy bytes from disk before the first write intent', (t) => {
  const { saves, source, backup } = saveFixture(fixture(t));
  const before = contents(source);
  const capture = saves._capture.bind(saves);
  t.mock.method(saves, '_capture', (...args) => {
    const safety = capture(...args);
    fs.writeFileSync(path.join(saves.directory(safety.id), 'files', '1.sav'), 'bad copy');
    return safety;
  });
  assert.throws(() => saves.restore(backup.id, source), /校验失败/);
  assert.deepEqual(contents(source), before);
  assert.equal(fs.existsSync(saves.operationFile), false);
});

for (const existed of [true, false]) {
  test('rollback preflights a missing attempted file that ' + (existed ? 'existed' : 'was absent') + ' before restore', (t) => {
    const { saves, source, backup } = saveFixture(fixture(t));
    const one = path.join(source, '1.sav'), two = path.join(source, '2.sav');
    if (!existed) fs.unlinkSync(two);
    const safety = saves.capture(source, 'before', 'safety');
    saves._recordOperation({
      schema: 1, pending: true, source, backupId: backup.id, safetyId: safety.id,
      attempted: ['1.sav', '2.sav'], phase: 'writing', createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(one, 'selected one');
    if (existed) fs.unlinkSync(two);
    const restarted = new Saves(saves.root);
    if (existed) {
      const before = contents(source);
      assert.throws(() => restarted.recoverRestore(), /2\.sav.*其他修改/);
      assert.deepEqual(contents(source), before);
      assert.ok(restarted.pendingRestore());
    } else {
      restarted.recoverRestore();
      assert.equal(fs.readFileSync(one, 'utf8'), 'live one');
      assert.equal(restarted.pendingRestore(), null);
    }
    assert.equal(fs.existsSync(two), false);
  });
}

function exportFixture(t) {
  const dir = fixture(t);
  const userData = path.join(dir, 'user'), game = path.join(dir, 'SaveGames');
  const backup = path.join(dir, 'backups'), install = path.join(dir, 'installed');
  const managed = path.join(dir, 'Programs', 'YijianJournal');
  const output = path.join(dir, 'user-exports');
  for (const root of [game, backup, install, output]) fs.mkdirSync(root);
  fs.mkdirSync(managed, { recursive: true });
  const store = new Store(userData, catalog);
  store.setPath('savePath', game);
  store.setPath('steamPath', install);
  const { exportJournal } = require('../src/core/journal-export.cjs');
  const run = (file, packaged = true, options = {}) => registeredHandler(registerJournalHandlers, 'export', {
    exportJournal, store, saves: { root: backup }, game: null, detected: () => [],
    env: { LOCALAPPDATA: dir },
    app: { isPackaged: packaged, getAppPath: () => install,
      getPath: (key) => ({ userData, exe: path.join(install, 'journal.exe') })[key] },
    owner: () => null, dialog: { showSaveDialog: async () => ({ filePath: file }) },
    ...options,
  })({});
  return { dir, userData, store, game, backup, install, managed, output, run };
}
test('ordinary export refuses all four protected roots and linked parents and leaves', async (t) => {
  const { dir, userData, store, game, backup, install, managed, output, run } = exportFixture(t);
  const original = fs.readFileSync(store.file);
  for (const root of [userData, game, backup, install, managed]) {
    const nested = path.join(root, 'nested');
    fs.mkdirSync(nested);
    await assert.rejects(run(path.join(nested, 'export.json')), /目录/);
    assert.deepEqual(fs.readdirSync(nested), []);
  }
  await assert.rejects(run(path.join(install, 'export.json'), false), /目录/);
  await assert.rejects(run(store.file), /目录/);
  assert.deepEqual(fs.readFileSync(store.file), original);
  const link = path.join(dir, 'redirect');
  fs.symlinkSync(output, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(run(path.join(link, 'via-link.json')), /链接|重解析/);
  await assert.rejects(run(link), /链接|重解析/);
  assert.deepEqual(fs.readdirSync(output), []);
});
test('ordinary export writes UTF-8 to an exclusive sibling, syncs and closes it before replacement', async (t) => {
  const { output, store, game, run } = exportFixture(t);
  const file = path.join(output, '普通手札.json');
  fs.writeFileSync(file, 'original');
  const calls = [], open = fs.openSync, sync = fs.fsyncSync, close = fs.closeSync, rename = fs.renameSync;
  let temp, fd;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    const handle = open(name, flags, ...args);
    if (path.dirname(name) === output && flags === 'wx') {
      temp = name; fd = handle; calls.push('open');
    }
    return handle;
  });
  t.mock.method(fs, 'fsyncSync', (handle) => {
    if (handle === fd) calls.push('sync');
    return sync(handle);
  });
  t.mock.method(fs, 'closeSync', (handle) => {
    if (handle === fd) { calls.push('close'); fd = undefined; }
    return close(handle);
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    assert.equal(from, temp);
    assert.equal(to, file);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
    calls.push('rename');
    return rename(from, to);
  });
  assert.equal((await run(file)).path, file);
  assert.deepEqual(calls, ['open', 'sync', 'close', 'rename']);
  const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(exported.profiles[0].name, store.get().profiles[0].name);
  assert.deepEqual([exported.settings.savePath, exported.settings.steamPath, exported.settings.autoBackup], ['', '', false]);
  assert.equal(store.get().settings.savePath, game);
  assert.deepEqual(fs.readdirSync(output), [path.basename(file)]);
});
for (const fault of ['fsyncSync', 'renameSync']) {
  test('ordinary export preserves original bytes and removes its own temporary file after ' + fault + ' fails', async (t) => {
    const { output, run } = exportFixture(t);
    const file = path.join(output, 'existing.json');
    fs.writeFileSync(file, 'original');
    t.mock.method(fs, fault, () => { throw Error('injected export failure'); });
    await assert.rejects(run(file), /injected export failure/);
    assert.deepEqual(contents(output), { 'existing.json': Buffer.from('original') });
  });
}
test('an exclusive temporary-file collision preserves its owner and a fresh export can retry', async (t) => {
  const { output, run } = exportFixture(t);
  const target = path.join(output, 'new.json');
  const open = fs.openSync;
  let otherFile;
  const collision = t.mock.method(fs, 'openSync', (name, flags, ...rest) => {
    if (flags === 'wx' && path.dirname(name) === output) {
      otherFile = name;
      const fd = open(name, 'wx');
      try {
        fs.writeFileSync(fd, 'another writer');
      } finally {
        fs.closeSync(fd);
      }
    }
    return open(name, flags, ...rest);
  });
  await assert.rejects(run(target), { code: 'EEXIST' });
  collision.mock.restore();
  assert.equal(fs.existsSync(target), false);
  await run(target);
  assert.equal(fs.readFileSync(otherFile, 'utf8'), 'another writer');
  assert.equal(JSON.parse(fs.readFileSync(target)).schema, 1);
  assert.deepEqual(fs.readdirSync(output).sort(), [path.basename(otherFile), 'new.json'].sort());
});

function migrationFixture(dir) {
  const { saves, source, backup } = saveFixture(dir);
  const payloadDirectory = path.join(dir, 'payload');
  fs.mkdirSync(path.join(payloadDirectory, 'files'), { recursive: true });
  for (const { name } of backup.files)
    fs.copyFileSync(path.join(saves.directory(backup.id), 'files', name), path.join(payloadDirectory, 'files', name));
  const manifest = path.join(payloadDirectory, 'manifest.json');
  fs.copyFileSync(path.join(saves.directory(backup.id), 'manifest.json'), path.join(payloadDirectory, 'provenance-manifest.json'));
  fs.writeFileSync(manifest, JSON.stringify({ ...backup, source: '', readOnly: true, bound: false }));
  return { saves, source, payloadDirectory, stopped: () => true };
}
test('failed migration staging releases the lock, removes only an empty stage, and allows retry', (t) => {
  const options = migrationFixture(fixture(t)), { saves } = options;
  const fail = () => { throw Error('staging denied'); };
  const allocate = t.mock.method(fs, 'mkdtempSync', fail);
  assert.throws(() => bindHistoricalBackup(options), /staging denied/);
  assert.equal(saves.busy, false);
  allocate.mock.restore();
  const mkdir = fs.mkdirSync;
  const populate = t.mock.method(fs, 'mkdirSync', (file, ...args) => {
    if (path.basename(file) === 'files') fail();
    return mkdir(file, ...args);
  });
  assert.throws(() => bindHistoricalBackup(options), /staging denied/);
  populate.mock.restore();
  assert.equal(saves.busy, false);
  assert.equal(fs.readdirSync(saves.root).some((name) => name.startsWith('.migration-binding-')), false);
  assert.equal(bindHistoricalBackup(options).count, 2);
});
test('migration rejects a same-size change during descriptor read and never publishes the changed copy', (t) => {
  const options = migrationFixture(fixture(t));
  const target = path.join(options.payloadDirectory, 'files', '1.sav');
  const read = fs.readSync, open = fs.openSync;
  const before = contents(options.source);
  let reading;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    const fd = open(name, flags, ...args);
    if (name === target && typeof flags === 'number') reading = fd;
    return fd;
  });
  t.mock.method(fs, 'readSync', (source, ...args) => {
    const count = read(source, ...args);
    if (source === reading && count) {
      fs.writeFileSync(target, Buffer.alloc(count, 65));
      fs.utimesSync(target, new Date(0), new Date(0));
    }
    return count;
  });
  assert.throws(() => bindHistoricalBackup(options), /变化/);
  assert.equal(options.saves.list().length, 1);
  assert.equal(options.saves.busy, false);
  assert.deepEqual(contents(options.source), before);
});
test('a different open file with the same size is rejected before reading and its descriptor is closed', (t) => {
  const { readPlain } = require('../src/core/read-plain.cjs');
  const dir = fixture(t);
  const file = path.join(dir, 'selected'), other = path.join(dir, 'other');
  for (const item of [file, other]) {
    fs.writeFileSync(item, 'same');
    fs.utimesSync(item, new Date(0), new Date(0));
  }
  const open = fs.openSync;
  let opened;
  t.mock.method(fs, 'openSync', (name, ...args) => {
    opened = open(name === file ? other : name, ...args);
    return opened;
  });
  const read = t.mock.method(fs, 'readSync');
  assert.throws(() => readPlain(file, 4), /打开时发生变化/);
  assert.equal(read.mock.callCount(), 0);
  assert.throws(() => fs.fstatSync(opened), { code: 'EBADF' });
});
test('layout rejects a linked primary and previous file before reading either target', (t) => {
  const dir = fixture(t), file = path.join(dir, 'window-layout.json');
  const rect = { x: 10, y: 20, width: 600, height: 500 };
  const target = path.join(dir, 'foreign.json');
  fs.writeFileSync(target, JSON.stringify({ main: { ...rect, x: 999 } }));
  fs.writeFileSync(file + '.previous', JSON.stringify({ main: rect }));
  try {
    fs.symlinkSync(target, file, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    const foreignDirectory = path.join(dir, 'foreign-dir');
    fs.mkdirSync(foreignDirectory);
    fs.symlinkSync(foreignDirectory, file, 'junction');
    t.diagnostic('Windows denied file symlink creation. Tested a real directory junction at the layout path.');
  }
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  const open = t.mock.method(fs, 'openSync');
  const read = t.mock.method(fs, 'readFileSync');
  assert.deepEqual(new WindowLayout(dir).get('main'), rect);
  for (const method of [open, read]) {
    assert.ok(!method.mock.calls.some(({ arguments: args }) => args[0] === file));
    method.mock.resetCalls();
  }
  fs.unlinkSync(file + '.previous');
  fs.renameSync(file, file + '.previous');
  assert.equal(new WindowLayout(dir).get('main'), null);
  for (const method of [open, read])
    assert.ok(!method.mock.calls.some(({ arguments: args }) => args[0] === file + '.previous'));
});

test('historical journal replacement rechecks the live Store revision immediately before importing', async (t) => {
  const store = new Store(fixture(t), catalog);
  const historical = store.get();
  historical.profiles[0].notes = 'history';
  const context = { crypto, store, broadcast() {}, companion: null };
  const mutate = registeredHandler(registerJournalHandlers, 'mutate', context);
  for (const phase of ['dialog', 'recheck', 'unchanged']) {
    let reads = 0;
    const edit = () => mutate({}, { type: 'note', value: phase });
    const use = registeredHandler(registerProtectionHandlers, 'protection-use-journal', {
      ...context, owner: () => null, protectionJob: (_, work) => work(),
      protectionArchives: { async history() {
        if (++reads === 2 && phase === 'recheck') edit();
        return { compatible: true, journal: historical };
      } },
      dialog: { async showMessageBox() {
        if (phase === 'dialog') edit();
        return { response: 1 };
      } },
    });
    if (phase === 'unchanged') {
      assert.equal((await use({}, 'history')).state.profiles[0].notes, 'history');
    } else {
      await assert.rejects(use({}, 'history'), /确认期间.*修改/);
      assert.equal(new Store(store.dir, catalog).get().profiles[0].notes, phase);
      assert.equal(fs.readdirSync(store.dir).some((n) => n.startsWith('journal-before-import-')), false);
    }
  }
});
test('healthy cold starts preserve both JSON generations byte-for-byte even with different whitespace', (t) => {
  const store = new Store(fixture(t), catalog);
  assert.equal(store.revision, 0);
  store.mutate({ type: 'note', value: 'first' });
  store.mutate({ type: 'note', value: 'second' });
  assert.equal(store.revision, 2);
  fs.writeFileSync(store.file, JSON.stringify(store.get()) + '\n');
  const before = contents(store.dir);
  const rename = t.mock.method(fs, 'renameSync');
  assert.equal(new Store(store.dir, catalog).get().profiles[0].notes, 'second');
  assert.deepEqual(contents(store.dir), before);
  assert.equal(JSON.parse(before['journal.json.previous']).profiles[0].notes, 'first');
  assert.equal(rename.mock.callCount(), 0);
  rename.mock.mockImplementation(() => { throw Error('write refused'); });
  assert.throws(() => store.mutate({ type: 'note', value: 'failed' }), /write refused/);
  assert.equal(store.revision, 2);
  assert.equal(store.get().profiles[0].notes, 'second');
});

test('ordinary journal import rechecks edits and protection work after its confirmation dialog', async (t) => {
  const directory = fixture(t);
  const store = new Store(path.join(directory, 'userdata'), catalog);
  const incoming = store.get();
  incoming.profiles[0].notes = 'from export';
  const file = path.join(directory, 'import.json');
  fs.writeFileSync(file, JSON.stringify(incoming));
  for (const concurrent of ['picker-edit', 'edit', 'protection']) {
    const expectedNote = concurrent === 'picker-edit' ? 'picker edit' : 'newer edit';
    const runtime = {
      store,
      owner: () => null,
      broadcast: () => assert.fail('rejected import published state'),
      dialog: {
        showOpenDialog: async () => {
          if (concurrent === 'picker-edit') store.mutate({ type: 'note', value: 'picker edit' });
          return { filePaths: [file] };
        },
        showMessageBox: async () => {
          if (concurrent === 'edit') store.mutate({ type: 'note', value: 'newer edit' });
          else if (concurrent === 'protection') runtime.protectionJobPromise = Promise.resolve();
          return { response: 1 };
        },
      },
    };
    const run = registeredHandler(registerJournalHandlers, 'import', runtime);
    await assert.rejects(run({}), concurrent === 'protection' ? /正在处理保护资料/ : /确认期间.*修改/);
    assert.equal(new Store(store.dir, catalog).get().profiles[0].notes, expectedNote);
    assert.equal(fs.readdirSync(store.dir).some((name) => name.startsWith('journal-before-import-')), false);
  }
});
test('same-millisecond journal imports sync two distinct exclusive backups before committing', (t) => {
  const store = new Store(fixture(t), catalog), original = store.get();
  const incoming = store.get();
  incoming.profiles[0].notes = 'first import';
  t.mock.method(Date, 'now', () => 1700000000000);
  const open = fs.openSync, sync = fs.fsyncSync, close = fs.closeSync;
  const protectedCopies = [];
  const syncedOnClose = [];
  let backupFd, synced = false;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    const fd = open(name, flags, ...args);
    if (typeof name === 'string' && path.basename(name).startsWith('journal-before-import-') && flags === 'wx') {
      protectedCopies.push(name);
      backupFd = fd; synced = false;
    }
    return fd;
  });
  t.mock.method(fs, 'fsyncSync', (fd) => {
    if (fd === backupFd) synced = true;
    return sync(fd);
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    if (fd === backupFd) {
      syncedOnClose.push(synced);
      backupFd = undefined;
    }
    return close(fd);
  });
  const first = store.importData(incoming);
  store.importData(original);
  assert.equal(new Set(protectedCopies).size, 2);
  assert.deepEqual(syncedOnClose, [true, true]);
  assert.deepEqual(protectedCopies.map((p) => JSON.parse(fs.readFileSync(p))), [original, first]);
});
test('a pre-import backup sync failure leaves the active journal and its revision unchanged', (t) => {
  const store = new Store(fixture(t), catalog);
  const before = fs.readFileSync(store.file);
  const incoming = store.get();
  incoming.profiles[0].notes = 'imported';
  t.mock.method(fs, 'fsyncSync', () => { throw Error('backup sync failed'); });
  assert.throws(() => store.importData(incoming), /backup sync failed/);
  assert.deepEqual(fs.readFileSync(store.file), before);
  assert.equal(store.revision, 0);
});

function draftEditor(t, kind) {
  const store = new Store(fixture(t), catalog);
  const profileId = store.get().activeProfileId;
  const form = { dataset: { draftId: 'record', draftRevision: '0' } },
    status = {};
  const sent = [],
    started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let input = 'A',
    pause = false;
  const readDraft = () => ({
    type: 'journal-draft-put',
    id: 'record',
    revision: Number(form.dataset.draftRevision),
    profileId,
    title: input,
    body: '',
    localTime: '',
    tags: '',
    links: [],
    snapshotMode: 'none',
  });
  form.dataset.initial = JSON.stringify(readDraft());
  const context = createRendererFixture(
    {},
    {
      crypto,
      profile: () => store.get().profiles[0],
      overlay: { querySelector: () => status },
      doc: { querySelector: (selector) => (selector === '#journal-entry-form' ? form : status) },
      eventJournalViews: { readDraft },
      clearTimeout() {},
      setTimeout() {},
      render() {},
      planningIntentSignature: () => '',
      async call(method, command) {
        assert.equal(method, 'mutate');
        if (command.type === 'barrier') {
          started.resolve();
          await finish.promise;
          return store.get();
        }
        const title = kind === 'intent' ? command.values.title : command.title;
        sent.push(title);
        if (pause && title === 'B') {
          started.resolve();
          await finish.promise;
        }
        return store.mutate(structuredClone(command));
      },
    },
  );
  const scope = {
    isConnected: true,
    querySelector: (selector) => (selector === '#goal-title' ? { value: input } : null),
  };
  context.runtime.activeIntentEditor = context.intentEditor('goal', '', {}, null, scope);
  const captureIntent = (force) => context.captureIntentEditor(context.runtime.activeIntentEditor, force);
  const capture = kind === 'intent' ? captureIntent : context.captureJournalDraft;
  return {
    capture,
    flush: kind === 'intent' ? context.flushIntentDrafts : context.flushJournalDrafts,
    blockQueue: () => context.mutation({ type: 'barrier' }),
    edit(value) {
      input = value;
      capture();
    },
    pause() {
      pause = true;
    },
    started: started.promise,
    resume: finish.resolve,
    sent,
    disk() {
      const profile = new Store(store.dir, catalog).get().profiles[0];
      return kind === 'intent' ? profile.intentDrafts?.[0]?.values.title : profile.journalDrafts?.[0]?.title;
    },
  };
}
for (const kind of ['intent', 'journal']) {
  for (const saved of [false, true]) {
    for (const inFlight of [false, true]) {
      test(`${kind} A-B-A from ${saved ? 'saved' : 'initial'} A with B ${inFlight ? 'in flight' : 'debounced'}`, async (t) => {
        const editor = draftEditor(t, kind);
        if (saved) { editor.capture(true); await editor.flush(); }
        editor.sent.length = 0;
        editor.pause();
        editor.edit('B');
        const writing = inFlight && editor.flush();
        if (inFlight) await editor.started;
        editor.edit('A');
        editor.resume();
        await writing;
        await editor.flush();
        assert.deepEqual(editor.sent, inFlight ? ['B', 'A'] : []);
        assert.equal(editor.disk(), saved || inFlight ? 'A' : undefined);
      });
    }
  }
}

function windowBoundary(action, failAt, nodeOnly = false, notes) {
  const log = [],
    pendingNodeDrafts = new Map();
  const capture = (kind) => () => {
    log.push('capture-' + kind);
    if (kind === 'node') pendingNodeDrafts.set('node', 'new text');
    return Promise.resolve();
  };
  const flush = (kind) => async () => {
    await Promise.resolve();
    if (kind !== 'note') assert.ok(log.includes('capture-' + kind));
    if (kind === failAt) throw Error(kind + ' failed');
    log.push('saved-' + kind);
  };
  const context = createRendererFixture(
    {
      pendingNodeDrafts,
      drafts: new Map(nodeOnly ? [] : [['profile', 'note']]),
      ...notes?.state,
    },
    {
      doc: { querySelector: () => null },
      ...notes?.deps,
      boundaryDrafts: {
        captureNodeDraft: capture('node'),
        captureJournalDraft: capture('journal'),
        captureIntentDrafts: capture('intent'),
        flushNodeDrafts: flush('node'),
        flushJournalDrafts: flush('journal'),
        flushIntentDrafts: flush('intent'),
        ...(notes ? {} : { captureNote() {}, saveNote: flush('note') }),
      },
      closeOverlay: () => log.push('closed-overlay'),
      call: async (_, verb) => log.push(verb),
      toast: (message) => log.push(message),
      modal: (title) => log.push(title),
      act: () => '',
    },
  );
  async function run() {
    if (action === 'beforeunload') {
      const event = {
        preventDefault() {
          log.push('prevented');
        },
      };
      context.handleBeforeUnload(event);
      await new Promise(setImmediate);
      return;
    }
    if (action === 'hide') return context.handleWindowHide();
    return context.handle(action);
  }
  return { run, log, context };
}
for (const [action, last] of [['window-close', 'close'], ['hide', 'closed-overlay'], ['window-quit', 'quit'], ['beforeunload', 'close']]) {
  test(action + ' captures drafts and waits for node, record, arrangement and note writes', async () => {
    const s = windowBoundary(action);
    await s.run();
    assert.equal(s.log.at(-1), last);
    for (const kind of ['node', 'journal', 'intent', 'note']) assert.ok(s.log.includes('saved-' + kind), kind);
    if (action === 'beforeunload') assert.ok(s.log.includes('prevented'));
  });
}
test('an uncaptured node alone blocks unload and a failed write leaves the editing window accessible', async () => {
  const unload = windowBoundary('beforeunload', 'node', true);
  await unload.run();
  assert.ok(unload.log.includes('prevented'));
  assert.ok(!unload.log.includes('close'));
  assert.match(unload.log.at(-1), /草稿未保存/);
  for (const kind of ['node', 'journal', 'intent', 'note']) {
    const hide = windowBoundary('hide', kind);
    await hide.run();
    assert.deepEqual(hide.log.slice(-2), ['main', '草稿未保存，编辑窗口已保留：' + kind + ' failed']);
    assert.ok(!hide.log.includes('closed-overlay'));
  }
  const close = windowBoundary('window-close', 'intent');
  await assert.rejects(close.run(), /intent failed/);
  assert.ok(!close.log.includes('close'));
});
test('app.js wires real window beforeunload and IPC hide callbacks to flush unsaved notes', async () => {
  const { pathToFileURL } = require('node:url');
  const saved = [];
  const winCalls = [];
  const windowListeners = new Map();
  const docListeners = new Map();
  let actionCallback = null;
  const noteEl = { id: 'note', dataset: { profileId: 'p1' }, value: '入口接线草稿' };
  const dummyEl = {
    innerHTML: '',
    hidden: false,
    classList: { add() {}, remove() {}, toggle() {} },
    dataset: {},
    style: {},
    scrollTop: 0,
    children: [],
    querySelector: (sel) => (['.main', '.content', '.sidebar-nav'].includes(sel) ? dummyEl : null),
    querySelectorAll: () => [],
    contains: () => false,
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    appendChild() {},
    append() {},
    remove() {},
    focus() {},
  };
  const fakeDoc = {
    hidden: false,
    activeElement: null,
    body: { ...dummyEl, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ ...dummyEl, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, style: {} }),
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
    removeEventListener() {},
    querySelector(sel) {
      if (['#app', '#overlay', '#toasts', '.main', '.content'].includes(sel)) return dummyEl;
      if (sel === '#note') return noteEl;
      return null;
    },
    querySelectorAll: () => [],
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      windowListeners.set(type, fn);
    },
    removeEventListener() {},
    journal: {
      bootstrap: async () => ({
        ok: true,
        data: {
          catalog,
          gameIndex: require('../src/core/game-data.cjs').encyclopedia(),
          state: {
            activeProfileId: 'p1',
            profiles: [
              {
                id: 'p1',
                name: '一',
                stage: 0,
                notes: '',
                goals: [],
                checks: {},
                skips: {},
                favorites: [],
                craftList: [],
                craftPlans: [],
                journalEntries: [],
                journalDrafts: [],
                intentDrafts: [],
              },
            ],
            settings: { savePath: '', readingScale: 100, autoBackup: false, spoilerMode: false },
          },
          environment: {
            saves: { files: [] },
            backups: [],
            backupAnomalies: [],
            backupCare: [],
            activity: { events: [], drafts: {} },
            timeline: { enabled: false, records: [] },
            health: { protection: { label: '就绪', reason: '' }, backupCare: [], backupCareRecords: [] },
            updates: { phase: 'idle' },
            detected: [],
            game: { installed: false, path: '' },
            flow: { available: false, now: null, decisions: [], warnings: [], risks: [], advice: [], opportunities: [], tasks: [] },
            journey: { actions: [], summary: {}, itinerary: { steps: [] }, filters: { places: [] } },
            allocations: { groups: [], totals: {}, conflicts: [] },
            goalProgress: { goals: [], items: [] },
            journalRecovery: { isolated: false, needsSaveConfirmation: false },
          },
          version: '1.23.4',
        },
      }),
      mutate: async (cmd) => {
        saved.push(cmd);
        return {
          ok: true,
          data: {
            activeProfileId: 'p1',
            profiles: [
              {
                id: 'p1',
                name: '一',
                stage: 0,
                notes: cmd.value || '',
                goals: [],
                checks: {},
                skips: {},
                favorites: [],
                craftList: [],
                craftPlans: [],
                journalEntries: [],
                journalDrafts: [],
                intentDrafts: [],
              },
            ],
            settings: { savePath: '', readingScale: 100, autoBackup: false, spoilerMode: false },
          },
        };
      },
      window: async (verb) => {
        winCalls.push(verb);
        return { ok: true, data: true };
      },
      timelineRelease: async () => ({ ok: true, data: { released: false } }),
      ready: async () => ({ ok: true, data: true }),
      onState() {},
      onEvent() {},
      onQuitRequested() {},
      onGuidance() {},
      onAction(fn) {
        actionCallback = fn;
      },
    },
  };
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    setInterval: globalThis.setInterval,
  };
  try {
    globalThis.window = fakeWin;
    globalThis.document = fakeDoc;
    globalThis.location = { search: '' };
    globalThis.CSS = { escape: String };
    globalThis.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    globalThis.setInterval = () => ({ unref() {} });
    await import(pathToFileURL(path.join(__dirname, '../src/renderer/app.js')).href + '?entry-wiring=1');
    const beforeUnload = windowListeners.get('beforeunload');
    const onInput = docListeners.get('input');
    assert.equal(typeof beforeUnload, 'function');
    assert.equal(typeof onInput, 'function');
    assert.equal(typeof actionCallback, 'function', dummyEl.innerHTML);
    onInput({
      target: { ...noteEl, hasAttribute: () => false, closest: () => null, matches: () => false },
    });
    let prevented = false;
    beforeUnload({
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(saved.some((c) => c.type === 'note' && c.value === '入口接线草稿'));
    assert.ok(winCalls.includes('close'));
    noteEl.value = '隐藏前新草稿';
    await actionCallback({ action: 'hide' });
    assert.ok(saved.some((c) => c.type === 'note' && c.value === '隐藏前新草稿'));
    assert.equal(winCalls.includes('main'), false);
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});
test('historical profile names and modal titles are escaped once while trusted body markup is retained', async () => {
  const name = '<周目 & "故人">',
    escaped = '&lt;周目 &amp; &quot;故人&quot;&gt;';
  let html;
  const context = createRendererFixture(
    {
      protectionView: {
        history: { journal: { profiles: [{ id: 'p', name, intentDrafts: [{ id: 'd', kind: 'goal' }] }] } },
      },
      gameIndex: {},
    },
    {
      intentDraftViews: { detail: () => '<strong>内容</strong>' },
      showOverlay: (value) => {
        html = value;
      },
      act: () => '',
    },
  );
  await context.handle('historical-intent-draft-open', 'p|d');
  assert.ok(html.includes('<p>' + escaped + '</p><strong>内容</strong>'));
  context.modal(name, '', '', '');
  assert.ok(html.includes('<h2>' + escaped + '</h2>'));
  assert.ok(!html.includes(name));
});
test('the recipe-goal ledger button dispatches the existing navigation action to the goals page', async () => {
  const context = createRendererFixture(
    { worldView: {} },
    {
      act: (action, label, cls, id) => `<button data-action="${action}" data-id="${id}">${label}</button>`,
      overlay: {},
      defaultFollow: () => false,
      saveNote: async () => {},
      navigationFocused: false,
      render() {},
    },
  );
  const html = context.craftBudgetLedger({ crafts: [{ id: '@recipe-goals', name: '目标', materials: [] }] });
  const button = html.match(/data-action="([^"]+)" data-id="([^"]+)">管理制作目标</);
  assert.ok(button);
  await context.handle(button[1], button[2]);
  assert.equal(context.runtime.route, 'goals');
});
test('failed startup-recovery cancel unlocks the controls, shows the reason and accepts a retry', async () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, { addEventListener(event, fn) { this[event] = fn; } });
    return elements.get(id);
  }
  let attempts = 0;
  const context = {
    document: { getElementById: element, querySelectorAll: (selector) => selector === 'button' ? [element('cancel'), element('new-journal'), element('confirm')] : [] },
    window: { journalRecovery: {
      status: async () => ({ ok: true, data: { directory: 'synthetic' } }),
      cancel: async () => { if (++attempts === 1) throw Error('连接中断'); return { ok: true }; },
    } },
  };
  vm.runInNewContext(recovery, context);
  await element('cancel').click();
  assert.equal(element('cancel').disabled, false);
  assert.equal(element('new-journal').disabled, false);
  assert.equal(element('confirm').disabled, true);
  assert.equal(element('error').hidden, false);
  assert.match(element('error').textContent, /连接中断/);
  await element('cancel').click();
  assert.equal(attempts, 2);
});

test('export protects the game, every detected account, and both packaged app locations', async (t) => {
  const { dir, userData, store, run } = exportFixture(t);
  const checkout = path.join(dir, 'checkout'), binaries = path.join(dir, 'bin');
  const game = { path: path.join(dir, 'Wandering Sword') };
  const detected = ['101', '202'].map((account) => path.join(dir, account, 'SaveGames'));
  const output = path.join(checkout, '.test-data', 'run', 'exports');
  for (const folder of [...detected, checkout, binaries, game.path, path.join(checkout, 'src'), output])
    fs.mkdirSync(folder, { recursive: true });
  store.setPath('savePath', detected[0]);
  for (const isPackaged of [false, true]) {
    const app = { isPackaged, getAppPath: () => checkout,
      getPath: (key) => ({ userData, exe: path.join(binaries, 'app.exe') })[key] };
    const options = { app, game, detected: () => detected };
    for (const root of [userData, game.path, ...detected, path.join(checkout, 'src'),
      ...(isPackaged ? [checkout, binaries, output] : [])]) {
      const target = path.join(root, 'existing.json');
      fs.writeFileSync(target, 'preserve');
      await assert.rejects(run(target, isPackaged, options), /目录/);
      assert.equal(fs.readFileSync(target, 'utf8'), 'preserve');
    }
    if (!isPackaged) {
      const file = path.join(output, 'journal.json');
      assert.equal((await run(file, false, options)).path, file);
      assert.equal(JSON.parse(fs.readFileSync(file)).settings.savePath, '');
    }
  }
});

for (const timing of ['open', 'publish']) {
  test('export refuses a different ordinary parent at ' + timing + ' even when the temp inode matches', async (t) => {
    const { dir, output, run } = exportFixture(t);
    const original = path.join(dir, 'original-directory');
    const file = path.join(output, 'export.json');
    fs.writeFileSync(file, 'previous');
    const open = fs.openSync, stat = fs.lstatSync;
    let temp;
    const changeParent = () => { fs.renameSync(output, original); fs.mkdirSync(output); };
    t.mock.method(fs, 'openSync', (name, flags, ...args) => {
      if (flags === 'wx' && path.dirname(name) === output) {
        temp = name;
        if (timing === 'open') changeParent();
      }
      return open(name, flags, ...args);
    });
    let changed = false;
    t.mock.method(fs, 'lstatSync', (name, ...args) => {
      if (timing === 'publish' && name === temp && !changed) {
        changed = true;
        changeParent();
        fs.renameSync(path.join(original, path.basename(temp)), temp);
      }
      return stat(name, ...args);
    });
    await assert.rejects(run(file), /导出目录已变化/);
    assert.deepEqual(fs.readdirSync(output), []);
    assert.deepEqual(contents(original), { 'export.json': Buffer.from('previous') });
  });
}

test('failed first fstat leaves an unconfirmed export temporary path alone', async (t) => {
  const { output, run } = exportFixture(t);
  const open = fs.openSync, close = fs.closeSync, fstat = fs.fstatSync;
  let temp, opened;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    const fd = open(name, flags, ...args);
    if (flags === 'wx') { temp = name; opened = fd; }
    return fd;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    if (fd === opened) throw Error('cannot identify newly opened file');
    return fstat(fd, ...args);
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    close(fd);
    if (fd === opened) {
      opened = undefined;
      fs.unlinkSync(temp);
      fs.writeFileSync(temp, 'owned by another writer');
    }
  });
  const target = path.join(output, 'export.json');
  await assert.rejects(run(target), /cannot identify/);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.readFileSync(temp, 'utf8'), 'owned by another writer');
});

// A Windows token may lack file-symlink privilege. In that case give a real second
// name to the foreign bytes and model the lstat result; following it would still damage them.
function fileLink(t, target, link) {
  try {
    fs.symlinkSync(target, link, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    fs.linkSync(target, link);
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (name, ...args) => {
      const stat = lstat(name, ...args);
      if (name === link && stat) stat.isSymbolicLink = () => true;
      return stat;
    });
    t.diagnostic('File-symlink privilege unavailable; modeled the link stat over a real hard link.');
  }
}

test('ordinary cloud directory attributes allow export without a shell and linked leaves still fail', (t) => {
  const dir = fixture(t), cloud = path.join(dir, 'Documents');
  fs.mkdirSync(cloud);
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (name, ...args) => {
    const value = lstat(name, ...args);
    if (name === cloud) Object.assign(value, { fileAttributes: 0x400, reparseTag: 0x9000001a });
    return value;
  });
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(repo, 'src/core/journal-export.cjs'), 'utf8'), {
    module, process: { platform: 'win32' }, require(id) {
      assert.notEqual(id, 'node:child_process');
      return require(id);
    },
  });
  const write = (file) => module.exports.exportJournal(file, { test: true }, []);
  const good = path.join(cloud, 'export.json');
  write(good);
  assert.deepEqual(JSON.parse(fs.readFileSync(good)), { test: true });
  const link = path.join(cloud, 'linked.json');
  fileLink(t, good, link);
  assert.throws(() => write(link), /链接/);
  const redirect = path.join(dir, 'shortcut');
  fs.symlinkSync(cloud, redirect, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => write(path.join(redirect, 'file.json')), /链接/);
  assert.equal(fs.existsSync(path.join(cloud, 'file.json')), false);
});

for (const change of ['source', 'missing slot', 'bytes', 'hash']) {
  test('restore rejects a separately verifiable safety copy with different ' + change, (t) => {
    const { saves, source, backup } = saveFixture(fixture(t));
    const before = contents(source), capture = saves._capture.bind(saves);
    t.mock.method(saves, '_capture', (...args) => {
      const safety = capture(...args);
      const dir = saves.directory(safety.id), disk = structuredClone(safety);
      if (change === 'source') disk.source = saves.root;
      else if (change === 'missing slot') disk.files.pop();
      else {
        const entry = disk.files[0];
        const bytes = Buffer.alloc(entry.bytes + Number(change === 'bytes'), 88);
        entry.bytes = bytes.length;
        entry.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        fs.writeFileSync(path.join(dir, 'files', entry.name), bytes);
      }
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(disk));
      assert.doesNotThrow(() => saves.verify(safety.id));
      return safety;
    });
    assert.throws(() => saves.restore(backup.id, source), /安全副本.*清单/);
    assert.equal(fs.existsSync(saves.operationFile), false);
    assert.deepEqual(contents(source), before);
  });
}

test('restarted rollback checks the durable safety fingerprint before its first live write', (t) => {
  const { saves, source, backup } = saveFixture(fixture(t));
  const capture = saves._capture.bind(saves);
  t.mock.method(saves, '_capture', (...args) => {
    const safety = capture(...args);
    safety.files.reverse(); // The same set may appear in a different order.
    return safety;
  });
  const { safetyId } = saves.restore(backup.id, source);
  const op = saves._readOperation();
  assert.match(op.safetyFilesDigest, /^[a-f0-9]{64}$/);
  const { manifest } = saves.verify(safetyId);
  manifest.files.pop();
  fs.writeFileSync(path.join(saves.directory(safetyId), 'manifest.json'), JSON.stringify(manifest));
  const before = contents(source);
  saves._recordOperation({ ...op, pending: true, phase: 'writing' });
  const restarted = new Saves(saves.root);
  assert.throws(() => restarted.recoverRestore(), /清单不一致/);
  assert.ok(restarted.pendingRestore());
  assert.deepEqual(contents(source), before);
});

for (const sync of ['appears', 'disappears', 'changes', 'unchanged']) {
  test('rollback of an originally absent slot when it ' + sync + ' after preflight', (t) => {
    const { saves, source, backup } = saveFixture(fixture(t));
    const slot = path.join(source, '2.sav');
    fs.unlinkSync(slot);
    saves.restore(backup.id, source);
    saves._recordOperation({ ...saves._readOperation(), attempted: ['2.sav'], pending: true, phase: 'writing' });
    if (sync === 'appears') fs.unlinkSync(slot);
    const record = saves._recordOperation.bind(saves);
    t.mock.method(saves, '_recordOperation', (op) => {
      record(op);
      if (op.phase !== 'rolling-back') return;
      if (sync === 'appears' || sync === 'changes') fs.writeFileSync(slot, 'new cloud progress');
      if (sync === 'disappears') fs.unlinkSync(slot);
    });
    const expect = t.mock.method(saves, '_expectFile');
    if (sync === 'changes' || sync === 'disappears') {
      assert.throws(() => saves.recoverRestore(), /其他修改/);
      assert.ok(saves.pendingRestore());
    } else {
      saves.recoverRestore();
      assert.equal(saves.pendingRestore(), null);
    }
    assert.equal(expect.mock.callCount(), sync === 'appears' ? 0 : 1);
    if (sync === 'appears' || sync === 'changes') assert.equal(fs.readFileSync(slot, 'utf8'), 'new cloud progress');
    else assert.equal(fs.existsSync(slot), false);
  });
}

for (const linked of ['primary', 'previous']) {
  test('layout rejects a linked ' + linked + ' on read and subsequent save', (t) => {
    const dir = fixture(t), file = path.join(dir, 'window-layout.json');
    const target = path.join(dir, 'foreign.json');
    fs.writeFileSync(target, 'foreign bytes');
    fs.writeFileSync(linked === 'primary' ? file + '.previous' : file, 'broken layout');
    fileLink(t, target, linked === 'primary' ? file : file + '.previous');
    const layout = new WindowLayout(dir);
    assert.equal(layout.get('main'), null);
    layout.remember('main', { x: 10, y: 20, width: 600, height: 500 });
    assert.throws(() => layout.save(), /链接/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'foreign bytes');
  });
}

test('layout previous generation is synced before rename and never written through an existing name', (t) => {
  const dir = fixture(t), layout = new WindowLayout(dir);
  layout.remember('main', { x: 10, y: 20, width: 600, height: 500 });
  layout.save();
  const previous = layout.file + '.previous', before = fs.readFileSync(layout.file);
  const foreign = path.join(dir, 'foreign.json');
  fs.writeFileSync(foreign, 'other data');
  fs.linkSync(foreign, previous);
  const open = fs.openSync, sync = fs.fsyncSync, rename = fs.renameSync;
  let temp, opened, synced = false;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    const fd = open(name, flags, ...args);
    if (name.startsWith(previous + '.') && flags === 'wx') { temp = name; opened = fd; }
    return fd;
  });
  t.mock.method(fs, 'fsyncSync', (fd) => { if (fd === opened) synced = true; return sync(fd); });
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === previous) { assert.equal(from, temp); assert.equal(synced, true); }
    return rename(from, to);
  });
  layout.remember('main', { x: 22, y: 30, width: 760, height: 520 });
  layout.save();
  assert.deepEqual(fs.readFileSync(previous), before);
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'other data');
});

for (const damage of [null, Buffer.from([0xff, 0x00, 0xfe]), Buffer.from('{"schema":1}')]) {
  const problem = damage ? (damage[0] === 255 ? 'damaged bytes' : 'invalid state') : 'missing';
  test('cold start rebuilds only a ' + problem + ' previous journal from exact healthy bytes', (t) => {
    const dir = fixture(t), store = new Store(dir, catalog);
    const previous = store.file + '.previous';
    const primary = Buffer.from(JSON.stringify(store.get()) + '\n');
    fs.writeFileSync(store.file, primary);
    if (damage) fs.writeFileSync(previous, damage);
    const stat = fs.statSync(store.file, { bigint: true });
    const open = fs.openSync, sync = fs.fsyncSync, rename = fs.renameSync;
    const staged = new Map(), durable = new Set(), published = [];
    t.mock.method(fs, 'openSync', (file, flags, ...args) => {
      const fd = open(file, flags, ...args);
      if (flags === 'wx') staged.set(fd, file);
      return fd;
    });
    t.mock.method(fs, 'fsyncSync', (fd) => { durable.add(staged.get(fd)); return sync(fd); });
    t.mock.method(fs, 'renameSync', (temp, file) => {
      assert.ok(durable.has(temp));
      assert.equal(path.dirname(temp), dir);
      published.push(file);
      return rename(temp, file);
    });
    new Store(dir, catalog);
    assert.deepEqual(published, [previous]);
    assert.deepEqual(fs.readFileSync(previous), primary);
    assert.deepEqual(fs.readFileSync(store.file), primary);
    const after = fs.statSync(store.file, { bigint: true });
    assert.deepEqual([after.ino, after.mtimeNs], [stat.ino, stat.mtimeNs]);
    const retained = fs.readdirSync(dir).filter((n) => /^journal-previous-damaged-.*\.json$/.test(n));
    assert.equal(retained.length, Number(!!damage));
    if (damage) {
      assert.ok(durable.has(path.join(dir, retained[0])));
      assert.deepEqual(fs.readFileSync(path.join(dir, retained[0])), damage);
    }
    fs.writeFileSync(store.file, 'damaged primary');
    assert.deepEqual(new Store(dir, catalog).get(), store.get());
  });
}

test('a link substituted for journal.previous after startup blocks an actual Store commit', (t) => {
  const dir = fixture(t), store = new Store(dir, catalog);
  const foreign = path.join(dir, 'foreign.json');
  fs.writeFileSync(foreign, 'owned elsewhere');
  fileLink(t, foreign, store.file + '.previous');
  const before = fs.readFileSync(store.file);
  assert.throws(() => store.mutate({ type: 'note', value: 'refused' }), /链接/);
  assert.deepEqual(fs.readFileSync(store.file), before);
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'owned elsewhere');
  assert.equal(store.revision, 0);
});

test('a failed exclusive backup of damaged journal.previous leaves both generations untouched', (t) => {
  const dir = fixture(t), store = new Store(dir, catalog);
  fs.writeFileSync(store.file + '.previous', Buffer.from([0xff, 0x19]));
  const before = contents(dir), open = fs.openSync;
  t.mock.method(fs, 'openSync', (name, flags, ...args) => {
    if (path.basename(name).startsWith('journal-previous-damaged-')) {
      assert.equal(flags, 'wx');
      throw Error('cannot preserve damaged generation');
    }
    return open(name, flags, ...args);
  });
  assert.throws(() => new Store(dir, catalog), /cannot preserve/);
  assert.deepEqual(contents(dir), before);
});

test('a new pending restore with a missing baseline cannot be treated as a legacy restore', (t) => {
  const { saves, source, backup } = saveFixture(fixture(t));
  saves.restore(backup.id, source);
  const op = saves._readOperation();
  delete op.safetyFilesDigest;
  saves._recordOperation({ ...op, pending: true, phase: 'writing' });
  const before = contents(source);
  assert.throws(() => new Saves(saves.root).recoverRestore(), /恢复记录损坏/);
  assert.equal(saves.pendingRestore().pending, true);
  assert.deepEqual(contents(source), before);
});

for (const kind of ['intent', 'journal']) {
  for (const saved of [false, true]) {
    test(kind + ' undo while queued behind a different mutation sends no IPC for ' + (saved ? 'saved' : 'initial') + ' A', async (t) => {
      const editor = draftEditor(t, kind);
      if (saved) { editor.capture(true); await editor.flush(); }
      editor.sent.length = 0;
      const blocking = editor.blockQueue();
      await editor.started;
      editor.edit('B');
      const queued = editor.flush();
      await new Promise(setImmediate);
      editor.edit('A');
      editor.resume();
      await Promise.all([blocking, queued]);
      await editor.flush();
      assert.deepEqual(editor.sent, []);
      assert.equal(editor.disk(), saved ? 'A' : undefined);
    });
  }
}

for (const action of ['window-close', 'hide']) {
  test(action + ' captures the visible profile and waits for the previous profile debounce', async () => {
    const writes = [],
      ready = Promise.withResolvers();
    const { run, context, log } = windowBoundary(action, null, false, {
      state: {
        state: {
          activeProfileId: 'B',
          profiles: [
            { id: 'A', notes: '' },
            { id: 'B', notes: '' },
          ],
        },
        drafts: new Map([['A', 'typed before switch']]),
        noteTimer: 1,
      },
      deps: {
        setTimeout() {},
        clearTimeout() {},
        doc: {
          querySelector: (selector) =>
            selector === '#note' ? { dataset: { profileId: 'B' }, value: 'visible edit' } : null,
        },
        async mutation(command) {
          writes.push([command.profileId, command.value]);
          if (command.profileId === 'A') await ready.promise;
        },
      },
    });
    const closing = run();
    await new Promise(setImmediate);
    assert.deepEqual(writes, [['A', 'typed before switch']]);
    assert.ok(!log.includes('close') && !log.includes('closed-overlay'));
    ready.resolve();
    await closing;
    assert.deepEqual(writes, [
      ['A', 'typed before switch'],
      ['B', 'visible edit'],
    ]);
    assert.equal(context.runtime.drafts.size, 0);
    assert.equal(log.at(-1), action === 'hide' ? 'closed-overlay' : 'close');
  });
}

test('migration stage cleanup preserves the original failure and releases busy', (t) => {
  const options = migrationFixture(fixture(t)), primary = Error('cannot populate stage');
  const mkdir = fs.mkdirSync;
  t.mock.method(fs, 'mkdirSync', (file, ...args) => {
    if (path.basename(file) === 'files') throw primary;
    return mkdir(file, ...args);
  });
  t.mock.method(fs, 'rmdirSync', () => { throw Object.assign(Error('cannot clean stage'), { code: 'EACCES' }); });
  assert.throws(() => bindHistoricalBackup(options), (error) => error === primary);
  assert.equal(options.saves.busy, false);
  assert.equal(options.saves.list().length, 1);
});

test('readPlain handles short reads and bounds allocation and reads when a file grows mid-read', (t) => {
  const { readPlain } = require('../src/core/read-plain.cjs');
  const file = path.join(fixture(t), 'bytes'), size = 80 * 1024;
  const original = crypto.randomBytes(size);
  fs.writeFileSync(file, original);
  const read = fs.readSync;
  let grow = false, total = 0;
  t.mock.method(fs, 'readSync', (fd, buffer, offset, length, position) => {
    assert.ok(buffer.byteLength <= size + 1 && length <= 64 * 1024);
    if (grow && total === 0) fs.appendFileSync(file, Buffer.alloc(4 * size));
    const count = read(fd, buffer, offset, Math.min(2500, length), position);
    total += count;
    return count;
  });
  assert.deepEqual(readPlain(file, size), original);
  assert.equal(total, size);
  total = 0; grow = true;
  assert.throws(() => readPlain(file, size), /变化/);
  assert.equal(total, size + 1);
});

test('readPlain binds the directory even when a replacement directory contains the same file', (t) => {
  const { readPlain } = require('../src/core/read-plain.cjs');
  const dir = fixture(t), parent = path.join(dir, 'selected'), other = path.join(dir, 'other');
  fs.mkdirSync(parent); fs.mkdirSync(other);
  const file = path.join(parent, 'manifest');
  fs.writeFileSync(file, 'original');
  fs.linkSync(file, path.join(other, 'manifest'));
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (name, ...args) => {
    if (name === file) {
      fs.renameSync(parent, path.join(dir, 'moved'));
      fs.renameSync(other, parent);
    }
    return open(name, ...args);
  });
  assert.throws(() => readPlain(file, 32), /打开时发生变化/);
});

test('compatible historical journal changed during confirmation cannot replace the preview', async (t) => {
  const store = new Store(fixture(t), catalog), historical = store.get(), before = contents(store.dir);
  const use = registeredHandler(registerProtectionHandlers, 'protection-use-journal', {
    crypto, store, owner: () => null, protectionJob: (_, work) => work(),
    protectionArchives: { history: async () => ({ compatible: true, journal: historical }) },
    dialog: { showMessageBox: async () => {
      historical.profiles[0].notes = 'different archive, same profile count';
      return { response: 1 };
    } },
  });
  await assert.rejects(use({}, 'history'), /历史手札已变化/);
  assert.deepEqual(contents(store.dir), before);
  assert.equal(store.revision, 0);
});
