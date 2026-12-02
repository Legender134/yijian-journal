'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const catalog = require('../src/data/catalog.cjs');
const { defaults } = require('../src/core/store.cjs');
const { Timeline } = require('../src/core/timeline.cjs');
const { Saves } = require('../src/core/saves.cjs');
const { ProtectionArchives } = require('../src/core/protection-archives.cjs');
const { StartupRecovery, isolation, MARKER } = require('../src/core/startup-recovery.cjs');
const { resolveActiveTimelineDirectory } = require('../src/core/data-layout.cjs');
const migration = require('../src/core/migration.cjs');
const complete = require('../src/core/complete-migration.cjs');
const codec = require('../src/core/protection-collection.cjs');
const { syntheticSave } = require('./fixtures.cjs');
const { resolveContainedPath } = require('../scripts/smoke-paths.cjs');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const junction = process.platform === 'win32' ? 'junction' : 'dir';

function fixture(t) {
  const parent = resolveContainedPath(path.resolve(__dirname, '..'), '.test-data');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'phase3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function tree(directory) {
  if (!fs.existsSync(directory)) return null;
  return Object.fromEntries(fs.readdirSync(directory, { withFileTypes: true }).map((entry) => {
    const file = path.join(directory, entry.name);
    return [entry.name, entry.isDirectory() ? tree(file) : fs.readFileSync(file)];
  }));
}
function machine(dir, name) {
  const dataRoot = path.join(dir, name), source = path.join(dir, name + '-slots');
  fs.mkdirSync(dataRoot);
  fs.mkdirSync(source);
  const journal = defaults();
  journal.profiles[0].name = name;
  journal.profiles[0].notes = name + ' 的笔记';
  journal.settings.savePath = source;
  write(path.join(dataRoot, 'journal.json'), journal);
  return { dataRoot, source, journal, archives: new ProtectionArchives(dataRoot, () => source) };
}
function nodeFor(machine, directory, label, seconds) {
  const timeline = new Timeline(path.join(machine.dataRoot, directory));
  const bytes = syntheticSave({ full: true, seconds });
  timeline.configure(machine.source, false, 30);
  const node = timeline.record(bytes, 'manual');
  timeline.updateNode(node.id, { bookmarked: true, label, note: label + '说明' });
  return { id: node.id, label, bytes };
}
function brokenRecovery(dataRoot) {
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'journal.json'), 'damaged current');
  fs.writeFileSync(path.join(dataRoot, 'journal.json.previous'), 'damaged previous');
  return new StartupRecovery(dataRoot, catalog);
}
async function isolate(machine) {
  const input = path.join(machine.dataRoot, 'incoming.json');
  write(input, machine.journal);
  const recovery = brokenRecovery(machine.dataRoot);
  const preview = await recovery.preview('json', input);
  await recovery.confirm(preview.token);
  return isolation(machine.dataRoot);
}
async function exportedNode(file, targetDirectory, node) {
  const imported = await migration.importProtection({ file, targetDirectory });
  assert.equal(imported.nodes, 1);
  const { manifest } = await migration.readProtectionIndex({ file });
  const hash = sha(node.bytes);
  assert.deepEqual(manifest.entries.map((entry) => entry.path), [
    'originals/journal.json', 'originals/game-timeline/timeline.json', 'game-timeline/blobs/' + hash + '.sav',
  ]);
  assert.equal(manifest.entries[2].sha256, hash);
  const archived = await migration.readTimelineNode({ directory: targetDirectory, id: node.id });
  assert.equal(archived.record.hash, hash);
  assert.equal(archived.record.label, node.label);
  assert.equal(archived.record.note, node.label + '说明');
  assert.equal(archived.record.bookmarked, true);
  assert.deepEqual(archived.bytes, node.bytes);
}
async function exportFromMain(machine, marker, file) {
  const main = fs.readFileSync(path.join(__dirname, '../src/main.cjs'), 'utf8');
  const start = main.indexOf("    handle('protection-export',");
  const end = main.indexOf("    handle('backup-lock',", start);
  assert.ok(start >= 0 && end > start);
  let handler;
  vm.runInNewContext(main.slice(start, end), {
    handle: (_name, run) => { handler = run; },
    app: { getPath: () => machine.dataRoot },
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: file }) },
    isTest: true, owner() {}, path, saves: {}, pendingBackupCare: () => [], resultFeedback() {},
    protectionJob: (_label, run) => run(), protectionArchives: machine.archives, recoveredIsolation: marker,
    exportComplete: async (options) => {
      assert.equal(options.timelineDirectory, marker?.timelineDirectory || 'game-timeline');
      return complete.exportComplete(options);
    },
  });
  return handler({});
}

