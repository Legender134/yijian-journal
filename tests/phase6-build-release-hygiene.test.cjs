'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { execFileSync, spawnSync } = require('node:child_process');
const { reduceTable } = require('../scripts/reduce-large-table.cjs');
const { generatedAt, writeFileAtomic } = require('../scripts/lib/build-output.cjs');
const {
  TOP_LEVEL_PACKAGE_ENTRIES,
  EXPECTED_PACKAGE_JSON_KEYS,
  ROOT_COPIED_DOCS,
  isAllowedPackagePath,
  ignorePackagePath,
  collectExpectedSourceFiles,
} = require('../scripts/lib/release-manifest.cjs');
const { audit, auditPackageFiles, collectDistributionFiles } = require('../scripts/release-audit.cjs');
const { createReleaseZip, finishReleaseZip } = require('../scripts/release-zip.cjs');
const { verifyReleaseZip, assertFreshRegression, publishRelease } = require('../scripts/publish-update.cjs');
const { createIpcGuard, htmlPath } = require('../src/main/ipc-guard.cjs');
const repo = path.resolve(__dirname, '..');
const metadata = require('../package.json');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yijian-phase6-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the streaming reducer replaces only a complete table and discards partial output on failure', async (t) => {
  const root = fixture(t);
  const source = path.join(root, 'Items.json');
  const target = path.join(root, 'Items-simple.json');
  const previous = Buffer.from('previous complete table');
  const row = { Name: '1', Value: [{ Name: 'Name', Value: '逸剑' }] };
  const input = JSON.stringify({ Exports: [{ Table: { Data: [row, row] } }] });
  fs.writeFileSync(target, previous);
  fs.writeFileSync(source, input);
  const rename = fs.renameSync;
  const publish = t.mock.method(fs, 'renameSync', (temporary, destination) => {
    assert.equal(destination, target);
    assert.equal(path.dirname(temporary), root);
    assert.match(path.basename(temporary), /^Items-simple\.json\.tmp-\d+-[\da-f-]{36}$/);
    assert.deepEqual(fs.readFileSync(target), previous);
    assert.equal(
      fs.readFileSync(temporary, 'utf8'),
      '[{"id":"1","Name":"逸剑"},\n{"id":"1","Name":"逸剑"}]\n',
    );
    rename(temporary, target);
  });
  assert.equal(await reduceTable('Items', root), 2);
  assert.equal(publish.mock.callCount(), 1);
  const complete = fs.readFileSync(target);
  fs.writeFileSync(source, input.slice(0, input.lastIndexOf(']}}]')));
  await assert.rejects(reduceTable('Items', root), /Truncated table/);
  fs.writeFileSync(source, input);
  t.mock.method(fs, 'fsyncSync', () => {
    throw Error('synthetic disk failure');
  });
  await assert.rejects(reduceTable('Items', root), /synthetic disk failure/);
  assert.equal(publish.mock.callCount(), 1);
  assert.deepEqual(fs.readFileSync(target), complete);
  assert.deepEqual(fs.readdirSync(root).sort(), ['Items-simple.json', 'Items.json']);
});

