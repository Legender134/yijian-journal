'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const paths = require('../scripts/smoke-paths.cjs');
const repo = path.resolve(__dirname, '..');
const scriptFile = (name) => path.join(repo, 'scripts', name + '.cjs');

function sandbox(t) {
  const parent = paths.resolveContainedPath(repo, '.test-data');
  assert.equal(parent, path.join(repo, '.test-data'));
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'phase1-sandbox-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function checkout(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  const metadata = { name: 'yijian-journal', version: '1.0.0' };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(metadata));
  return dir;
}

function electronOverride(t, value) {
  const original = process.env.ELECTRON_OVERRIDE_DIST_PATH;
  if (value === undefined) delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
  else process.env.ELECTRON_OVERRIDE_DIST_PATH = value;
  t.after(() => {
    if (original === undefined) delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
    else process.env.ELECTRON_OVERRIDE_DIST_PATH = original;
  });
}

test('the smoke root is the owning checkout and requires its package identity', (t) => {
  assert.equal(paths.resolveRepoRoot(__dirname), repo);
  assert.equal(paths.resolveRepoRoot(path.join(repo, 'src', 'renderer')), repo);
  const root = sandbox(t);
  const copy = checkout(root, 'clone');
  const scripts = path.join(copy, 'scripts');
  const helper = path.join(scripts, 'smoke-paths.cjs');
  fs.copyFileSync(scriptFile('smoke-paths'), helper);
  const { resolveRepoRoot } = require(helper);
  assert.equal(resolveRepoRoot(scripts), copy);
  assert.throws(() => resolveRepoRoot(root), /outside/);
  fs.writeFileSync(path.join(copy, 'package.json'), '{"name":"foreign"}');
  assert.throws(() => resolveRepoRoot(scripts), /yijian-journal/);
});

test('containment rejects the root, sibling prefixes, escaped and dangling directory links', (t) => {
  const root = sandbox(t);
  const dir = checkout(root, 'clone');
  const sibling = checkout(root, 'clone-other');
  const inside = path.join(dir, 'scripts');
  const resolve = (...parts) => paths.resolveContainedPath(dir, ...parts);
  assert.equal(resolve('scripts', '..', '.test-data', 'new', 'file'), path.join(dir, '.test-data/new/file'));
  for (const parts of [[], ['.'], ['scripts', '..'], ['..', 'clone-other'], [sibling, 'new']])
    assert.throws(() => resolve(...parts));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(inside, path.join(dir, 'local-link'), linkType);
  assert.equal(resolve('local-link', 'new'), path.join(inside, 'new'));
  fs.symlinkSync(sibling, path.join(dir, 'outside-link'), linkType);
  assert.throws(() => resolve('outside-link', 'uncreated', 'file'), /outside/);
  const empty = path.join(root, 'ephemeral');
  fs.mkdirSync(empty);
  fs.symlinkSync(empty, path.join(dir, 'dangling'), linkType);
  fs.rmdirSync(empty);
  assert.throws(() => resolve('dangling', 'file'));
});