for (const oldState of ['intact', 'missing', 'damaged']) {
  test('all export entry points use the recovered timeline with the old tree ' + oldState, async (t) => {
    const dir = fixture(t), sender = machine(dir, 'recovered');
    const old = path.join(sender.dataRoot, 'game-timeline');
    if (oldState !== 'missing') nodeFor(sender, 'game-timeline', '旧书签', 111);
    if (oldState === 'damaged') fs.writeFileSync(path.join(old, 'timeline.json'), 'corrupt old JSON');
    const marker = await isolate(sender);
    const markFile = path.join(sender.dataRoot, MARKER), markBytes = fs.readFileSync(markFile);
    const oldTree = tree(old);
    const node = nodeFor(sender, marker.timelineDirectory, '新书签', 222);
    const plan = await migration.planProtectionExports(sender);
    assert.equal(plan.timelineDirectory, marker.timelineDirectory);
    assert.equal(plan.parts[0].entries, 3);
    const active = path.join(sender.dataRoot, marker.timelineDirectory, 'timeline.json');
    assert.equal(plan.parts[0].bytes, fs.statSync(active).size +
      fs.statSync(path.join(sender.dataRoot, 'journal.json')).size + node.bytes.length);
    for (const entry of ['direct', 'complete', 'main']) {
      const file = path.join(dir, entry + '.yijian-protection');
      if (entry === 'direct') await migration.exportProtection({ ...sender, file });
      if (entry === 'complete') await complete.exportComplete({ ...sender, file });
      if (entry === 'main') await exportFromMain(sender, marker, file);
      await exportedNode(file, path.join(dir, 'import-' + entry), node);
      assert.deepEqual(tree(old), oldTree);
      assert.deepEqual(fs.readFileSync(markFile), markBytes);
    }
  });
}
test('an absent or empty active timeline exports zero nodes even when the isolated tree is valid', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'empty');
  nodeFor(sender, 'game-timeline', '只在旧目录', 10);
  const marker = await isolate(sender), active = path.join(sender.dataRoot, marker.timelineDirectory);
  for (const state of ['absent', 'empty']) {
    if (state === 'empty') fs.mkdirSync(active);
    const options = { ...sender, limits: { entries: 1 }, file: path.join(dir, state + '.yijian-protection') };
    assert.equal((await migration.planProtectionExports(options)).parts[0].entries, 1);
    assert.equal((await complete.exportComplete(options)).nodes, 0);
    assert.equal((await migration.previewProtection(options)).nodes, 0);
    assert.equal(fs.existsSync(active), state === 'empty');
  }
});
test('the default timeline round-trips through the main export before any recovery', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'default'), file = path.join(dir, 'export');
  const node = nodeFor(sender, 'game-timeline', '默认书签', 42);
  assert.equal((await migration.planProtectionExports(sender)).timelineDirectory, 'game-timeline');
  await exportFromMain(sender, null, file);
  await exportedNode(file, path.join(dir, 'import'), node);
});
test('timeline selection rejects mismatches, unsafe names and redirects without publishing', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'layout'), file = path.join(dir, 'blocked');
  // Without any isolation marker on disk, invalid names still fail syntax validation and non-default names fail closed.
  for (const name of ['../game-timeline', 'game-timeline-recovered-X/child',
    'game-timeline-recovered-X\\child', 'game-timeline-recovered-..', dir, null, '']) {
    assert.throws(() => resolveActiveTimelineDirectory(sender.dataRoot, name), /目录名称无效/);
  }
  assert.throws(
    () => resolveActiveTimelineDirectory(sender.dataRoot, 'game-timeline-recovered-before'),
    /隔离记录不一致/,
  );
  const marker = await isolate(sender), markFile = path.join(sender.dataRoot, MARKER);
  const before = fs.readFileSync(markFile);
  for (const name of ['game-timeline', '../game-timeline', 'game-timeline-recovered-X/child',
    'game-timeline-recovered-X\\child', 'game-timeline-recovered-..', dir, null, '']) {
    for (const run of [migration.planProtectionExports, migration.exportProtection, complete.exportComplete])
      await assert.rejects(run({ ...sender, file, timelineDirectory: name }), /时间线目录/);
  }
  fs.symlinkSync(sender.source, path.join(sender.dataRoot, marker.timelineDirectory), junction);
  assert.throws(() => resolveActiveTimelineDirectory(sender.dataRoot), /链接/);
  const redirectedRoot = path.join(dir, 'linked-root');
  fs.symlinkSync(sender.dataRoot, redirectedRoot, junction);
  assert.throws(() => resolveActiveTimelineDirectory(redirectedRoot), /链接/);
  assert.deepEqual(fs.readFileSync(markFile), before);
  assert.equal(fs.existsSync(file), false);
});
test('the dotted isolation marker also selects the active directory and conflicting records fail closed', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'marker'), marker = await isolate(sender);
  const original = path.join(sender.dataRoot, MARKER);
  const dotted = path.join(sender.dataRoot, '.startup-recovery-isolation.json');
  fs.renameSync(original, dotted);
  const before = fs.readFileSync(dotted);
  const node = nodeFor(sender, marker.timelineDirectory, '活动书签', 43), file = path.join(dir, 'export');
  await complete.exportComplete({ ...sender, file });
  await exportedNode(file, path.join(dir, 'import'), node);
  assert.deepEqual(fs.readFileSync(dotted), before);
  // Mixed UUIDs across timeline/bridge/retained inside a single marker fail validation.
  write(original, { ...marker, timelineDirectory: 'game-timeline-recovered-' + crypto.randomUUID() });
  assert.throws(() => resolveActiveTimelineDirectory(sender.dataRoot), /恢复隔离记录无法读取/);
  // Non-UUID 36-char hex string fails strict 8-4-4-4-12 UUID format validation.
  const bogusId = 'a'.repeat(36);
  write(original, {
    schema: 1,
    disableAutoDiscovery: true,
    timelineDirectory: 'game-timeline-recovered-' + bogusId,
    bridgeDirectory: 'game-bridge-recovered-' + bogusId,
    retainedDirectory: 'journal-recovery-' + bogusId,
  });
  assert.throws(() => resolveActiveTimelineDirectory(sender.dataRoot), /恢复隔离记录无法读取/);
  // Two individually valid markers with different generations fail conflict detection.
  const otherId = crypto.randomUUID();
  write(original, {
    schema: 1,
    disableAutoDiscovery: true,
    timelineDirectory: 'game-timeline-recovered-' + otherId,
    bridgeDirectory: 'game-bridge-recovered-' + otherId,
    retainedDirectory: 'journal-recovery-' + otherId,
  });
  assert.throws(() => resolveActiveTimelineDirectory(sender.dataRoot), /隔离记录不一致/);
});