test('index timestamps prefer the ISO flag, support epoch zero and reject invalid build timestamps', () => {
  assert.equal(
    generatedAt(['--generated-at', '2025-06-03T08:00:00+08:00'], { SOURCE_DATE_EPOCH: 'bad' }),
    '2025-06-03T00:00:00.000Z',
  );
  assert.equal(generatedAt([], { SOURCE_DATE_EPOCH: '0' }), '1970-01-01T00:00:00.000Z');
  assert.match(generatedAt([], {}), /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
  for (const value of ['', '1.2', '1e3', '99999999999999999999'])
    assert.throws(() => generatedAt([], { SOURCE_DATE_EPOCH: value }), /SOURCE_DATE_EPOCH/);
  assert.throws(() => generatedAt(['--generated-at', 'yesterday'], {}), /--generated-at/);
  for (const date of ['2025-02-29', '2025-04-31', '2024-02-30T23:00:00-08:00', '1900-02-29',
    '2025-13-01', '2025-00-01', '2025-01-00'])
    assert.throws(() => generatedAt(['--generated-at', date], {}), /--generated-at/, date);
  for (const date of ['2024-02-29', '2000-02-29', '0000-02-29'])
    assert.equal(generatedAt(['--generated-at', date], {}), date + 'T00:00:00.000Z');
});

test('streamed rows require JSON separators and object members across input chunks', async (t) => {
  const root = fixture(t);
  const source = path.join(root, 'Items.json');
  const target = path.join(root, 'Items-simple.json');
  const write = (body) => fs.writeFileSync(source, '{"Table":{"Data":[' + body + '}}');
  const row = '{"Name":"first","Value":[]}';
  const gap = ' '.repeat(130000) + '\r\n\t';
  write(']');
  assert.equal(await reduceTable('Items', root), 0);
  write(row + gap + ',' + gap + row + ']');
  assert.equal(await reduceTable('Items', root), 2);
  const previous = fs.readFileSync(target);
  for (const [body, message] of [
    [row + gap + row + ']', /comma/], [row + ',]', /object/],
    ['null]', /object/], [row + gap + ',null]', /object/], ['7]', /object/], ['"x"]', /object/],
    [row + '\u00a0]', /comma/], [',' + row + ']', /object/],
  ]) {
    write(body);
    await assert.rejects(reduceTable('Items', root), message);
    assert.deepEqual(fs.readFileSync(target), previous);
    assert.deepEqual(fs.readdirSync(root).sort(), ['Items-simple.json', 'Items.json']);
  }
  fs.writeFileSync(source, '{"Table":{"Data":[' + row + ',');
  await assert.rejects(reduceTable('Items', root), /Truncated/);
  assert.deepEqual(fs.readFileSync(target), previous);
});

test('a failed atomic index or checksum rename preserves the previous bytes and cleans up', (t) => {
  const root = fixture(t);
  const target = path.join(root, 'output');
  writeFileAtomic(target, 'original');
  t.mock.method(fs, 'renameSync', (temporary, destination) => {
    assert.equal(path.dirname(temporary), root);
    assert.equal(destination, target);
    assert.equal(fs.readFileSync(temporary, 'utf8'), 'next');
    throw Error('synthetic rename failure');
  });
  assert.throws(() => writeFileAtomic(target, 'next'), /synthetic rename failure/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(root), ['output']);
});

test('the game index CLI produces identical bytes from epoch seconds and an equivalent explicit timestamp', (t) => {
  const root = fixture(t);
  for (const dir of ['scripts/lib', 'src/data', '.downloads/game-json'])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ['scripts/build-game-index.cjs', 'scripts/lib/build-output.cjs'])
    fs.copyFileSync(path.join(repo, file), path.join(root, file));
  for (const table of [
    'Maps',
    'NPCs',
    'Quests',
    'Items',
    'Aggregation',
    'Skills',
    'Fusions',
    'Alchemy',
    'Cooking',
  ]) {
    const rows = table === 'Maps' ? [{ MapName: 'test-map', ViewName: '合成地点' }] : [];
    fs.writeFileSync(path.join(root, '.downloads/game-json', table + '-simple.json'), JSON.stringify(rows));
  }
  const builder = path.join(root, 'scripts/build-game-index.cjs');
  const output = path.join(root, 'src/data/game-index.json');
  const run = (args, epoch) =>
    execFileSync(process.execPath, [builder, ...args], {
      cwd: root,
      env: { ...process.env, SOURCE_DATE_EPOCH: epoch },
      stdio: 'pipe',
    });
  run([], '1');
  const bytes = fs.readFileSync(output);
  assert.equal(JSON.parse(bytes).generatedAt, '1970-01-01T00:00:01.000Z');
  run(['--generated-at', '1970-01-01T08:00:01+08:00'], '2');
  assert.deepEqual(fs.readFileSync(output), bytes);
  assert.throws(() => run([], 'invalid'));
  assert.deepEqual(fs.readFileSync(output), bytes);
});

