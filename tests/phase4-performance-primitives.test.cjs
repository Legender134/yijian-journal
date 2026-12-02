'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { createGameEnvironmentCache } = require('../src/core/environment-cache.cjs');
const { readStableFile, readPlain } = require('../src/core/fs-stable.cjs');
const { Saves, sha } = require('../src/core/saves.cjs');
const { Store } = require('../src/core/store.cjs');
const { Timeline, readStable } = require('../src/core/timeline.cjs');
const { WindowLayout } = require('../src/core/window-layout.cjs');
const { bindHistoricalBackup } = require('../src/core/migration-recovery.cjs');
const { setBackupLock } = require('../src/core/backup-care.cjs');
const catalog = require('../src/data/catalog.cjs');
const { syntheticSave } = require('./fixtures.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yijian-phase4-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function section(source, start, end) {
  const a = source.indexOf(start),
    b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const linkDirectory = (from, to) =>
  fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');

test('game environment TTL, explicit refresh and invalidation isolate each detected snapshot', () => {
  let now = 0,
    calls = 0;
  const original = { installed: true, libraries: [{ path: 'first' }] };
  const cache = createGameEnvironmentCache({
    now: () => now,
    detect() {
      calls++;
      return original;
    },
  });
  assert.equal(cache.peek(), undefined);
  const first = cache.get();
  original.libraries[0].path = 'second';
  assert.throws(() => {
    first.libraries[0].path = 'caller';
  }, TypeError);
  for (now = 750; now < 5000; now += 750) assert.equal(cache.get(), first);
  assert.equal(cache.peek().libraries[0].path, 'first');
  assert.equal(calls, 1);
  now = 5000;
  assert.equal(cache.get().libraries[0].path, 'second');
  assert.equal(calls, 2);
  cache.invalidate();
  assert.equal(cache.peek(), undefined);
  assert.equal(calls, 2);
  cache.get();
  cache.get({ force: true });
  cache.get();
  assert.equal(calls, 4);
});

test('the actual guidance timer and window reconciliation share a probe without cloning a journal', (t) => {
  const store = new Store(fixture(t), catalog);
  const selected = 'synthetic-SaveGames';
  store.setPath('savePath', selected);
  const journal = store.get();
  journal.settings.savePath = '';
  const input = store.activeGuidanceInput();
  input.savePath = 'caller';
  assert.equal(store.get().settings.savePath, selected);
  assert.equal(store.activeGuidanceInput().savePath, selected);
  t.mock.method(store, 'get', () => assert.fail('poll cloned the entire journal'));
  const main = fs.readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8');
  let now = 0,
    probes = 0,
    reconciliations = 0,
    observations = 0,
    broadcasts = 0,
    tick;
  const context = {
    createGameEnvironmentCache: (options) => createGameEnvironmentCache({ ...options, now: () => now }),
    isTest: false,
    quitRequested: false,
    store,
    path,
    game: null,
    windowMonitor: null,
    detectGame() {
      probes++;
      return { installed: true, path: 'synthetic', build: String(probes) };
    },
    broadcast() {
      broadcasts++;
    },
    setInterval(fn, interval) {
      assert.equal(interval, 750);
      tick = fn;
      return { unref() {} };
    },
    bridge: {
      liveGuidance(source) {
        assert.equal(source, selected);
        assert.ok(context.getGame().installed);
        observations++;
        return { suppressedQuestIds: [] };
      },
      reconcileEnvironment() {
        reconciliations++;
        return false;
      },
    },
  };
  const bridgeOption = section(main, '      getGame: ', '\n');
  vm.runInNewContext(
    [
      section(main, 'const gameCache = ', '\nconst timelinePreviews'),
      section(main, 'let gameCheckedAt', '\nlet activity'),
      section(main, 'function readGuidance(', '\nfunction readCompanion('),
      section(main, 'function refreshGameEnvironment()', '\nfunction prepareConfiguredTimeline()'),
      'this.getGame = ({' + bridgeOption + '}).getGame;',
      section(main, "    let lastGuidance = '';", '    appUpdates'),
    ].join('\n'),
    context,
  );
  for (now = 0; now < 5000; now += 750) {
    tick();
    context.refreshGameEnvironment();
  }
  assert.deepEqual([probes, reconciliations, observations, broadcasts], [1, 1, 7, 1]);
  now = 5000;
  context.refreshGameEnvironment();
  tick();
  assert.deepEqual([probes, reconciliations, observations, broadcasts], [2, 2, 8, 1]);
});

test('1001 complete backups share one cold/hot inventory, including a damaged manifest', (t) => {
  const dir = fixture(t),
    saves = new Saves(path.join(dir, 'backups'));
  const bytes = syntheticSave({ full: true }),
    hash = sha(bytes);
  const expected = [];
  for (let i = 0; i < 1001; i++) {
    const createdAt = new Date(1700000000000 + i).toISOString();
    const id = createdAt.replace(/[:.Z]/g, '-') + '_' + crypto.randomUUID();
    const backup = path.join(saves.root, id);
    fs.mkdirSync(path.join(backup, 'files'), { recursive: true });
    fs.writeFileSync(path.join(backup, 'files', '1.sav'), bytes);
    const kind = i % 2 ? 'manual' : 'safety',
      label = '长期保护 ' + i,
      source = path.join(dir, 'SaveGames');
    fs.writeFileSync(
      path.join(backup, 'manifest.json'),
      JSON.stringify({
        schema: 1,
        id,
        label,
        source,
        kind,
        createdAt,
        files: [{ name: '1.sav', sha256: hash, bytes: bytes.length, modifiedAt: createdAt }],
      }),
    );
    const verificationError = i === 0 ? 'synthetic previous check' : '';
    if (i % 10 === 0)
      fs.writeFileSync(
        path.join(backup, 'verification.json'),
        JSON.stringify({ schema: 1, at: i, error: verificationError }),
      );
    expected.push({
      id,
      label,
      source,
      kind,
      createdAt,
      count: 1,
      bytes: bytes.length,
      locked: kind === 'safety',
      verificationError,
    });
  }
  expected.reverse();
  const badId = '2020-01-01T00-00-00-000-_' + crypto.randomUUID();
  const bad = path.join(saves.root, badId);
  fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, 'manifest.json'), '{');
  let scans = 0;
  const readdir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (file, ...args) => {
    if (file === saves.root) scans++;
    return readdir(file, ...args);
  });
  const start = performance.now(),
    cold = saves.scanBackups(),
    middle = performance.now();
  const warm = saves.scanBackups(),
    end = performance.now();
  t.diagnostic(
    '1001 backups + 1 damaged: cold ' +
      (middle - start).toFixed(1) +
      ' ms, hot ' +
      (end - middle).toFixed(1) +
      ' ms',
  );
  assert.ok(middle - start < 5000, 'cold scan exceeds 5 s');
  assert.ok(end - middle < 1500, 'hot scan exceeds 1.5 s');
  assert.equal(scans, 2);
  assert.deepEqual(cold.backups, expected);
  assert.deepEqual(warm, cold);
  assert.equal(cold.anomalies.length, 1);
  assert.equal(cold.anomalies[0].id, badId);
  assert.equal(cold.anomalies[0].reasonCode, 'BACKUP_MANIFEST_INVALID_JSON');
  const opens = t.mock.method(fs, 'openSync');
  const realpaths = t.mock.method(fs.realpathSync, 'native');
  cold.backups[0].label = 'caller';
  assert.deepEqual(saves.list(), expected);
  assert.deepEqual(saves.anomalies(), warm.anomalies);
  if (fs.lstatSync(saves.root, { bigint: true }).ino !== 0n) {
    assert.deepEqual(
      opens.mock.calls.map((call) => call.arguments[0]),
      Array(2).fill(path.join(bad, 'manifest.json')),
    );
    // Root is realpath-checked at start+end of each scan plus the uncached bad dir; 0 on the 1,001 healthy cached subdirs.
    const realpathTargets = realpaths.mock.calls.map((call) => call.arguments[0]);
    assert.deepEqual(realpathTargets, [saves.root, bad, saves.root, saves.root, bad, saves.root]);
  }
});