async function senderWithHistory(dir, { currentBackups = 1, large = false } = {}) {
  const history = machine(dir, 'A'), sender = machine(dir, 'B');
  for (const [m, count] of [[history, 1], [sender, currentBackups]]) {
    const name = m.journal.profiles[0].name;
    const node = nodeFor(m, 'game-timeline', name + '书签', name === 'A' ? 101 : 202);
    fs.writeFileSync(path.join(m.source, '1.sav'), node.bytes);
    if (large) fs.writeFileSync(path.join(m.source, 'fixture.bin'), Buffer.alloc(150000, name.charCodeAt(0)));
    const backups = new Saves(path.join(m.dataRoot, 'save-backups'));
    for (let i = 0; i < count; i++) backups.capture(m.source, name + i);
  }
  const previous = path.join(dir, 'A.yijian-protection');
  await complete.exportComplete({ ...history, file: previous });
  const archive = await sender.archives.import(previous);
  return { ...sender, previous, archiveId: archive.id };
}
const setOptions = (dir, sender, more) => ({
  ...sender, file: path.join(dir, 'transfer.yijian-protection'),
  volumeComponents: 1, limits: { backups: 1 }, ...more,
});
function receiptOf(result) {
  return read(path.join(result.file, 'transfer.json'));
}
function putReceipt(result, receipt) {
  write(path.join(result.file, 'transfer.json'), receipt);
}
function legacyReceipt(result) {
  const { kind, createdAt, parts } = receiptOf(result);
  putReceipt(result, { schema: 1, kind, createdAt, parts: parts.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })) });
}
function rehash(part, file) {
  const bytes = fs.readFileSync(file);
  Object.assign(part, { bytes: bytes.length, sha256: sha(bytes) });
}
async function recoverSet(dir, result, ignoredBackups, ignoredNodes) {
  const dataRoot = path.join(dir, 'recover'), recovery = brokenRecovery(dataRoot);
  const preview = await recovery.preview('volumes', result.file);
  assert.deepEqual(preview.profiles.map((p) => p.name), ['B']);
  assert.equal(preview.ignoredBackups, ignoredBackups);
  assert.equal(preview.ignoredNodes, ignoredNodes);
  const confirmed = await recovery.confirm(preview.token);
  const state = read(path.join(dataRoot, 'journal.json'));
  assert.deepEqual(state.profiles.map((p) => [p.name, p.notes]), [['B', 'B 的笔记']]);
  assert.equal(state.settings.savePath, '');
  assert.equal(fs.readFileSync(path.join(confirmed.retainedDirectory, 'journal.json'), 'utf8'), 'damaged current');
  assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'journal-recovery-work')), []);
}
async function importAndRecover(dir, result, currentBackups) {
  const receiver = machine(dir, 'receiver');
  const options = { archives: receiver.archives, directory: result.file };
  const files = await complete.volumeFiles(options);
  assert.deepEqual(files, result.files);
  const preview = await complete.previewCompleteSet({ ...options, files });
  const imported = await complete.importCompleteSet({ ...options, files, preview });
  const views = await Promise.all(imported.archiveIds.map((id) =>
    migration.readHistory({ directory: receiver.archives.directory(id) })));
  assert.deepEqual(views.map((v) => v.journal.profiles[0].notes),
    [...Array(currentBackups).fill('B 的笔记'), 'A 的笔记']);
  assert.deepEqual(views.flatMap((v) => v.timeline.records.map((n) => n.label)), ['B书签', 'A书签']);
  assert.equal(views.reduce((total, v) => total + v.backups.length, 0), currentBackups + 1);
  assert.deepEqual(read(path.join(receiver.dataRoot, 'journal.json')), receiver.journal);
  await recoverSet(dir, result, currentBackups + 1, 2);
}
for (const currentBackups of [1, 2]) {
  test('production volumes import every archive and recover B across ' + currentBackups + ' current part(s)', async (t) => {
    const dir = fixture(t), sender = await senderWithHistory(dir, { currentBackups });
    const options = setOptions(dir, sender);
    assert.equal((await migration.planProtectionExports(options)).parts.length, currentBackups);
    const result = await complete.exportComplete(options);
    assert.equal(result.volumes, currentBackups + 1);
    const { receipt, files } = await complete.readVolumeSet({ archives: sender.archives, directory: result.file });
    assert.equal(receipt.schema, 2);
    assert.deepEqual(receipt.parts.map((p) => p.roles), [...Array(currentBackups).fill(['current']), ['history']]);
    const first = await codec.scanCollection({ file: files[0] });
    assert.equal(first.schema, 1);
    assert.deepEqual(receipt.current, {
      part: 'part-0001.yijian-protection', componentIndex: 0, componentSha256: first.components[0].sha256,
      journalSha256: migration.portableJournalSha256(sender.journal),
    });
    assert.notEqual(receipt.current.componentSha256, receipt.parts[0].sha256);
    assert.notEqual(receipt.current.journalSha256, sha(fs.readFileSync(path.join(sender.dataRoot, 'journal.json'))));
    await importAndRecover(dir, result, currentBackups);
  });
}
test('portable identity ignores object insertion order and local settings, and includes personal notes', (t) => {
  const dir = fixture(t), sender = machine(dir, 'canonical'), a = sender.journal;
  const entries = [{ id: 'goal1', title: '记录', done: false, detail: '细节' }];
  a.profiles[0].goals = entries;
  a.profiles[0].checks = { first: 'done', second: 'skip' };
  const b = structuredClone(a);
  b.profiles[0].checks = { second: 'skip', first: 'done' };
  b.profiles[0].goals[0] = Object.fromEntries(Object.entries(entries[0]).reverse());
  b.settings.savePath = '';
  b.settings.autoBackup = false;
  assert.equal(migration.portableJournalSha256(a), migration.portableJournalSha256(b));
  b.profiles[0].notes += '改';
  assert.notEqual(migration.portableJournalSha256(a), migration.portableJournalSha256(b));
});
test('schema 1 restores B beside a different history and rejects a tampered later volume', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  legacyReceipt(result);
  await importAndRecover(dir, result, 1);
  const recovery = brokenRecovery(path.join(dir, 'second-recovery'));
  fs.appendFileSync(result.files[1], 'changed history');
  await assert.rejects(recovery.preview('volumes', result.file), /分卷/);
  assert.equal(recovery.pending, null);
});
test('receipt field sets, digest syntax, component limits and ordered volume names are strict', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  const original = receiptOf(result), options = { archives: sender.archives, directory: result.file };
  for (const edit of [
    (r) => { r.unknown = 0; }, (r) => { r.current.unknown = 0; }, (r) => { r.parts[1].unknown = 0; },
    (r) => { delete r.current; }, (r) => { r.current.part = r.parts[1].name; },
    (r) => { r.current.componentIndex = 1; }, (r) => { r.current.journalSha256 = 'bad'; },
    (r) => { r.current.componentSha256 = 'bad'; }, (r) => { r.parts[1].bytes++; },
    (r) => { r.parts[0].name = '../part-0001.yijian-protection'; }, (r) => { r.parts.reverse(); },
    (r) => { r.parts[1].name = r.parts[0].name; }, (r) => { r.parts[1].roles = []; },
    (r) => { r.parts[0].roles = ['history']; }, (r) => { r.parts[1].roles = ['unknown']; },
    (r) => { r.parts[1].roles = Array(codec.MAX_COMPONENTS + 1).fill('history'); },
  ]) {
    const changed = structuredClone(original);
    edit(changed);
    putReceipt(result, changed);
    await assert.rejects(complete.readVolumeSet(options), /分卷/);
  }
  // Total set-component cap must reject during receipt validation before touching any part files.
  const emptyPartsDir = path.join(dir, 'too-many-components');
  fs.mkdirSync(emptyPartsDir);
  write(path.join(emptyPartsDir, 'transfer.json'), {
    ...structuredClone(original),
    parts: Array.from({ length: 10 }, (_, index) => ({
      ...original.parts[0],
      name: 'part-' + String(index + 1).padStart(4, '0') + '.yijian-protection',
      roles: Array(codec.MAX_COMPONENTS).fill('current'),
    })),
  });
  await assert.rejects(
    complete.readVolumeSet({ archives: sender.archives, directory: emptyPartsDir }),
    /内包总数超限/,
  );
  putReceipt(result, original);
  const linked = path.join(dir, 'linked');
  fs.symlinkSync(result.file, linked, junction);
  await assert.rejects(complete.readVolumeSet({ ...options, directory: linked }), /链接/);
  const receiptFile = path.join(result.file, 'transfer.json');
  fs.writeFileSync(receiptFile, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(complete.readVolumeSet(options), /大小/);
  fs.renameSync(receiptFile, path.join(dir, 'oversize.json'));
  fs.symlinkSync(sender.source, receiptFile, junction);
  await assert.rejects(complete.readVolumeSet(options), /链接/);
});
test('current hashes, actual role counts, missing parts and false continuation identities block startup recovery', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir, { currentBackups: 2 });
  const result = await complete.exportComplete(setOptions(dir, sender)), original = receiptOf(result);
  const recovery = brokenRecovery(path.join(dir, 'recover'));
  for (const edit of [
    (r) => { r.current.journalSha256 = '1'.repeat(64); },
    (r) => { r.current.componentSha256 = '2'.repeat(64); },
    (r) => { r.parts[2].roles.push('history'); },
    (r) => { r.parts[2].roles = ['current']; },
  ]) {
    const changed = structuredClone(original);
    edit(changed);
    putReceipt(result, changed);
    await assert.rejects(recovery.preview('volumes', result.file), /手札|角色/);
  }
  // The substituted continuation is a valid package with a matching outer digest, but carries A.
  fs.copyFileSync(result.files[2], result.files[1]);
  rehash(original.parts[1], result.files[1]);
  putReceipt(result, original);
  await assert.rejects(recovery.preview('volumes', result.file), /手札便携摘要/);
  fs.renameSync(result.files[2], path.join(dir, 'missing-history'));
  await assert.rejects(recovery.preview('volumes', result.file), { code: 'ENOENT' });
  assert.equal(recovery.pending, null);
  assert.equal(fs.readFileSync(path.join(recovery.root, 'journal.json'), 'utf8'), 'damaged current');
});
test('a current continuation at inner index one is verified even though its collection-local kind is history', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir, { currentBackups: 2 });
  const result = await complete.exportComplete(setOptions(dir, sender, { volumeComponents: 2 }));
  const receipt = receiptOf(result);
  assert.deepEqual(receipt.parts.map((p) => p.roles), [['current', 'current'], ['history']]);
  const scanned = await codec.scanCollection({ file: result.files[0], extractionDirectory: path.join(dir, 'first') });
  assert.deepEqual(scanned.components.map((c) => c.kind), ['current', 'history']);
  await importAndRecover(dir, result, 2);
  const replacement = path.join(dir, 'wrong-continuation');
  await codec.exportCollection({
    components: [{ file: scanned.components[0].file, kind: 'current' }, { file: sender.previous, kind: 'history' }],
    file: replacement,
  });
  fs.copyFileSync(replacement, result.files[0]);
  rehash(receipt.parts[0], result.files[0]);
  putReceipt(result, receipt);
  const recovery = brokenRecovery(path.join(dir, 'retry'));
  await assert.rejects(recovery.preview('volumes', result.file), /手札便携摘要/);
});
test('a plain inner package can be a schema 2 volume only with one matching role', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  const receipt = receiptOf(result);
  for (const [index, file] of result.files.entries()) {
    const scanned = await codec.scanCollection({ file, extractionDirectory: path.join(dir, 'raw' + index) });
    fs.copyFileSync(scanned.components[0].file, file);
    rehash(receipt.parts[index], file);
  }
  putReceipt(result, receipt);
  await importAndRecover(dir, result, 1);
  receipt.parts[1].roles.push('history');
  putReceipt(result, receipt);
  const recovery = brokenRecovery(path.join(dir, 'wrong-length'));
  await assert.rejects(recovery.preview('volumes', result.file), /角色数量/);
});
test('changes to either the receipt or a later volume after preview block confirmation', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  const recovery = brokenRecovery(path.join(dir, 'recover'));
  const first = await recovery.preview('volumes', result.file);
  const receipt = receiptOf(result);
  receipt.createdAt = '2000-01-01T00:00:00.000Z';
  putReceipt(result, receipt);
  await assert.rejects(recovery.confirm(first.token), /预览后发生变化/);
  const next = await recovery.preview('volumes', result.file);
  fs.appendFileSync(result.files[1], 'changed history');
  await assert.rejects(recovery.confirm(next.token), /分卷/);
  assert.equal(fs.readFileSync(path.join(recovery.root, 'journal.json'), 'utf8'), 'damaged current');
});