test('quest hints accept explicit JSONL paths and the research directory and preserve old output on errors', (t) => {
  const root = fixture(t);
  const script = path.join(repo, 'scripts/build-quest-map-hints.py');
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  delete env.YIJIAN_QUEST_HINTS_RESEARCH_DIR;
  const run = (args, extraEnv) =>
    spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', script, ...args], {
      cwd: root,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
      windowsHide: true,
    });
  const output = path.join(root, 'hints.json');
  const source = path.join(root, 'map-quest-original-nodes-20261107-local', 'original-groups.jsonl');
  const rows = path.join(root, 'quest-structured-index-20261107-independent', 'quest-rows.jsonl');
  const candidates = path.join(root, 'quest-map-streaming-candidates-20261107-local.jsonl');
  for (const file of [source, rows, candidates]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  const missing = run(['--output', output]);
  assert.ifError(missing.error);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /usage:[\s\S]*--source[\s\S]*--rows/);
  const direct = run(['--source', source, '--rows', rows, '--output', output]);
  assert.equal(direct.status, 0, direct.stderr);
  const bytes = fs.readFileSync(output);
  assert.deepEqual(JSON.parse(bytes), {
    schema: 1,
    build: require('../src/data/world-index.json').build,
    events: [],
    streamingParentCandidates: [],
  });
  const byDir = run(['--output', output], { YIJIAN_QUEST_HINTS_RESEARCH_DIR: root });
  assert.equal(byDir.status, 0, byDir.stderr);
  assert.deepEqual(fs.readFileSync(output), bytes);
  fs.writeFileSync(candidates, 'invalid jsonl\n');
  assert.notEqual(run(['--research-dir', root, '--output', output]).status, 0);
  assert.deepEqual(fs.readFileSync(output), bytes);
  assert.ok(!fs.readdirSync(root).some((file) => file.startsWith('hints.json.tmp-')));
});

test('quest builder refuses every input as output, including path and hard-link aliases', (t) => {
  const root = fixture(t);
  const script = path.join(root, 'scripts/build-quest-map-hints.py');
  const world = path.join(root, 'src/data/world-index.json');
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(path.join(repo, 'scripts/build-quest-map-hints.py'), script);
  fs.mkdirSync(path.dirname(world), { recursive: true });
  const inputs = [path.join(root, 'source'), path.join(root, 'rows'), path.join(root, 'candidates'), world];
  // Invalid content makes an accidental read before the alias check observable.
  for (const file of inputs) fs.writeFileSync(file, 'original ' + path.basename(file));
  const alias = path.join(root, 'hard-link');
  fs.linkSync(inputs[2], alias);
  for (const [i, output] of [...inputs, alias].entries()) {
    const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
      ['-B', script, '--source', inputs[0], '--rows', inputs[1], '--candidates', inputs[2], '--output',
        i === 0 ? 'scripts/../source' : output], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--output overlaps/);
    for (const file of inputs) assert.equal(fs.readFileSync(file, 'utf8'), 'original ' + path.basename(file));
  }
});

test('the release manifest collects every ordinary source file and exactly the public root files', (t) => {
  assert.deepEqual(ROOT_COPIED_DOCS, ['使用说明.txt', 'LICENSE', 'THIRD_PARTY_NOTICES.md']);
  assert.deepEqual(TOP_LEVEL_PACKAGE_ENTRIES, ['src', 'README.md', 'package.json', ...ROOT_COPIED_DOCS]);
  for (const file of [...TOP_LEVEL_PACKAGE_ENTRIES, 'src/main.cjs', 'src/renderer/styles/views.css'])
    assert.ok(isAllowedPackagePath(file), file);
  for (const file of [
    '.test-data/notes',
    'src-other',
    'scripts/run.cjs',
    'src/../private',
    'src/./child',
    'src//child',
    'src\\..\\outside',
    '/src/main.cjs',
    'src/file:stream',
    'README.md/child',
  ])
    assert.equal(isAllowedPackagePath(file), false, file);

  const root = fixture(t);
  const nested = 'src/renderer/styles/test.css';
  fs.mkdirSync(path.join(root, path.dirname(nested)), { recursive: true });
  const expected = [...TOP_LEVEL_PACKAGE_ENTRIES.filter((file) => file !== 'src'), nested];
  for (const file of expected) fs.writeFileSync(path.join(root, file), file);
  fs.writeFileSync(path.join(root, 'private.log'), 'local only');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(metadata));
  const privateFiles = ['src/.env', 'src/data/.env.local', 'src/data/test.sav', 'src/data/old.SAV',
    'src/data/work.tmp', 'src/data/game-index.json.tmp-123', 'src/.env.private/key.txt'];
  const junkFiles = ['src/renderer/Thumbs.db', 'src/Desktop.ini', 'src/desktop.ini', 'src/data/.DS_Store',
    'src/renderer/._icon', 'src/renderer/__MACOSX/icon', 'src/data/backup~'];
  for (const file of [...privateFiles, ...junkFiles]) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), 'private fixture');
    assert.equal(ignorePackagePath('/' + file), true, file);
  }
  for (const file of ['', '/src', ...expected.map((name) => '/' + name)])
    assert.equal(ignorePackagePath(file), false, file);
  assert.deepEqual(collectExpectedSourceFiles(root), new Set(expected));
  const packed = Object.fromEntries(EXPECTED_PACKAGE_JSON_KEYS.map((key) => [key, metadata[key]]));
  let members = ['src', ...expected];
  const asar = {
    listPackage: () => members.map((name) => '/' + name),
    statFile: (_archive, member) => (member === 'src' ? { files: {} } : { size: 1 }),
    extractFile: (_archive, member) =>
      member === 'package.json'
        ? Buffer.from(JSON.stringify(packed))
        : fs.readFileSync(path.join(root, member)),
  };
  const audit = () => auditPackageFiles(asar, 'synthetic', root);
  assert.deepEqual(new Set(Object.keys(audit())), new Set(expected));
  for (const file of [...privateFiles, ...junkFiles]) {
    members = [...expected, file];
    assert.throws(audit, (error) => error.message === 'Unexpected packaged file: ' + file, file);
  }
  for (const omitted of expected) {
    members = expected.filter((file) => file !== omitted);
    assert.throws(audit, (e) => e.message.includes('omitted') && e.message.includes(omitted));
  }
  members = [...expected, 'src/foreign'];
  assert.throws(audit, /Unexpected packaged file: src\/foreign/);
  const outside = path.join(root, 'private');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'src/link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => collectExpectedSourceFiles(root), /symlink/);
});