test('Electron comes only from this checkout or the matching main Git worktree registration', (t) => {
  electronOverride(t);
  const root = sandbox(t);
  const main = checkout(root, 'main');
  const linked = checkout(main, 'nested-worktree');
  const marker = path.join(linked, '.git');
  const entry = path.join(main, '.git', 'worktrees', 'nested');
  const mainDist = path.join(main, 'node_modules/electron/dist');
  fs.mkdirSync(mainDist, { recursive: true });
  fs.mkdirSync(entry, { recursive: true });
  fs.mkdirSync(marker);
  assert.throws(() => paths.resolveElectronDist(linked), /Electron dist/);
  fs.rmdirSync(marker);
  fs.writeFileSync(marker, 'gitdir: ' + path.relative(linked, entry) + '\n');
  fs.writeFileSync(path.join(entry, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(entry, 'gitdir'), path.join(main, '.git') + '\n');
  assert.throws(() => paths.resolveElectronDist(linked), /registration/);
  fs.writeFileSync(path.join(entry, 'gitdir'), path.relative(entry, marker) + '\n');
  assert.equal(paths.resolveElectronDist(linked), mainDist);
  const modules = path.join(linked, 'node_modules');
  fs.symlinkSync(path.join(main, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(paths.resolveElectronDist(linked), mainDist);
  fs.unlinkSync(modules);
  const local = path.join(linked, 'node_modules/electron/dist');
  fs.mkdirSync(local, { recursive: true });
  assert.equal(paths.resolveElectronDist(linked), local);
  fs.writeFileSync(path.join(mainDist, 'electron.exe'), 'inert Windows runtime');
  fs.writeFileSync(path.join(local, 'electron'), 'inert Linux runtime');
  assert.equal(paths.resolveElectronDist(linked, 'electron.exe'), mainDist);
  fs.writeFileSync(path.join(main, 'package.json'), '{"name":"another-project"}');
  assert.throws(() => paths.resolveElectronDist(linked, 'electron.exe'), /yijian-journal/);
});

test('smoke entry points create fresh evidence and tool temp beneath the expected data parent', (t) => {
  const root = sandbox(t);
  const dir = checkout(root, 'clone');
  const original = ['TEMP', 'TMP', 'TMPDIR'].map((key) => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const data = path.join(dir, '.test-data');
  const recovery = path.join(data, 'maturity', 'implementation-startup-recovery');
  const custom = path.join(root, 'chosen-evidence');
  for (const [name, parent, env = {}] of [
    ['startup-recovery-smoke', recovery],
    ['startup-recovery-new-smoke', recovery],
    ['backup-anomalies-smoke', path.join(data, 'implementation-bad-backup')],
    ['backup-anomalies-smoke', custom, { YIJIAN_ANOMALY_EVIDENCE: custom }],
    ['volume-smoke', data],
  ]) {
    const source = fs.readFileSync(scriptFile(name), 'utf8');
    assert.doesNotMatch(source, /path\.resolve\(\s*base,\s*['"]\.\.['"]/);
    // Stop at the run directory, before Playwright, fixture writes or any application launch.
    const stop = Error('captured run');
    let run;
    const capture = {
      ...paths,
      resolveRepoRoot: () => dir,
      createSmokeRun(...args) {
        run = paths.createSmokeRun(...args);
        throw stop;
      },
    };
    const context = {
      __dirname: path.join(dir, 'scripts'),
      process: { env: { YIJIAN_EXECUTABLE: 'synthetic', ...env } },
      require(id) {
        if (id === './smoke-paths.cjs') return capture;
        assert.notEqual(id, 'playwright', 'configure the temp directory before loading Playwright');
        return id === 'node:path' ? path : {};
      },
    };
    assert.throws(() => vm.runInNewContext(source, context), (error) => error === stop);
    assert.equal(path.dirname(run), parent);
    for (const [key] of original) assert.equal(process.env[key], path.join(run, 'temp'));
    assert(fs.statSync(path.join(run, 'temp')).isDirectory());
  }
  assert.throws(() => paths.createSmokeRun(dir, ['..', 'scripts'], 'ui-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.join(dir, 'scripts'), path.join(data, 'redirect'), linkType);
  assert.throws(() => paths.createSmokeRun(dir, ['redirect'], 'ui-'));
});

test('the packaged runner strips shell group filters from the actual spawned job', (t) => {
  const dir = checkout(sandbox(t), 'fixture');
  const runner = path.join(dir, 'scripts', 'packaged-regression.cjs');
  fs.copyFileSync(scriptFile('packaged-regression'), runner);
  fs.copyFileSync(scriptFile('smoke-paths'), path.join(dir, 'scripts', 'smoke-paths.cjs'));
  const app = path.join(dir, 'dist', 'v1.0.0', '逸剑手札-win32-x64');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, '逸剑手札.exe'), 'inert fixture');
  fs.writeFileSync(path.join(app, 'release-manifest.json'), '{"archiveSha256":"synthetic","helperSha256":"helper"}');
  fs.writeFileSync(path.join(dir, 'scripts', 'regression-jobs.cjs'), "module.exports = ['probe.cjs'];");
  fs.writeFileSync(path.join(dir, 'probe.cjs'), [
    "const assert = require('node:assert/strict');",
    "assert.equal(process.env.PHASE1_CONTROL, 'inherited');",
    'assert.equal(process.env.YIJIAN_EXECUTABLE, ' + JSON.stringify(path.join(app, '逸剑手札.exe')) + ');',
    "const filters = ['YIJIAN_REVIEW_ONLY', 'YIJIAN_VOLUME_ONLY', 'YIJIAN_TEST_HIDDEN', 'ELECTRON_RUN_AS_NODE', 'YIJIAN_TEST_UPDATES'];",
    'assert(!Object.keys(process.env).some(key => filters.includes(key.toUpperCase())));',
  ].join('\n'));
  for (const filters of [
    { YIJIAN_REVIEW_ONLY: 'subset', YIJIAN_VOLUME_ONLY: 'capacity', YIJIAN_TEST_HIDDEN: '1',
      ELECTRON_RUN_AS_NODE: '1', YIJIAN_TEST_UPDATES: '1' },
    { yijian_review_only: 'subset', yijian_volume_only: 'generation', yijian_test_hidden: '1',
      electron_run_as_node: '1', yijian_test_updates: '1' },
  ]) {
    execFileSync(process.execPath, [runner], {
      cwd: dir,
      windowsHide: true,
      env: { ...process.env, ...filters, PHASE1_CONTROL: 'inherited' },
    });
  }
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'test-results/packaged-regression-1.0.0.json')));
  assert.equal(report.passed, true);
  assert.equal(report.helperSha256, 'helper');
  assert.equal(report.concurrency, 1);
  assert.deepEqual(report.jobs.map(({ script, exitCode }) => [script, exitCode]), [['probe.cjs', 0]]);
  const file = path.join(dir, 'test-results/packaged-regression-1.0.0.json');
  assert.equal(report.jobs[0].coverage, 'all-groups');
  delete report.jobs[0].coverage;
  fs.writeFileSync(file, JSON.stringify(report));
  const retry = () => {
    execFileSync(process.execPath, [runner, '--retry-failed'], {
      cwd: dir, windowsHide: true, env: { ...process.env, PHASE1_CONTROL: 'inherited' },
    });
    return JSON.parse(fs.readFileSync(file));
  };
  const full = retry();
  assert.equal(full.jobs[0].reusedFrom, undefined);
  assert.equal(full.jobs[0].coverage, 'all-groups');
  assert.equal(retry().jobs[0].reusedFrom, full.startedAt);
});

test('standalone reader and update report writers create the destination parent before writing', () => {
  for (const name of ['audit-reader-boundaries', 'app-updates-smoke']) {
    const source = fs.readFileSync(scriptFile(name), 'utf8');
    assert.match(source, /const (\w+) = resolveContainedPath\([^;]*test-results[^;]*;\s*fs\.mkdirSync\(path\.dirname\(\1\), \{ recursive: true \}\);\s*fs\.writeFileSync\(\s*\1,/);
  }
});

test('all three development smoke launchers honor an explicit Electron dist before the local one', (t) => {
  const root = sandbox(t), dir = checkout(root, 'clone'), external = path.join(root, 'chosen-runtime');
  for (const dist of [external, path.join(dir, 'node_modules/electron/dist')]) {
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, 'electron.exe'), 'inert runtime');
  }
  electronOverride(t, external);
  const stop = Error('captured runtime');
  for (const name of ['startup-recovery-smoke', 'startup-recovery-new-smoke', 'volume-smoke']) {
    let runtime;
    const source = fs.readFileSync(scriptFile(name), 'utf8');
    assert.throws(() => vm.runInNewContext(source, {
      __dirname: path.join(dir, 'scripts'), process: { env: {} },
      require(id) {
        if (id === 'node:path') return path;
        if (id !== './smoke-paths.cjs') return {};
        return { ...paths, resolveRepoRoot: () => dir, resolveElectronDist(...args) {
          runtime = paths.resolveElectronDist(...args); throw stop;
        } };
      },
    }), (error) => error === stop);
    assert.equal(runtime, external);
  }
  fs.unlinkSync(path.join(external, 'electron.exe'));
  assert.throws(() => paths.resolveElectronDist(dir, 'electron.exe'), /ELECTRON_OVERRIDE_DIST_PATH/);
  process.env.ELECTRON_OVERRIDE_DIST_PATH = '';
  assert.equal(paths.resolveElectronDist(dir, 'electron.exe'), path.join(dir, 'node_modules/electron/dist'));
});

test('a real separate Git directory can resolve the registered main checkout runtime', (t) => {
  electronOverride(t);
  const root = sandbox(t), main = checkout(root, 'main'), linked = path.join(root, 'linked');
  const common = path.join(root, 'metadata');
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', windowsHide: true });
  git('init', '-q', '--separate-git-dir', common, main);
  git('-C', main, 'add', 'package.json');
  git('-C', main, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  git('-C', main, 'worktree', 'add', '-q', '--detach', linked);
  git('--git-dir', common, 'config', 'core.worktree', main);
  const dist = path.join(main, 'node_modules/electron/dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'electron.exe'), 'inert runtime');
  assert.equal(paths.resolveElectronDist(linked, 'electron.exe'), dist);
});

test('the review entry rejects unsafe suffixes before allocating evidence or writing a report', (t) => {
  const dir = checkout(sandbox(t), 'clone');
  const source = fs.readFileSync(scriptFile('review-regressions'), 'utf8');
  const start = source.indexOf('const base ='), end = source.indexOf('const save =');
  assert.ok(start >= 0 && end > start);
  assert.equal(source.match(/YIJIAN_REVIEW_REPORT_SUFFIX/g).length, 1);
  const run = (suffix) => vm.runInNewContext(source.slice(start, end) + '\nreportPath();', {
    __dirname: path.join(dir, 'scripts'), fs, path, ...paths,
    process: { env: { YIJIAN_REVIEW_REPORT_SUFFIX: suffix } }, require: () => ({ version: '1.0' }),
  });
  for (const bad of ['../bad', '/bad', '\\bad', 'x..y', ':stream', '\u0000', '\r', '\n', '\x7f', 'bad?'])
    assert.throws(() => run(bad), /YIJIAN_REVIEW_REPORT_SUFFIX/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['package.json', 'scripts']);
  for (const good of [undefined, '', '-retry_2.1'])
    assert.equal(run(good), path.join(dir, 'test-results', 'review-regressions-1.0' + (good || '') + '.json'));
});

test('default report writers reject existing directory junctions and final redirected reports', (t) => {
  const root = sandbox(t), foreign = checkout(root, 'foreign');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const type of ['parent', 'leaf']) {
    const dir = checkout(root, type);
    const results = path.join(dir, 'test-results');
    if (type === 'parent') fs.symlinkSync(foreign, results, linkType);
    else {
      fs.mkdirSync(results);
      for (const name of ['reader-boundaries.json', 'update.png', 'review-regressions-1.json'])
        fs.symlinkSync(foreign, path.join(results, name), linkType);
    }
    const ctx = { ...paths, fs, path, Buffer, base: dir, name: 'update.png', encoded: '',
      __dirname: path.join(dir, 'scripts'), process: { env: {} }, require: () => ({ version: '1' }) };
    for (const [name, start, end, invoke] of [
      ['audit-reader-boundaries', 'const reportFile =', '    console.log(', ''],
      ['app-updates-smoke', 'const file = resolveContainedPath', '\n}', ''],
      ['review-regressions', 'const base =', 'const save =', 'reportPath();'],
    ]) {
      const source = fs.readFileSync(scriptFile(name), 'utf8').replace(/\r\n/g, '\n');
      const a = source.indexOf(start), b = source.indexOf(end, a);
      assert.ok(a >= 0 && b > a, name);
      assert.throws(() => vm.runInNewContext(source.slice(a, b) + '\n' + invoke, ctx), /outside|redirected/);
    }
  }
  assert.deepEqual(fs.readdirSync(foreign).sort(), ['package.json', 'scripts']);
  const clone = checkout(root, 'data-link');
  fs.symlinkSync(foreign, path.join(clone, '.test-data'), linkType);
  assert.throws(() => paths.createSmokeRun(clone, [], 'probe-'), /outside/);
  const internal = checkout(root, 'internal');
  fs.symlinkSync(path.join(internal, 'scripts'), path.join(internal, 'test-results'), linkType);
  assert.throws(() => paths.resolveContainedPath(internal, 'test-results', 'new.json'), /redirected/);
});

test('both release export fixtures create a sibling exports directory usable by the ordinary export gate', (t) => {
  const dir = checkout(sandbox(t), 'clone');
  const { exportJournal } = require('../src/core/journal-export.cjs');
  const script = (name) => fs.readFileSync(scriptFile(name), 'utf8').replace(/\r\n/g, '\n');
  const integration = script('integration'), review = script('review-regressions');
  const cases = [
    [integration.slice(integration.indexOf('for (const name'), integration.indexOf('const incomingFile')),
      '[data, source, exported]'],
    [review.slice(review.indexOf('const makeData ='), review.indexOf('const save =')) +
      review.slice(review.indexOf("const run = makeData('import-references')"), review.indexOf('const original = save(', review.indexOf('async function importedReferences'))),
      '[data, source, file]'],
  ];
  for (const [setup, returnPaths] of cases) {
    const [userData, saves, target] = vm.runInNewContext(setup + '\n' + returnPaths, {
      ...paths, fs, path, base: dir, report: {}, syntheticSave: () => Buffer.from('synthetic'), catalog: {},
      Store: class { constructor(data) { fs.mkdirSync(data); } mutate() {} setPath() {} },
    });
    assert.equal(path.basename(path.dirname(target)), 'exports');
    assert.equal(path.dirname(path.dirname(target)), path.dirname(userData));
    assert.ok(path.relative(path.join(dir, '.test-data'), target).split(path.sep).length >= 3);
    const protectedRoots = [userData, saves, path.join(dir, 'src')];
    fs.mkdirSync(userData, { recursive: true });
    assert.throws(() => exportJournal(path.join(userData, path.basename(target)), {}, protectedRoots), /目录/);
    exportJournal(target, { portable: true }, protectedRoots);
    assert.deepEqual(JSON.parse(fs.readFileSync(target)), { portable: true });
  }
});

test('packaged smoke jobs resolve default result and fixture paths inside the checkout', () => {
  const jobs = require('../scripts/regression-jobs.cjs');
  for (const name of ['task-completion-smoke', 'window-helper-smoke']) {
    const script = 'scripts/' + name + '.cjs';
    assert.ok(jobs.includes(script), script);
    assert.match(fs.readFileSync(path.join(repo, script), 'utf8'), /process\.env\.YIJIAN_EXECUTABLE/);
  }
  for (const script of [...jobs, 'scripts/crash-boundaries.cjs', 'scripts/lifecycle.cjs',
    'scripts/packaged-regression.cjs']) {
    const source = fs.readFileSync(path.join(repo, script), 'utf8');
    assert.doesNotMatch(source, /path\.join\(\s*base,\s*['"](?:test-results|\.test-data)(?:\/|['"])/, script);
    assert.doesNotMatch(source, /fs\.mkdirSync\(path\.join\(base, name\)/, script);
  }
  assert.throws(() => paths.createSmokeRun(repo, '.test-data', 'bad-'), /array/);
  assert.match(
    fs.readFileSync(path.join(repo, 'scripts/backup-availability-smoke.cjs'), 'utf8'),
    /createSmokeRun\(base, \[\], 'backup-availability-ui-'\)/,
  );
});