test('both receipt versions reject an unreadable second history inner even with valid outer hashes', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender)), receipt = receiptOf(result);
  const valid = fs.readFileSync(sender.previous), broken = Buffer.from(valid);
  broken[broken.length - 1] ^= 1;
  const header = Buffer.from(JSON.stringify({
    schema: 1, kind: 'yijian-protection-collection', createdAt: receipt.createdAt,
    components: [valid, broken].map((b, i) => ({ kind: i ? 'history' : 'current', bytes: b.length, sha256: sha(b) })),
  }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const body = Buffer.concat([codec.MAGIC, length, header, valid, broken]);
  fs.writeFileSync(result.files[1], Buffer.concat([body, Buffer.from(sha(body), 'hex')]));
  rehash(receipt.parts[1], result.files[1]);
  receipt.parts[1].roles = ['history', 'history'];
  putReceipt(result, receipt);
  const recovery = brokenRecovery(path.join(dir, 'recover'));
  for (const schema of [2, 1]) {
    if (schema === 1) legacyReceipt(result);
    assert.equal((await complete.readVolumeSet({ archives: sender.archives, directory: result.file })).receipt.schema, schema);
    await assert.rejects(recovery.preview('volumes', result.file), { code: 'PROTECTION_CHECKSUM_MISMATCH' });
    assert.equal(recovery.pending, null);
    assert.deepEqual(fs.readdirSync(path.join(recovery.root, 'journal-recovery-work')), []);
  }
});
test('an omission confirmation expires when only the active timeline directory name changes', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const damaged = path.join(sender.archives.directory(sender.archiveId), 'payload', 'originals', 'journal.json');
  fs.appendFileSync(damaged, 'damaged history');
  const firstId = crypto.randomUUID(), secondId = crypto.randomUUID();
  const makeMarker = (id) => ({
    schema: 1,
    disableAutoDiscovery: true,
    timelineDirectory: 'game-timeline-recovered-' + id,
    bridgeDirectory: 'game-bridge-recovered-' + id,
    retainedDirectory: 'journal-recovery-' + id,
  });
  write(path.join(sender.dataRoot, MARKER), makeMarker(firstId));
  // Both selected directories have the exact same (empty) timeline contents.
  const options = setOptions(dir, sender, { timelineDirectory: 'game-timeline-recovered-' + firstId });
  let token;
  await assert.rejects(complete.exportComplete(options), (error) => {
    assert.equal(error.code, 'HISTORY_EXPORT_CONFIRMATION_REQUIRED');
    token = error.confirmationToken;
    return true;
  });
  write(path.join(sender.dataRoot, MARKER), makeMarker(secondId));
  await assert.rejects(complete.exportComplete({
    ...options, timelineDirectory: 'game-timeline-recovered-' + secondId,
    confirmationToken: token, excludedArchiveIds: [sender.archiveId],
  }), { code: 'HISTORY_EXPORT_CONFIRMATION_EXPIRED' });
  assert.equal(fs.existsSync(options.file), false);
  assert.equal(fs.existsSync(options.file + '.parts'), false);
});