test('ZIP creation refuses existing or nested targets and never publishes a partial archive', (t) => {
  const root = fixture(t);
  const folder = path.join(root, 'package');
  const zip = path.join(root, 'release.zip');
  fs.mkdirSync(folder);
  fs.writeFileSync(zip, 'existing');
  assert.throws(() => createReleaseZip({ folder, zip }), /already exists/);
  assert.equal(fs.readFileSync(zip, 'utf8'), 'existing');
  fs.unlinkSync(zip);
  assert.throws(() => createReleaseZip({ folder, zip: path.join(folder, 'nested.zip') }), /outside/);
  assert.throws(
    () => createReleaseZip({ folder, zip: path.join(folder, 'missing', 'nested.zip') }),
    /outside/,
  );
  assert.deepEqual(fs.readdirSync(folder), []);
  const create = (write) => createReleaseZip({ folder, zip }, write);
  assert.throws(
    () =>
      create((source, temporary) => {
        assert.equal(source, folder);
        assert.equal(path.dirname(temporary), root);
        assert.ok(!fs.existsSync(zip));
        fs.writeFileSync(temporary, 'half');
        throw Error('synthetic PowerShell failure');
      }),
    /synthetic PowerShell failure/,
  );
  assert.deepEqual(fs.readdirSync(root), ['package']);
  assert.throws(
    () =>
      create((_source, temporary) => {
        fs.writeFileSync(temporary, 'complete');
        fs.writeFileSync(zip, 'other completed publisher');
      }),
    /already exists/,
  );
  assert.equal(fs.readFileSync(zip, 'utf8'), 'other completed publisher');
  assert.deepEqual(fs.readdirSync(root).sort(), ['package', 'release.zip']);
});

test('upload and activation failures retain their identity if remote cleanup also fails', () => {
  for (const failAt of [2, 4]) {
    const original = Error(failAt === 2 ? 'upload failed' : 'activation failed');
    const cleanup = Error('remote cleanup failed');
    const commands = [];
    const run = (command) => {
      commands.push(command);
      if (commands.length === failAt) throw original;
      if (commands.length > failAt) throw cleanup;
      return '';
    };
    assert.throws(
      () => publishRelease({ host: 'fixture', sshConfig: 'config', zip: 'zip', manifest: 'feed' }, run),
      (error) => error === original && error.cleanupError === cleanup,
    );
    assert.equal(commands.length, failAt + 1);
    assert.equal(commands.at(-1), 'ssh');
  }
});

const windowsOnly = { skip: process.platform !== 'win32' };