test('metadata versions follow edits, replacements, missing files, verification receipts and directory junctions', (t) => {
  const dir = fixture(t),
    source = path.join(dir, 'save'),
    saves = new Saves(path.join(dir, 'backups'));
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, '1.sav'), 'synthetic progress');
  const { id } = saves.capture(source, 'first');
  const backup = saves.directory(id),
    file = path.join(backup, 'manifest.json');
  const receipt = path.join(backup, 'verification.json');
  const row = () => saves.scanBackups().backups[0];
  assert.equal(row().label, 'first');
  saves.rename(id, 'other');
  assert.equal(row().label, 'other');
  assert.equal(setBackupLock({ saves, id, locked: true }).locked, true);
  assert.equal(row().locked, true);
  saves.recordCheck(id, 'failed');
  assert.equal(row().verificationError, 'failed');
  const prior = fs.readFileSync(receipt, 'utf8');
  fs.writeFileSync(receipt, prior.replace('failed', 'broken'));
  assert.equal(row().verificationError, 'broken');
  fs.unlinkSync(receipt);
  assert.equal(row().verificationError, '');
  const directoryTime = fs.statSync(backup).mtime;
  fs.writeFileSync(receipt, prior);
  fs.utimesSync(backup, directoryTime, directoryTime);
  assert.equal(row().verificationError, 'failed', 'a receipt created after a negative lookup is visible');
  fs.unlinkSync(receipt);
  linkDirectory(source, receipt);
  assert.match(row().verificationError, /无法读取/);
  fs.unlinkSync(receipt);
  const before = fs.statSync(file),
    text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace('other', 'third'));
  fs.utimesSync(file, before.atime, before.mtime);
  assert.equal(row().label, 'third');
  const replace = file + '.replace';
  fs.writeFileSync(replace, text.replace('other', 'fresh'));
  fs.utimesSync(replace, before.atime, before.mtime);
  fs.renameSync(replace, file);
  assert.equal(row().label, 'fresh');
  assert.equal(saves.verify(id).manifest.label, 'fresh');
  fs.unlinkSync(file);
  assert.equal(saves.scanBackups().anomalies[0].reasonCode, 'BACKUP_MANIFEST_MISSING');
  linkDirectory(source, file);
  assert.equal(saves.scanBackups().anomalies[0].reasonCode, 'BACKUP_MANIFEST_UNSAFE');
  fs.unlinkSync(file);
  fs.writeFileSync(file, text);
  assert.equal(row().label, 'other');
  const external = path.join(dir, 'parked');
  fs.renameSync(backup, external);
  assert.deepEqual(saves.scanBackups(), { backups: [], anomalies: [] });
  fs.renameSync(external, backup);
  assert.equal(row().label, 'other');
  fs.renameSync(backup, external);
  linkDirectory(external, backup);
  assert.deepEqual(saves.scanBackups(), { backups: [], anomalies: [] });
  assert.throws(() => saves.directory(id), /链接|跳转/);
  assert.equal(saves.backupMetadata.has(id), false);
});