function crossDevice() {
  throw Object.assign(Error('synthetic cross-device link'), { code: 'EXDEV' });
}
test('a staged component replaced by a different valid package cannot produce a stale global identity', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const options = setOptions(dir, sender), original = codec.exportCollection;
  let replaced = false;
  t.mock.method(codec, 'exportCollection', async (request) => {
    if (!replaced) {
      replaced = true;
      fs.copyFileSync(sender.previous, request.components[0].file);
    }
    return original(request);
  });
  await assert.rejects(complete.exportComplete(options), /内包.*变化/);
  assert.equal(replaced, true);
  assert.equal(fs.existsSync(options.file + '.parts'), false);
  assert.equal(read(path.join(sender.dataRoot, 'journal.json')).profiles[0].name, 'B');
});
test('replacing a finished staged volume cannot redefine its expected on-disk digest', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const options = setOptions(dir, sender), original = codec.exportCollection;
  const previous = fs.readFileSync(sender.previous);
  t.mock.method(codec, 'exportCollection', async (request) => {
    const result = await original(request);
    if (path.basename(request.file) === 'volume-1.yijian-protection')
      fs.copyFileSync(sender.previous, request.file);
    return result;
  });
  await assert.rejects(complete.exportComplete(options), /分卷落盘复验失败/);
  assert.equal(fs.existsSync(path.join(options.file + '.parts', 'transfer.json')), false);
  assert.deepEqual(fs.readFileSync(sender.previous), previous);
});
test('EXDEV streams exclusive chunks, flushes and reads back every part before publishing the receipt', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir, { large: true });
  const attempts = [], events = [], sizes = [];
  const options = setOptions(dir, sender, { linkFile: (source, destination) => {
    attempts.push(destination);
    assert.equal(fs.existsSync(source), true);
    crossDevice();
  } });
  const directory = options.file + '.parts';
  const originalOpen = fsp.open;
  t.mock.method(fsp, 'open', async (file, flags, mode) => {
    const handle = await originalOpen(file, flags, mode);
    if (path.dirname(file) !== directory) return handle;
    const name = path.basename(file);
    const label = name.startsWith('.transfer-') ? 'receipt.tmp' : name;
    if (flags === 'r') events.push('read ' + label);
    else {
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      assert.notEqual(name, 'transfer.json', 'receipt must be staged in a hidden temp file before link');
      events.push('create ' + label);
      if (label !== 'receipt.tmp') {
        const write = handle.write.bind(handle);
        handle.write = async (buffer, offset, size) => {
          sizes.push(size);
          // Short writes also exercise the codec's write-all loop.
          return write(buffer, offset, Math.min(size, 32768));
        };
      }
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); events.push('sync ' + label); };
    }
    return handle;
  });
  const result = await complete.exportComplete(options);
  assert.deepEqual(attempts, result.files);
  assert.equal(Math.max(...sizes), 64 * 1024);
  assert.ok(sizes.filter((size) => size === 64 * 1024).length >= 4);
  const receipt = receiptOf(result);
  const commit = events.indexOf('create receipt.tmp');
  assert.ok(commit > 0);
  for (const part of receipt.parts) {
    const flushed = events.indexOf('sync ' + part.name), verified = events.indexOf('read ' + part.name);
    assert.ok(flushed >= 0 && flushed < verified && verified < commit);
    const bytes = fs.readFileSync(path.join(directory, part.name));
    assert.equal(part.bytes, bytes.length);
    assert.equal(part.sha256, sha(bytes));
  }
  assert.equal(events.at(-1), 'sync receipt.tmp');
  assert.equal(fs.readdirSync(directory).some((entry) => entry.startsWith('.transfer-')), false);
  await importAndRecover(dir, result, 1);
});
for (const failure of ['partial copy', 'disk readback', 'receipt flush']) {
  test('cross-device ' + failure + ' failure preserves sources and cannot publish or overwrite a receipt', async (t) => {
    const dir = fixture(t), sender = await senderWithHistory(dir, { large: true });
    const previous = fs.readFileSync(sender.previous);
    const history = sender.archives.directory(sender.archiveId), originals = tree(history);
    const options = setOptions(dir, sender, { linkFile: crossDevice });
    const directory = options.file + '.parts';
    const originalOpen = fsp.open;
    let injected = false;
    t.mock.method(fsp, 'open', async (file, flags, mode) => {
      const handle = await originalOpen(file, flags, mode);
      if (path.dirname(file) !== directory || flags !== 'wx') return handle;
      if (failure === 'receipt flush' && path.basename(file).startsWith('.transfer-')) {
        handle.sync = async () => { injected = true; throw Error('synthetic receipt flush'); };
      } else if (path.basename(file) === 'part-0002.yijian-protection') {
        if (failure === 'partial copy') {
          const write = handle.write.bind(handle);
          let writes = 0;
          handle.write = (...args) => {
            if (++writes === 2) { injected = true; throw Error('synthetic interrupted copy'); }
            return write(...args);
          };
        } else if (failure === 'disk readback') {
          const close = handle.close.bind(handle);
          handle.close = async () => {
            await close();
            injected = true;
            fs.appendFileSync(file, 'synthetic damaged destination');
          };
        }
      }
      return handle;
    });
    await assert.rejects(complete.exportComplete(options), /分卷发布未完成/);
    assert.equal(injected, true);
    assert.equal(fs.existsSync(path.join(directory, 'transfer.json')), false);
    const partial = tree(directory);
    assert.ok(partial['part-0001.yijian-protection'].length > 64 * 1024);
    await assert.rejects(complete.exportComplete(options), { code: 'PROTECTION_EXPORT_TARGET_EXISTS', file: directory });
    assert.deepEqual(tree(directory), partial);
    assert.deepEqual(tree(history), originals);
    assert.deepEqual(fs.readFileSync(sender.previous), previous);
    assert.deepEqual(fs.readdirSync(sender.archives.root('protection-transfer')), []);
  });
}
test('volume publication rejects a redirected parent and a replacement directory during copy fallback', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const foreign = path.join(dir, 'elsewhere'), linked = path.join(dir, 'parent-link');
  fs.mkdirSync(foreign);
  fs.symlinkSync(foreign, linked, junction);
  await assert.rejects(complete.exportComplete(setOptions(dir, sender, { file: path.join(linked, 'blocked') })), /链接/);
  assert.deepEqual(fs.readdirSync(foreign), []);
  const file = path.join(dir, 'swap'), directory = file + '.parts';
  await assert.rejects(complete.exportComplete(setOptions(dir, sender, { file, linkFile() {
    fs.renameSync(directory, path.join(dir, 'owned'));
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'original'), 'unrelated');
    crossDevice();
  } })), /分卷目录已被替换/);
  assert.deepEqual(tree(directory), { original: Buffer.from('unrelated') });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'owned')), []);
});