test('a competing ZIP wins the real Windows Move and a stale sidecar cannot obstruct a retry', windowsOnly, (t) => {
  const root = fixture(t), folder = path.join(root, 'app'), zip = path.join(root, 'release.zip');
  fs.mkdirSync(folder);
  const oldLock = zip + '.lock';
  fs.writeFileSync(oldLock, 'abandoned by an older runner');
  assert.throws(() => createReleaseZip({ folder, zip }, (_folder, temporary) => {
    fs.writeFileSync(temporary, 'new attempt');
    fs.writeFileSync(zip, 'winner', { flag: 'wx' });
  }), (error) => {
    assert.match(error.message, /already exists/);
    assert.notEqual(error.cause.status, 0);
    assert.match(error.cause.stderr.toString(), /IOException/);
    return true;
  });
  assert.equal(fs.readFileSync(zip, 'utf8'), 'winner');
  fs.unlinkSync(zip);
  createReleaseZip({ folder, zip });
  assert.equal(verifyReleaseZip({ folder, zip }).fileCount, 0);
  assert.equal(fs.readFileSync(oldLock, 'utf8'), 'abandoned by an older runner');
  assert.deepEqual(fs.readdirSync(root).sort(), ['app', 'release.zip', 'release.zip.lock']);
});

test('checksum retry verifies the completed ZIP and only atomically repairs its digest', windowsOnly, (t) => {
  const root = fixture(t), folder = path.join(root, 'app'), zip = path.join(root, 'release.zip');
  const sums = path.join(root, 'SHA256SUMS.txt');
  fs.mkdirSync(folder);
  const input = path.join(folder, '说明.txt');
  fs.writeFileSync(input, 'audited content');
  const rename = fs.renameSync;
  const failure = t.mock.method(fs, 'renameSync', (temporary, destination) => {
    assert.equal(destination, sums);
    assert.equal(path.dirname(temporary), root);
    throw Error('simulated checksum write failure');
  });
  assert.throws(() => finishReleaseZip({ folder, zip }), /checksum write failure/);
  failure.mock.restore();
  const bytes = fs.readFileSync(zip);
  const identity = () => {
    const { ino, mtimeNs } = fs.statSync(zip, { bigint: true });
    return [ino, mtimeNs];
  };
  const original = identity();
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(fs.readdirSync(root).sort(), ['app', 'release.zip']);
  const repaired = t.mock.method(fs, 'renameSync', (temporary, destination) => {
    assert.equal(destination, sums);
    assert.equal(path.dirname(temporary), root);
    return rename(temporary, destination);
  });
  for (const stale of [false, true]) {
    if (stale) fs.writeFileSync(sums, 'stale checksum');
    assert.equal(finishReleaseZip({ folder, zip }), digest);
    assert.equal(fs.readFileSync(sums, 'utf8'), digest + '  release.zip\n');
  }
  finishReleaseZip({ folder, zip });
  assert.equal(repaired.mock.callCount(), 2);
  fs.writeFileSync(input, 'changed content');
  fs.writeFileSync(sums, 'earlier checksum');
  assert.throws(() => finishReleaseZip({ folder, zip }), /differs/);
  assert.deepEqual(fs.readFileSync(zip), bytes);
  assert.deepEqual(identity(), original);
  assert.equal(fs.readFileSync(sums, 'utf8'), 'earlier checksum');
  fs.writeFileSync(zip, 'unreadable archive');
  assert.throws(() => finishReleaseZip({ folder, zip }));
  assert.equal(fs.readFileSync(zip, 'utf8'), 'unreadable archive');
  assert.equal(fs.readFileSync(sums, 'utf8'), 'earlier checksum');
});