test('timeline byte counts reuse verified sizes, notice deletion and release retired blobs after rotation', (t) => {
  const dir = fixture(t),
    root = path.join(dir, 'timeline');
  const timeline = new Timeline(root),
    a = syntheticSave({ seconds: 111 }),
    b = syntheticSave({ seconds: 222 });
  const first = timeline.record(a, 'auto', 1000);
  const file = path.join(timeline.blobs, first.hash + '.sav');
  let probes = 0;
  for (const method of ['statSync', 'lstatSync']) {
    const stat = fs[method];
    t.mock.method(fs, method, (name, ...args) => {
      if (name === file) probes++;
      return stat(name, ...args);
    });
  }
  assert.equal(timeline.summary().bytes, a.length);
  assert.equal(probes, 0);
  const reopened = new Timeline(root);
  assert.equal(reopened.summary().bytes, a.length);
  const initial = probes;
  assert.ok(initial > 0);
  assert.equal(reopened.summary().bytes, a.length);
  assert.equal(probes, initial);
  fs.renameSync(file, file + '.parked');
  assert.equal(reopened.summary().bytes, 0);
  fs.renameSync(file + '.parked', file);
  assert.equal(reopened.summary().bytes, a.length);
  timeline.record(b, 'auto', 10000000);
  timeline.commit({ ...timeline.data });
  timeline.collect();
  assert.equal(fs.existsSync(file), false);
  assert.equal(timeline.blobSizes.has(first.hash), false);
  assert.equal(timeline.summary().bytes, b.length);
});