test('H1: replacing a second staged current part or staged history archive before deduplication fails closed', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir, { currentBackups: 2 });
  const options = setOptions(dir, sender);
  const originalFileDigest = codec.fileDigest;
  let swapped = false;
  t.mock.method(codec, 'fileDigest', async (file, opts) => {
    if (!swapped && path.basename(file) === 'current-1.yijian-protection') {
      swapped = true;
      fs.copyFileSync(path.join(path.dirname(file), 'current.yijian-protection'), file);
    }
    return originalFileDigest(file, opts);
  });
  await assert.rejects(complete.exportComplete(options), /当前内包在准备期间发生变化/);
  assert.equal(swapped, true);
  assert.equal(fs.existsSync(options.file + '.parts'), false);
  // Replacing staged history-0 with current.yijian-protection immediately after archives.export must also fail closed.
  t.mock.restoreAll();
  const options2 = setOptions(dir, sender, { file: path.join(dir, 'history-swap.yijian-protection') });
  let swappedHistory = false;
  t.mock.method(codec, 'fileDigest', async (file, opts) => {
    if (!swappedHistory && path.basename(file) === 'history-0.yijian-protection') {
      swappedHistory = true;
      fs.copyFileSync(path.join(path.dirname(file), 'current.yijian-protection'), file);
    }
    return originalFileDigest(file, opts);
  });
  await assert.rejects(complete.exportComplete(options2), /历史临时副本发生变化/);
  assert.equal(swappedHistory, true);
  assert.equal(fs.existsSync(options2.file + '.parts'), false);
  // Single-collection export return value must report outer collection fileBytes/fileSha256, not inner current package.
  t.mock.restoreAll();
  const singleFile = path.join(dir, 'single-collection.yijian-protection');
  const single = await complete.exportComplete({ ...sender, file: singleFile });
  const outer = fs.readFileSync(singleFile);
  assert.equal(single.file, singleFile);
  assert.equal(single.fileBytes, outer.length);
  assert.equal(single.fileSha256, sha(outer));
});

test('H2: single-file recovery on a history volume enforces full set validation and rejects missing receipts', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  // Selecting part-0002 (pure history A) through single-file protection mode must validate the whole set and restore B.
  // On Windows, uppercase variant path must still match by file identity (dev, ino).
  const recovery = brokenRecovery(path.join(dir, 'recover-single-part'));
  const part2Input =
    process.platform === 'win32'
      ? path.join(path.dirname(result.files[1]), path.basename(result.files[1]).toUpperCase())
      : result.files[1];
  const preview = await recovery.preview('protection', part2Input);
  assert.deepEqual(preview.profiles.map((p) => p.name), ['B']);
  assert.equal(preview.kind, '完整分卷保护包');
  await recovery.confirm(preview.token);
  assert.deepEqual(
    read(path.join(dir, 'recover-single-part', 'journal.json')).profiles.map((p) => [p.name, p.notes]),
    [['B', 'B 的笔记']],
  );
  // Missing part-0001 must refuse single-file selection of part-0002.
  const missingFirst = path.join(dir, 'missing-first');
  fs.mkdirSync(missingFirst);
  fs.copyFileSync(result.files[1], path.join(missingFirst, 'part-0002.yijian-protection'));
  fs.copyFileSync(path.join(result.file, 'transfer.json'), path.join(missingFirst, 'transfer.json'));
  const recoveryMissing = brokenRecovery(path.join(dir, 'recover-missing-first'));
  await assert.rejects(
    recoveryMissing.preview('protection', path.join(missingFirst, 'part-0002.yijian-protection')),
    { code: 'ENOENT' },
  );
  // Missing transfer.json must refuse standalone recovery of part-0002.
  fs.unlinkSync(path.join(missingFirst, 'transfer.json'));
  await assert.rejects(
    recoveryMissing.preview('protection', path.join(missingFirst, 'part-0002.yijian-protection')),
    /缺少分卷清单/,
  );
});

test('H3: modifying part-0001 while part-0002 is read back blocks receipt commit', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir, { large: true });
  const options = setOptions(dir, sender, { linkFile: crossDevice });
  const directory = options.file + '.parts';
  const originalFileDigest = codec.fileDigest;
  let mutated = false;
  t.mock.method(codec, 'fileDigest', async (file, opts) => {
    const result = await originalFileDigest(file, opts);
    if (!mutated && path.dirname(file) === directory && path.basename(file) === 'part-0002.yijian-protection') {
      mutated = true;
      fs.appendFileSync(path.join(directory, 'part-0001.yijian-protection'), 'post-verify-tamper');
    }
    return result;
  });
  await assert.rejects(complete.exportComplete(options), /分卷在发布复验后发生变化/);
  assert.equal(mutated, true);
  assert.equal(fs.existsSync(path.join(directory, 'transfer.json')), false);
});

test('M1: single-collection export rejects SaveGames and junctions pointing to SaveGames even without savePath', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const unconfigured = {
    ...sender,
    archives: new ProtectionArchives(sender.dataRoot, () => ''),
  };
  const saveGames = path.join(dir, 'SaveGames');
  fs.mkdirSync(saveGames);
  await assert.rejects(
    complete.exportComplete({ ...unconfigured, file: path.join(saveGames, 'single.yijian-protection') }),
    /SaveGames/,
  );
  assert.deepEqual(fs.readdirSync(saveGames), []);
  const linked = path.join(dir, 'alias-dir');
  fs.symlinkSync(saveGames, linked, junction);
  await assert.rejects(
    complete.exportComplete({ ...unconfigured, file: path.join(linked, 'single.yijian-protection') }),
    /链接|SaveGames/,
  );
  assert.deepEqual(fs.readdirSync(saveGames), []);
});

test('M2: directory import enforces volume receipt binding across preview and import', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  const receiver = machine(dir, 'receiver-m2');
  const set = await complete.readVolumeSet({ archives: receiver.archives, directory: result.file });
  // Swapping part-0002 to another valid package after readVolumeSet must be caught by previewCompleteSet.
  const backupPart2 = fs.readFileSync(set.files[1]);
  fs.copyFileSync(set.files[0], set.files[1]);
  await assert.rejects(
    complete.previewCompleteSet({ archives: receiver.archives, ...set }),
    { code: 'PROTECTION_CHECKSUM_MISMATCH' },
  );
  // Restoring part-0002 allows preview; mutating transfer.json before import must fail closed.
  fs.writeFileSync(set.files[1], backupPart2);
  const preview = await complete.previewCompleteSet({ archives: receiver.archives, ...set });
  const r = receiptOf(result);
  r.createdAt = '2001-01-01T00:00:00.000Z';
  putReceipt(result, r);
  await assert.rejects(
    complete.importCompleteSet({ archives: receiver.archives, files: set.files, preview }),
    /分卷清单/,
  );
  assert.equal(receiver.archives.list().length, 0);
});