test('an audited distribution rejects added, missing, changed and linked files', (t) => {
  const root = fixture(t), folder = path.join(root, 'app'), resources = path.join(folder, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  const file = path.join(resources, 'YijianWindow.exe');
  fs.writeFileSync(file, 'synthetic helper');
  const distributionFiles = collectDistributionFiles(folder);
  const helperSha256 = crypto.createHash('sha256').update('synthetic helper').digest('hex');
  assert.deepEqual(distributionFiles, { 'resources/YijianWindow.exe': helperSha256 });
  const manifest = path.join(folder, 'release-manifest.json');
  const check = () => audit(folder, { writeManifest: false });
  fs.writeFileSync(manifest, JSON.stringify({ distributionFiles, helperSha256 }));
  assert.deepEqual(collectDistributionFiles(folder), distributionFiles);
  for (const name of ['save.sav', 'latest.log', 'resources/unknown.dll']) {
    fs.writeFileSync(path.join(folder, name), 'foreign');
    assert.throws(check, (e) => e.message === 'Unexpected distribution file: ' + name);
    fs.unlinkSync(path.join(folder, name));
  }
  fs.writeFileSync(manifest, JSON.stringify({ distributionFiles, helperSha256: 'old-helper' }));
  assert.throws(check, /Manifest helperSha256/);
  fs.writeFileSync(file, 'modified helper');
  assert.throws(check, /Changed distribution file: resources\/YijianWindow.exe/);
  fs.unlinkSync(file);
  assert.throws(check, /Missing distribution file: resources\/YijianWindow.exe/);
  const link = path.join(folder, 'linked');
  fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const writeManifest of [false, true])
    assert.throws(() => audit(folder, { writeManifest }), /contains a link/);
});

test('ZIP creation and publication both reject a foreign file even when archive and folder match', windowsOnly, (t) => {
  const root = fixture(t), folder = path.join(root, 'app'), zip = path.join(root, 'release.zip');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '应用.exe'), 'public bytes');
  const manifest = { distributionFiles: collectDistributionFiles(folder) };
  fs.writeFileSync(path.join(folder, 'release-manifest.json'), JSON.stringify(manifest));
  createReleaseZip({ folder, zip });
  assert.equal(verifyReleaseZip({ folder, zip }).fileCount, 2);
  const clean = fs.readFileSync(zip);
  fs.writeFileSync(path.join(folder, 'extra.sav'), 'private bytes');
  const untrusted = path.join(root, 'contaminated.zip');
  assert.throws(() => createReleaseZip({ folder, zip: untrusted }), /Unexpected distribution file: extra.sav/);
  assert.deepEqual(fs.readdirSync(root).sort(), ['app', 'release.zip']);
  execFileSync('python', ['-B', '-m', 'zipfile', '-c', untrusted, folder], { cwd: root, windowsHide: true });
  assert.throws(() => verifyReleaseZip({ folder, zip: untrusted }), /Unexpected distribution file: extra.sav/);
  assert.deepEqual(fs.readFileSync(zip), clean);
});

test('publication requires a fresh regression for both the audited archive and window helper', () => {
  const release = { version: metadata.version, archiveSha256: 'archive', helperSha256: 'helper' };
  const jobs = require('../scripts/regression-jobs.cjs').map((script) => ({ script, exitCode: 0, coverage: 'all-groups' }));
  const report = { ...release, passed: true, jobs };
  assert.doesNotThrow(() => assertFreshRegression(report, release));
  for (const key of ['archiveSha256', 'helperSha256']) {
    const old = { ...report, [key]: 'old' };
    assert.throws(() => assertFreshRegression(old, release), /fresh regression/);
    delete old[key];
    assert.throws(() => assertFreshRegression(old, release), /fresh regression/);
  }
});