test('timeline writer enforces record and encoded UTF-8 limits before changing either index copy', (t) => {
  const timeline = new Timeline(fixture(t));
  timeline.record(syntheticSave(), 'manual');
  timeline.stop();
  const before = timeline.data;
  const bytes = fs.readFileSync(timeline.file),
    previous = fs.readFileSync(timeline.file + '.previous');
  const overhead = Buffer.byteLength(JSON.stringify({ ...before, source: '' }, null, 2));
  const source = '界'.repeat(Math.ceil((32 * 1024 * 1024 + 1 - overhead) / 3));
  for (const [next, error] of [
    [{ ...before, records: Array(100001).fill(before.records[0]) }, /100000 条记录/],
    [{ ...before, retired: Array(100001).fill(before.records[0].hash) }, /100000 条记录/],
    [{ ...before, source }, /32 MiB/],
  ]) {
    assert.throws(() => timeline.commit(next), error);
    assert.equal(timeline.data, before);
    assert.deepEqual(fs.readFileSync(timeline.file), bytes);
    assert.deepEqual(fs.readFileSync(timeline.file + '.previous'), previous);
  }
  assert.deepEqual(new Timeline(timeline.root).data, before);
});

test('background refresh ignores only the two relative node times and still publishes the newest environment', async () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const env = {
    saves: { files: [] },
    health: {},
    backups: [],
    recent: null,
    protectionExportResult: null,
    timeline: {
      count: 1,
      bytes: 24,
      nodes: [
        {
          reason: '',
          nearestAt: null,
          record: {
            id: 'node',
            at: 1,
            label: '',
            note: '',
            bookmarked: false,
            ageSeconds: 15,
            gapSeconds: 5,
          },
        },
        { reason: '等待', nearestAt: null, record: null },
      ],
    },
  };
  let next,
    renders = 0,
    previews = 0;
  const context = {
    environment: env,
    call: async () => next,
    render: (preserve) => {
      assert.equal(preserve, true);
      renders++;
    },
    recipeDiscoverySourceSignature: () => '',
    refreshReadingsPending: false,
    refreshRequest: 0,
    worldView: {},
    materialView: {},
    journeyDraft: null,
    route: 'saves',
    currentDrawer: null,
    referenceSaveName: undefined,
    referenceFollow: false,
    root: {},
    entityPreviews: {
      refreshOutside() {
        previews++;
      },
    },
  };
  vm.runInNewContext(
    section(renderer, 'async function refreshLiveNpcDetail(', '\nasync function handle('),
    context,
  );
  next = structuredClone(env);
  const record = next.timeline.nodes[0].record;
  record.ageSeconds += 5;
  record.gapSeconds += 5;
  await context.refresh(true);
  assert.deepEqual([renders, previews], [0, 0]);
  assert.equal(context.environment, next);
  assert.equal(context.environment.timeline.nodes[0].record.ageSeconds, 20);
  for (const change of [
    (e) => {
      e.timeline.nodes[0].record.id = 'new';
    },
    (e) => {
      e.timeline.nodes[0].record.label = '收藏';
    },
    (e) => {
      e.timeline.nodes[0].record.note = '备注';
    },
    (e) => {
      e.timeline.nodes[0].record.at++;
    },
    (e) => {
      e.timeline.nodes[0].record.bookmarked = true;
    },
    (e) => {
      e.timeline.nodes[0].reason = '附近没有可用存档';
    },
    (e) => {
      e.timeline.nodes[1].nearestAt = 42;
    },
    (e) => {
      e.timeline.nodes[0].ageSeconds = 3;
    },
    (e) => {
      e.timeline.count++;
    },
    (e) => {
      e.timeline.bytes++;
    },
    (e) => {
      e.saves.files.push({ name: '1.sav' });
    },
    (e) => {
      e.backups.push({ id: 'copy' });
    },
    (e) => {
      e.health.gapSeconds = 1;
    },
    (e) => {
      e.recent = { name: '1.sav' };
    },
    (e) => {
      e.protectionExportResult = { status: 'failed' };
    },
  ]) {
    next = structuredClone(context.environment);
    change(next);
    renders = 0;
    await context.refresh(true);
    assert.equal(renders, 1, String(change));
    assert.equal(context.environment, next);
  }
  renders = 0;
  next = structuredClone(next);
  await context.refresh(false);
  assert.equal(renders, 1);
});