test('M3: canonical comparison accepts reordered checks and cross-catalog link detachment', async (t) => {
  const Module = require('node:module');
  const dir = fixture(t), sender = await senderWithHistory(dir, { currentBackups: 2 });
  const [firstId, secondId] = catalog.entries.slice(0, 2).map((e) => e.id);
  const journal = read(path.join(sender.dataRoot, 'journal.json'));
  const now = journal.updatedAt;
  journal.profiles[0].checks = { [firstId]: 'done', [secondId]: 'skip' };
  journal.profiles[0].journalEntries = [
    {
      id: 'entry-m3',
      kind: 'manual',
      title: '跨目录版本关联',
      body: '记录正文',
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
      tags: [],
      links: [{ type: 'guide', id: firstId, label: '旧攻略条目' }],
    },
  ];
  write(path.join(sender.dataRoot, 'journal.json'), journal);
  // Load migration.cjs with a reduced catalog missing firstId so receiver marks the link detached.
  const migrationFile = path.resolve(__dirname, '../src/core/migration.cjs');
  const mod = new Module(migrationFile, module);
  mod.filename = migrationFile;
  mod.paths = Module._nodeModulePaths(path.dirname(migrationFile));
  const realRequire = mod.require.bind(mod);
  mod.require = (id) =>
    id === '../data/catalog.cjs'
      ? { ...catalog, entries: catalog.entries.filter((e) => e.id !== firstId) }
      : realRequire(id);
  mod._compile(fs.readFileSync(migrationFile, 'utf8'), migrationFile);
  assert.equal(migration.portableJournalSha256(journal), mod.exports.portableJournalSha256(journal));
  // Reordered checks in a second valid current continuation must pass StartupRecovery.
  const reordered = structuredClone(journal);
  reordered.profiles[0].checks = { [secondId]: 'skip', [firstId]: 'done' };
  assert.equal(migration.portableJournalSha256(journal), migration.portableJournalSha256(reordered));
  const altMachine = machine(dir, 'reordered-sender');
  write(path.join(altMachine.dataRoot, 'journal.json'), reordered);
  const altPkg = path.join(dir, 'reordered.yijian-protection');
  await migration.exportProtection({ ...altMachine, file: altPkg });
  const exported = await complete.exportComplete(setOptions(dir, sender));
  const receipt = receiptOf(exported);
  const altBundle = path.join(dir, 'alt-part2.yijian-protection');
  await codec.exportCollection({ components: [{ file: altPkg, kind: 'current' }], file: altBundle });
  fs.copyFileSync(altBundle, exported.files[1]);
  rehash(receipt.parts[1], exported.files[1]);
  putReceipt(exported, receipt);
  const recovery = brokenRecovery(path.join(dir, 'recover-reordered'));
  const preview = await recovery.preview('volumes', exported.file);
  assert.equal(preview.profiles[0].name, 'B');
});

test('M4: dual isolation markers preserve originals, roll back second-write failure, and recover after cold split', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'dual-marker');
  const firstMarker = await isolate(sender);
  const primary = path.join(sender.dataRoot, MARKER);
  const dotted = path.join(sender.dataRoot, '.startup-recovery-isolation.json');
  fs.renameSync(primary, dotted);
  const originalDottedBytes = fs.readFileSync(dotted);
  // Break journal again while only dotted marker exists, then fail the 2nd marker write.
  const { atomicWrite } = require('../src/core/store.cjs');
  const recovery = brokenRecovery(sender.dataRoot);
  const input = path.join(dir, 'recover-in.json');
  write(input, sender.journal);
  let failedOnce = false;
  recovery.write = (file, value, preserve) => {
    if (!failedOnce && path.basename(file) === '.startup-recovery-isolation.json') {
      failedOnce = true;
      throw Object.assign(Error('synthetic second marker ENOSPC'), { code: 'ENOSPC' });
    }
    atomicWrite(file, value, preserve);
  };
  const preview = await recovery.preview('json', input);
  await assert.rejects(recovery.confirm(preview.token), /synthetic second marker ENOSPC/);
  assert.equal(failedOnce, true);
  // Primary marker must be rolled back so isolation() still reads firstMarker cleanly without conflict.
  assert.equal(fs.existsSync(primary), false);
  assert.deepEqual(fs.readFileSync(dotted), originalDottedBytes);
  assert.deepEqual(isolation(sender.dataRoot), firstMarker);
  // When BOTH primary and dotted markers already exist, a 2nd-write failure restores exact prior primary bytes.
  fs.writeFileSync(primary, originalDottedBytes);
  const recoveryBoth = brokenRecovery(sender.dataRoot);
  let failedBoth = false;
  recoveryBoth.write = (file, value, preserve) => {
    if (!failedBoth && path.basename(file) === '.startup-recovery-isolation.json') {
      failedBoth = true;
      throw Object.assign(Error('synthetic second marker ENOSPC both'), { code: 'ENOSPC' });
    }
    atomicWrite(file, value, preserve);
  };
  const previewBoth = await recoveryBoth.preview('json', input);
  await assert.rejects(recoveryBoth.confirm(previewBoth.token), /synthetic second marker ENOSPC both/);
  assert.equal(failedBoth, true);
  assert.deepEqual(fs.readFileSync(primary), originalDottedBytes);
  assert.deepEqual(fs.readFileSync(dotted), originalDottedBytes);
  assert.deepEqual(isolation(sender.dataRoot), firstMarker);
  // If another process modifies the primary marker before the 2nd write fails, rollback must not clobber that update.
  const externalId = crypto.randomUUID();
  const externalPrimary = JSON.stringify({
    schema: 1,
    disableAutoDiscovery: true,
    timelineDirectory: 'game-timeline-recovered-' + externalId,
    bridgeDirectory: 'game-bridge-recovered-' + externalId,
    retainedDirectory: 'journal-recovery-' + externalId,
  });
  const recoveryRace = brokenRecovery(sender.dataRoot);
  recoveryRace.write = (file, value, preserve) => {
    if (path.basename(file) === '.startup-recovery-isolation.json') {
      fs.writeFileSync(primary, externalPrimary);
      throw Object.assign(Error('synthetic second marker race'), { code: 'ENOSPC' });
    }
    atomicWrite(file, value, preserve);
  };
  const previewRace = await recoveryRace.preview('json', input);
  await assert.rejects(recoveryRace.confirm(previewRace.token), /synthetic second marker race/);
  assert.equal(fs.readFileSync(primary, 'utf8'), externalPrimary);
  // Simulate a hard power cut that left primary at a new generation and dotted at firstMarker.
  const splitId = crypto.randomUUID();
  write(primary, {
    schema: 1,
    disableAutoDiscovery: true,
    timelineDirectory: 'game-timeline-recovered-' + splitId,
    bridgeDirectory: 'game-bridge-recovered-' + splitId,
    retainedDirectory: 'journal-recovery-' + splitId,
  });
  assert.throws(() => isolation(sender.dataRoot), /隔离记录不一致/);
  // Cold-start retry preserves both split marker files in retainedDirectory and converges both to one generation.
  const cold = new StartupRecovery(sender.dataRoot, catalog);
  const retryPreview = await cold.preview('json', input);
  const confirmed = await cold.confirm(retryPreview.token);
  const converged = isolation(sender.dataRoot);
  assert.equal(read(primary).timelineDirectory, converged.timelineDirectory);
  assert.equal(read(dotted).timelineDirectory, converged.timelineDirectory);
  assert.deepEqual(fs.readFileSync(path.join(confirmed.retainedDirectory, '.startup-recovery-isolation.json')), originalDottedBytes);
  assert.ok(fs.existsSync(path.join(confirmed.retainedDirectory, MARKER)));
  assert.deepEqual(read(path.join(confirmed.retainedDirectory, 'receipt.json')).targetMarker, converged);
});