test('the packaged runner overlaps hidden probes, serializes desktop probes and retains report order', (t) => {
  const root = fixture(t);
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(scripts);
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: metadata.name, version: '1.0.0' }),
  );
  for (const name of ['packaged-regression.cjs', 'smoke-paths.cjs'])
    fs.copyFileSync(path.join(repo, 'scripts', name), path.join(scripts, name));
  const app = path.join(root, 'dist/v1.0.0/逸剑手札-win32-x64');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, '逸剑手札.exe'), 'inert test marker');
  const manifestFile = path.join(app, 'release-manifest.json');
  const release = { archiveSha256: 'package-a', helperSha256: 'helper-a' };
  fs.writeFileSync(manifestFile, JSON.stringify(release));
  const jobs = [
    'scripts/visible.cjs',
    'scripts/icons-smoke.cjs',
    'scripts/next-visible.cjs',
    'scripts/timeline-smoke.cjs',
  ];
  fs.writeFileSync(path.join(scripts, 'regression-jobs.cjs'), 'module.exports = ' + JSON.stringify(jobs));
  // The first foreground and hidden probes must both start before either can finish.
  const probe = [
    "const fs = require('node:fs'), path = require('node:path');",
    'const id = path.basename(__filename);',
    "fs.writeFileSync(id + '.start', String(process.hrtime.bigint()));",
    "const peer = { 'visible.cjs': 'icons-smoke.cjs', 'icons-smoke.cjs': 'visible.cjs' }[id];",
    'const deadline = Date.now() + 8000;',
    "while (peer && !fs.existsSync(peer + '.start')) {",
    "  if (Date.now() > deadline) throw Error('Independent probes did not overlap');",
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);',
    '}',
    "fs.writeFileSync(id + '.end', String(process.hrtime.bigint()));",
  ].join('\n');
  for (const file of jobs) fs.writeFileSync(path.join(root, file), probe);
  const run = (...args) =>
    spawnSync(process.execPath, [path.join(scripts, 'packaged-regression.cjs'), ...args], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    });
  for (const limit of [0, 5, '1.5', 'none']) {
    const invalid = run('--concurrency=' + limit);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /--concurrency/);
  }
  const result = run('--concurrency=2');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(root, 'test-results/packaged-regression-1.0.0.json')));
  assert.equal(report.concurrency, 2);
  assert.equal(report.passed, true);
  assert.equal(report.archiveSha256, 'package-a');
  assert.equal(report.helperSha256, 'helper-a');
  assert.deepEqual(
    report.jobs.map((job) => job.script),
    jobs,
  );
  const time = (file) => BigInt(fs.readFileSync(path.join(root, file), 'utf8'));
  assert.ok(time('visible.cjs.end') <= time('next-visible.cjs.start'));
  assert.ok(time('icons-smoke.cjs.end') <= time('timeline-smoke.cjs.start'));
  const reportFile = path.join(root, 'test-results/packaged-regression-1.0.0.json');
  for (const key of ['archiveSha256', 'helperSha256']) {
    for (const missing of [false, true]) {
      fs.writeFileSync(manifestFile, JSON.stringify(missing ? release : { ...release, [key]: 'changed' }));
      const prior = { ...report };
      if (missing) delete prior[key];
      const saved = JSON.stringify(prior);
      fs.writeFileSync(reportFile, saved);
      const mismatch = run('--retry-failed', '--concurrency=2');
      assert.notEqual(mismatch.status, 0);
      assert.match(mismatch.stderr, /rerun without --retry-failed/);
      assert.equal(fs.readFileSync(reportFile, 'utf8'), saved);
    }
  }
});

test('the fallback download and the promo output filename follow the package version', () => {
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
  const fallback = new URL(readme.match(/\[\*\*备用下载\*\*\]\(([^)]+)\)/)[1]);
  assert.equal(
    path.posix.basename(fallback.pathname),
    'YijianJournal-' + metadata.version + '-windows-x64.zip',
  );
  const promo = fs.readFileSync(path.join(repo, 'scripts/create-promo.py'), 'utf8');
  assert.match(promo, /root = Path\(__file__\)\.resolve\(\)\.parents\[1\]/);
  assert.match(
    promo,
    /version = json\.loads\(\(root \/ 'package\.json'\)\.read_text\([^)]*\)\)\['version'\]/,
  );
  const template = promo.match(/movie = args\.out \/ f"([^"]+)"/)[1];
  assert.equal(
    template.replace('{version}', metadata.version),
    'YijianJournal-' + metadata.version + '-introduction.mp4',
  );
});

test('all native stylesheets load in cascade order and retain the responsive stack layout', () => {
  const renderer = path.join(repo, 'src/renderer');
  const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
  const links = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, [
    'styles/tokens.css',
    'styles/flow-entities.css',
    'styles/layout-shell.css',
    'styles/components.css',
    'styles/overlays-responsive.css',
    'styles/views.css',
    'styles/view-refinements.css',
    'companion.css',
    'place-map.css',
  ]);
  assert.match(html, /style-src 'self';/);
  const css = links.map((file) => fs.readFileSync(path.join(renderer, file), 'utf8')).join('\n');
  assert.doesNotMatch(css, /\.(?:sidebar-art|hero(?:-copy|-seal|-memory)?)(?![\w-])/);
  assert.equal([...css.matchAll(/^\s*\.stack\s*\{/gm)].length, 1);
  assert.match(
    css,
    /\.stack\s*\{\s*display:\s*grid;[^}]*gap:\s*16px;[^}]*@media \(max-width: 900px\) \{\s*grid-template-columns: minmax\(0, 1fr\)/,
  );
});