test('stable file reads reject oversized files before open and stop growth within a single sentinel byte', (t) => {
  const dir = fixture(t),
    file = path.join(dir, 'limited');
  const bytes = crypto.randomBytes(150 * 1024);
  fs.writeFileSync(file, bytes);
  assert.deepEqual(readStableFile(file, { maxBytes: bytes.length }), bytes);
  assert.deepEqual(readPlain(file, bytes.length), bytes);
  assert.deepEqual(require('../src/core/read-plain.cjs').readPlain(file, bytes.length), bytes);
  assert.equal(readStableFile(path.join(dir, 'absent'), { maxBytes: 1, optional: true }), null);
  assert.throws(() => readStableFile(path.join(dir, 'absent')), { code: 'ENOENT' });
  assert.throws(() => readStableFile(dir), /普通文件/);
  const open = t.mock.method(fs, 'openSync');
  assert.throws(() => readStableFile(file, { maxBytes: bytes.length - 1, optional: true }), /大小限制/);
  assert.equal(open.mock.callCount(), 0);
  open.mock.restore();
  const read = fs.readSync;
  let total = 0,
    opened;
  t.mock.method(fs, 'readSync', (fd, buffer, offset, length, position) => {
    assert.ok(length <= 64 * 1024);
    if (!total) fs.appendFileSync(file, Buffer.alloc(200 * 1024));
    opened = fd;
    const count = read(fd, buffer, offset, length, position);
    total += count;
    return count;
  });
  assert.throws(() => readStableFile(file, { maxBytes: bytes.length }), /变化/);
  assert.equal(total, bytes.length + 1);
  assert.throws(() => fs.fstatSync(opened), { code: 'EBADF' });
});

test('stable reads catch same-size changes and retain the primary error if closing also fails', (t) => {
  const dir = fixture(t),
    file = path.join(dir, 'bytes');
  fs.writeFileSync(file, 'original');
  fs.utimesSync(file, new Date(0), new Date(0));
  const read = fs.readSync,
    close = fs.closeSync;
  let tampered = false,
    opened;
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    opened = fd;
    const count = read(fd, ...args);
    if (!tampered) {
      tampered = true;
      fs.writeFileSync(file, 'modified');
    }
    return count;
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    close(fd);
    if (fd === opened) throw Error('secondary close error');
  });
  assert.throws(() => readStableFile(file, { maxBytes: 8 }), { code: 'FILE_CHANGED' });
  assert.throws(() => fs.fstatSync(opened), { code: 'EBADF' });
});

test('a file symlink is rejected before its target can be opened', (t) => {
  const dir = fixture(t),
    target = path.join(dir, 'plain'),
    link = path.join(dir, 'linked-file');
  fs.writeFileSync(target, 'private fixture');
  try {
    fs.symlinkSync(target, link, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    // Windows may deny file-symlink creation. Use a real junction's link stat
    // for the same leaf guard, without requiring Developer Mode on the host.
    const junction = path.join(dir, 'junction');
    const inside = path.join(dir, 'inside');
    fs.mkdirSync(inside);
    linkDirectory(inside, junction);
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (file, ...args) => lstat(file === link ? junction : file, ...args));
    t.diagnostic('Windows denied creation of a file symlink; used the link stat of a real junction');
  }
  const open = t.mock.method(fs, 'openSync');
  assert.throws(() => readStableFile(link, { maxBytes: 32, optional: true }), /含链接/);
  assert.equal(open.mock.callCount(), 0);
});