test('M6: backup-only export with includeTimeline false succeeds despite corrupt isolation marker and linked timeline', async (t) => {
  const dir = fixture(t), sender = machine(dir, 'backup-only');
  fs.writeFileSync(path.join(sender.source, '1.sav'), syntheticSave({ full: true, seconds: 50 }));
  const saves = new Saves(path.join(sender.dataRoot, 'save-backups'));
  const backup = saves.capture(sender.source, '健康备份');
  fs.writeFileSync(path.join(sender.dataRoot, MARKER), '{corrupt isolation json');
  fs.symlinkSync(sender.source, path.join(sender.dataRoot, 'game-timeline'), junction);
  const output = path.join(dir, 'selected-backups.yijian-protection');
  const result = await migration.exportProtection({
    dataRoot: sender.dataRoot,
    file: output,
    backupIds: [backup.id],
    includeTimeline: false,
  });
  assert.equal(result.backups.length, 1);
  assert.equal(result.nodes, 0);
});

test('M7: receipt flush failure preserves primary error even if cleanup unlink fails, and EEXIST preserves foreign receipt', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const options = setOptions(dir, sender, { linkFile: crossDevice });
  const directory = options.file + '.parts';
  const originalOpen = fsp.open;
  const originalUnlink = fsp.unlink;
  t.mock.method(fsp, 'open', async (file, flags, mode) => {
    const handle = await originalOpen(file, flags, mode);
    if (path.dirname(file) === directory && flags === 'wx' && path.basename(file).startsWith('.transfer-')) {
      handle.sync = async () => { throw Error('primary-receipt-sync-error'); };
    }
    return handle;
  });
  t.mock.method(fsp, 'unlink', async (file) => {
    if (path.dirname(file) === directory && path.basename(file).startsWith('.transfer-'))
      throw Error('secondary-cleanup-error');
    return originalUnlink(file);
  });
  await assert.rejects(complete.exportComplete(options), /primary-receipt-sync-error/);
  assert.equal(fs.existsSync(path.join(directory, 'transfer.json')), false);
  // Pre-existing transfer.json created concurrently before commit must never be overwritten (EEXIST).
  t.mock.restoreAll();
  const options2 = setOptions(dir, sender, {
    file: path.join(dir, 'receipt-eexist.yijian-protection'),
    linkFile: crossDevice,
  });
  const directory2 = options2.file + '.parts';
  const foreignReceipt = path.join(directory2, 'transfer.json');
  const originalLink = fsp.link;
  t.mock.method(fsp, 'link', async (src, dst) => {
    if (dst === foreignReceipt && !fs.existsSync(foreignReceipt))
      fs.writeFileSync(foreignReceipt, 'foreign-receipt-bytes');
    return originalLink(src, dst);
  });
  await assert.rejects(complete.exportComplete(options2), /分卷发布未完成/);
  assert.equal(fs.readFileSync(foreignReceipt, 'utf8'), 'foreign-receipt-bytes');
  assert.equal(fs.readdirSync(directory2).some((name) => name.startsWith('.transfer-')), false);
  // copyExclusive must preserve its primary write error even if handle.close() also throws.
  t.mock.restoreAll();
  const srcFile = path.join(dir, 'copy-src.bin');
  const dstFile = path.join(dir, 'copy-dst.bin');
  const payload = Buffer.alloc(64 * 1024 + 17, 0x42);
  fs.writeFileSync(srcFile, payload);
  t.mock.method(fsp, 'open', async (file, flags, mode) => {
    const handle = await originalOpen(file, flags, mode);
    if (file === dstFile && flags === 'wx') {
      const realClose = handle.close.bind(handle);
      handle.write = async () => { throw Error('primary-copy-write-error'); };
      handle.close = async () => { await realClose(); throw Error('secondary-copy-close-error'); };
    }
    return handle;
  });
  await assert.rejects(
    codec.copyExclusive(srcFile, dstFile, { bytes: payload.length, sha256: sha(payload) }),
    (error) => {
      assert.match(error.message, /primary-copy-write-error/);
      assert.match(error.cleanupDiagnostic || '', /secondary-copy-close-error/);
      return true;
    },
  );
});

test('M8: startup recovery releases per-volume staging immediately and enforces component caps for schema 1', async (t) => {
  const dir = fixture(t), sender = await senderWithHistory(dir);
  const result = await complete.exportComplete(setOptions(dir, sender));
  legacyReceipt(result);
  const recovery = brokenRecovery(path.join(dir, 'recover-bounded'));
  const originalScan = codec.scanCollection;
  let maxActivePartDirs = 0;
  t.mock.method(codec, 'scanCollection', async (request) => {
    if (request.extractionDirectory) {
      const verifyDir = path.dirname(path.dirname(request.extractionDirectory));
      const active = fs.readdirSync(verifyDir).filter((name) => name.startsWith('part-')).length;
      maxActivePartDirs = Math.max(maxActivePartDirs, active);
    }
    return originalScan(request);
  });
  await recovery.preview('volumes', result.file);
  assert.equal(maxActivePartDirs, 1);
  // Verify cumulative MAX_SET_COMPONENTS is enforced even on schema 1 (which carries no roles array).
  t.mock.restoreAll();
  t.mock.method(codec, 'scanCollection', async (request) => {
    const scanned = await originalScan(request);
    return {
      ...scanned,
      components: Array.from({ length: 5001 }, () => scanned.components[0]),
    };
  });
  await assert.rejects(recovery.preview('volumes', result.file), /分卷内包总数超限/);
});