test('IPC wrappers exist only in an explicit test main process and preserve the guard and envelopes', async (t) => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const runtime = {};
  const frame = { url: pathToFileURL(htmlPath).href };
  const trusted = { senderFrame: frame, sender: { mainFrame: frame } };
  const original = (_event, value) => value + 1;
  assert.equal(Object.hasOwn(globalThis, '__yijianTestIpc'), false);
  createIpcGuard(runtime, { ipcMain, isTest: false }).handle('backup', original);
  assert.deepEqual(await handlers.get('journal:backup')(trusted, 2), { ok: true, data: 3 });
  assert.equal(Object.hasOwn(globalThis, '__yijianTestIpc'), false);

  const guard = createIpcGuard(runtime, { ipcMain, isTest: true });
  guard.handle('backup', original);
  t.after(() => {
    delete globalThis.__yijianTestIpc;
  });
  const hooks = globalThis.__yijianTestIpc;
  const channel = 'journal:backup';
  const invoke = handlers.get(channel);
  let intercepted = 0;
  assert.throws(() => hooks.wrap('unregistered', original), /Unknown/);
  assert.throws(() => hooks.wrap(channel, null), /wrapper/);
  hooks.wrap(channel, (next, event, value) => {
    intercepted++;
    return next(event, value * 2);
  });
  assert.throws(() => hooks.wrap(channel, original), /already wrapped/);
  assert.equal((await invoke({ ...trusted, senderFrame: {} }, 2)).ok, false);
  runtime.protectionJobPromise = Promise.resolve();
  assert.equal((await invoke(trusted, 2)).ok, false);
  assert.equal(intercepted, 0);
  runtime.protectionJobPromise = null;
  assert.deepEqual(await invoke(trusted, 2), { ok: true, data: 5 });
  hooks.restore(channel);
  assert.deepEqual(await invoke(trusted, 2), { ok: true, data: 3 });
  assert.equal(intercepted, 1);
  guard.handle('protection-export', () => {
    throw Object.assign(Error('target exists'), { code: 'PROTECTION_EXPORT_TARGET_EXISTS' });
  });
  let observed;
  hooks.wrap('journal:protection-export', async (next, ...args) => {
    observed = await next(...args);
    return observed;
  });
  const failure = await handlers.get('journal:protection-export')(trusted);
  assert.deepEqual(failure, { ok: false, error: 'target exists', code: 'PROTECTION_EXPORT_TARGET_EXISTS' });
  assert.equal(observed, failure);
});

test('resumed test IPC rechecks protection and the original sender immediately before dispatch', async (t) => {
  const runtime = {}, handlers = new Map(), calls = [];
  const guard = createIpcGuard(runtime, {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, isTest: true,
  });
  t.after(() => { delete globalThis.__yijianTestIpc; });
  guard.handle('backup', (event) => { calls.push(event); return 'done'; });
  const channel = 'journal:backup';
  const hooks = globalThis.__yijianTestIpc;
  function trusted() {
    const frame = { url: pathToFileURL(htmlPath).href };
    return { senderFrame: frame, sender: { mainFrame: frame } };
  }
  for (const change of ['protection', 'sender', 'none']) {
    const event = trusted(), replacement = trusted();
    const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
    hooks.wrap(channel, async (next) => {
      waiting.resolve();
      await resume.promise;
      return next(replacement);
    });
    const pending = handlers.get(channel)(event);
    await waiting.promise;
    if (change === 'protection') runtime.protectionJobPromise = Promise.resolve();
    if (change === 'sender') event.sender.mainFrame = replacement.senderFrame;
    resume.resolve();
    const reply = await pending;
    if (change === 'none') {
      assert.deepEqual(reply, { ok: true, data: 'done' });
      assert.deepEqual(calls, [event]);
      assert.equal(calls[0], event);
    } else {
      assert.equal(reply.ok, false);
      assert.match(reply.error, change === 'protection' ? /正在处理保护资料/ : /界面来源无效/);
      assert.equal(calls.length, 0);
    }
    hooks.restore(channel);
    runtime.protectionJobPromise = null;
  }
});