test('layout, migration and timeline share no-link reads, including nested directory junctions', (t) => {
  const dir = fixture(t),
    payload = path.join(dir, 'payload'),
    source = path.join(dir, 'source');
  const nested = path.join(payload, 'nested'),
    alias = path.join(dir, 'redirected');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, '1.sav'), 'synthetic progress');
  const rect = { x: 3, y: 4, width: 600, height: 400 };
  const layout = path.join(nested, 'window-layout.json'),
    encoded = JSON.stringify({ main: rect });
  fs.writeFileSync(layout, encoded);
  assert.deepEqual(new WindowLayout(nested).get('main'), rect);
  assert.equal(readStable(layout).toString(), encoded);
  linkDirectory(payload, alias);
  const through = path.join(alias, 'nested', 'window-layout.json');
  assert.throws(
    () => readStableFile(through, { maxBytes: 4096, optional: true, checkParent: true }),
    /目录含链接/,
  );
  assert.throws(
    () => readPlain(alias + path.sep + '..' + path.sep + path.relative(dir, layout), 4096),
    /目录含链接/,
  );
  assert.throws(() => readStable(through), /目录含链接/);
  assert.equal(new WindowLayout(path.dirname(through)).get('main'), null);
  linkDirectory(nested, path.join(payload, 'manifest.json'));
  const saves = new Saves(path.join(dir, 'backups'));
  assert.throws(
    () => bindHistoricalBackup({ saves, source, payloadDirectory: payload, stopped: () => true }),
    /含链接/,
  );
  assert.deepEqual(saves.list(), []);
  assert.equal(fs.readFileSync(path.join(source, '1.sav'), 'utf8'), 'synthetic progress');
  assert.throws(() => readStableFile(path.join(payload, 'manifest.json'), { optional: true }), /含链接/);
});

test('H1: launch safety and native bridge authorization force a fresh game probe inside the 5s TTL', (t) => {
  const { GameBridge } = require('../src/core/game-bridge.cjs');
  const dir = fixture(t),
    timeline = new Timeline(path.join(dir, 'timeline')),
    bridgeRoot = path.join(dir, 'bridge');
  let probes = 0;
  let current = { installed: false, path: '', build: '' };
  const cache = createGameEnvironmentCache({
    now: () => 0,
    detect() {
      probes++;
      return current;
    },
  });
  const bridge = new GameBridge(bridgeRoot, timeline, {
    getGame: (options) => cache.get(options),
    stopped: () => true,
  });
  assert.equal(cache.get().installed, false);
  assert.equal(probes, 1);
  // Polling reuses cached snapshot inside TTL.
  assert.equal(cache.get().installed, false);
  assert.equal(probes, 1);
  // Launch safety must force a live detect even at t=0.
  current = { installed: true, path: path.join(dir, 'missing-game'), build: '0' };
  bridge.assertLaunchSafe();
  assert.equal(probes, 2);
  // installation({ force: true }), install(), disable(), and assertReady() also force a live detect.
  bridge.installation({ force: true });
  assert.equal(probes, 3);
  assert.throws(() => bridge.install(), /只支持已验证的游戏 Build|Unicode/);
  assert.equal(probes, 4);
  assert.throws(() => bridge.disable(), /尚未找到|不支持|无法/);
  assert.equal(probes, 5);
  timeline.data = { ...timeline.data, nativeProtocol: 2, source: path.join(dir, '76561190000000000', 'SaveGames') };
  bridge.grantBinding = 'synthetic-grant';
  assert.throws(() => bridge.assertReady(), /只支持已验证的游戏 Build|尚未安装/);
  assert.equal(probes, 6);
});

test('H2: timeline beginSave refuses full index before pending and record/enableProtected refuse before writing orphan blob', (t) => {
  const dir = fixture(t),
    source = path.join(dir, 'SaveGames');
  fs.mkdirSync(source);
  const timeline = new Timeline(path.join(dir, 'timeline'));
  timeline.configure(source, true, 30);
  const first = timeline.record(syntheticSave({ seconds: 10 }), 'manual', 1000);
  // Fill in-memory index to 100,000 records (even with auto records, monotonic pre-check refuses).
  const full = Array.from({ length: 100000 }, (_, i) => ({
    ...first,
    id: crypto.randomUUID(),
    at: 1000 + i,
    bookmarked: i > 0,
  }));
  timeline.data = { ...timeline.data, records: full };
  const blobsBefore = fs.readdirSync(timeline.blobs).sort();
  assert.throws(() => timeline.beginSave(crypto.randomUUID(), 'auto'), /100000 条记录/);
  assert.equal(timeline.data.pending, null);
  const extra = syntheticSave({ seconds: 999 });
  assert.throws(() => timeline.record(extra, 'manual', 200000), /100000 条记录/);
  assert.deepEqual(fs.readdirSync(timeline.blobs).sort(), blobsBefore);
  // enableProtected must also check index limits BEFORE writing any blob for an existing 29.sav.
  fs.writeFileSync(path.join(source, '29.sav'), extra);
  timeline.data = { ...timeline.data, ownerHash: '' };
  assert.throws(() => timeline.enableProtected(source, extra), /100000 条记录/);
  assert.deepEqual(fs.readdirSync(timeline.blobs).sort(), blobsBefore);
  // Near 32 MiB encoded size, beginSave rejects before setting pending (accounting for 4,000-char map headroom).
  const huge = '界'.repeat(Math.ceil((32 * 1024 * 1024 - 16 * 1024) / 3));
  timeline.data = { ...timeline.data, records: [first], ownerHash: first.hash, source: huge };
  assert.throws(() => timeline.beginSave(crypto.randomUUID(), 'manual'), /32 MiB/);
  assert.equal(timeline.data.pending, null);
});

test('H3: refreshGameEnvironment blocks synchronous re-entrancy from tray feedback while preserving retry on error', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8');
  let calls = 0,
    reentered = 0,
    shouldThrow = true;
  const cache = createGameEnvironmentCache({
    now: () => 0,
    detect: () => ({ installed: true, path: 'synthetic', build: '1' }),
  });
  const context = {
    isTest: false,
    quitRequested: false,
    game: null,
    gameCache: cache,
    path,
    windowMonitor: { setTarget() {} },
    autoBackup: { check() {} },
    bridge: {
      reconcileEnvironment() {
        calls++;
        // Simulate synchronous fail() -> resultFeedback() -> updateTray() -> refreshGameEnvironment().
        reentered++;
        context.refreshGameEnvironment();
        if (shouldThrow) throw Error('synthetic reconcile failure');
        return false;
      },
    },
  };
  vm.runInNewContext(
    section(main, 'let gameCheckedAtLastRefresh;', '\nlet activity') +
      '\n' +
      section(main, 'function refreshGameEnvironment()', '\nfunction prepareConfiguredTimeline()'),
    context,
  );
  assert.throws(() => context.refreshGameEnvironment(), /synthetic reconcile failure/);
  assert.equal(calls, 1);
  assert.equal(reentered, 1);
  // Because the failed reconciliation did not mark the snapshot processed, a later retry runs once.
  shouldThrow = false;
  context.refreshGameEnvironment();
  assert.equal(calls, 2);
  // Once succeeded, repeating with the same cached snapshot is a no-op.
  context.refreshGameEnvironment();
  assert.equal(calls, 2);
});

test('M2 & M3: backup scan catches root redirection and timeline/migration reject ancestor junctions before writing', (t) => {
  const dir = fixture(t),
    actualParent = path.join(dir, 'actual-parent'),
    aliasParent = path.join(dir, 'alias-parent'),
    source = path.join(dir, 'source');
  fs.mkdirSync(path.join(actualParent, 'timeline', 'blobs'), { recursive: true });
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, '1.sav'), syntheticSave({ full: true, seconds: 20 }));
  linkDirectory(actualParent, aliasParent);
  const throughTimeline = new Timeline(path.join(actualParent, 'timeline'));
  // Repoint timeline.blobs through an ancestor junction; blob() must reject BEFORE writing any .sav.
  throughTimeline.blobs = path.join(aliasParent, 'timeline', 'blobs');
  assert.throws(() => throughTimeline.blob(syntheticSave({ full: true, seconds: 30 })), /链接/);
  assert.deepEqual(fs.readdirSync(path.join(actualParent, 'timeline', 'blobs')), []);
  // Migration binding rejects an ancestor junction on payloadDirectory before reading or registering.
  const payloadReal = path.join(actualParent, 'payload');
  fs.mkdirSync(payloadReal, { recursive: true });
  const saves = new Saves(path.join(dir, 'backups'));
  assert.throws(
    () =>
      bindHistoricalBackup({
        saves,
        source,
        payloadDirectory: path.join(aliasParent, 'payload'),
        stopped: () => true,
      }),
    /链接/,
  );
  assert.deepEqual(saves.list(), []);
  // Mid-scan root path redirection must fail closed at the end of scanBackups().
  const origNative = fs.realpathSync.native;
  let rootCalls = 0;
  t.mock.method(fs.realpathSync, 'native', (target, ...args) => {
    if (target === saves.root && ++rootCalls === 2) return path.dirname(saves.root);
    return origNative(target, ...args);
  });
  assert.throws(() => saves.scanBackups(), { code: 'BACKUP_DIRECTORY_UNSAFE' });
  assert.equal(rootCalls, 2);
});
