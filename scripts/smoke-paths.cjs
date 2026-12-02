'use strict';
const fs = require('node:fs');
const path = require('node:path');

function checkRelative(relative) {
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
    throw Error('Smoke path is outside the repository');
}

function resolveContainedPath(repoRoot, ...segments) {
  const relative = path.relative(repoRoot, path.resolve(repoRoot, ...segments));
  checkRelative(relative);
  if (!relative) throw Error('Expected a path strictly inside the repository');
  const root = fs.realpathSync.native(repoRoot);
  const parts = relative.split(path.sep);
  const dedicated = ['.test-data', 'test-results'].includes(parts[0].toLowerCase());
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    // lstat distinguishes an uncreated path from a dangling link. The latter must fail closed.
    if (fs.lstatSync(current, { throwIfNoEntry: false })) {
      const real = fs.realpathSync.native(current);
      checkRelative(path.relative(root, real));
      if (dedicated && path.relative(current, real)) throw Error('Smoke output path is redirected');
      current = real;
    }
  }
  if (!path.relative(root, current)) throw Error('Expected a path strictly inside the repository');
  return current;
}

function checkManifest(root) {
  const manifest = resolveContainedPath(root, 'package.json');
  if (JSON.parse(fs.readFileSync(manifest, 'utf8')).name !== 'yijian-journal')
    throw Error('Expected the yijian-journal repository');
}

function resolveRepoRoot(fromDir) {
  // This helper lives in <checkout>/scripts, even in a linked worktree.
  const root = fs.realpathSync.native(path.join(__dirname, '..'));
  checkRelative(path.relative(root, path.resolve(fromDir)));
  checkRelative(path.relative(root, fs.realpathSync.native(fromDir)));
  checkManifest(root);
  return root;
}

function electronDist(root, binary) {
  const dist = resolveContainedPath(root, 'node_modules', 'electron', 'dist');
  if (!fs.statSync(dist, { throwIfNoEntry: false })?.isDirectory()) return;
  if (binary && !fs.statSync(resolveContainedPath(dist, binary), { throwIfNoEntry: false })?.isFile()) return;
  return dist;
}

function resolveElectronDist(repoRoot, binary) {
  const override = process.env.ELECTRON_OVERRIDE_DIST_PATH;
  if (override?.trim()) {
    const dist = path.resolve(override);
    if (!fs.statSync(dist, { throwIfNoEntry: false })?.isDirectory() ||
        (binary && !fs.statSync(resolveContainedPath(dist, binary), { throwIfNoEntry: false })?.isFile()))
      throw Error('ELECTRON_OVERRIDE_DIST_PATH does not contain the requested Electron runtime');
    return dist;
  }
  const marker = path.join(repoRoot, '.git');
  const linked = fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile();
  try {
    const local = electronDist(repoRoot, binary);
    if (local) return local;
  } catch (error) {
    // A worktree can link node_modules elsewhere. Only its registered main checkout is eligible below.
    if (!linked) throw error;
  }
  if (linked) {
    const match = /^gitdir: ([^\r\n]+)$/.exec(fs.readFileSync(marker, 'utf8').trimEnd());
    if (!match) throw Error('Invalid worktree .git file');
    const registration = fs.realpathSync.native(path.resolve(repoRoot, match[1]));
    const readPointer = (name) =>
      path.resolve(registration, fs.readFileSync(resolveContainedPath(registration, name), 'utf8').trimEnd());
    const common = fs.realpathSync.native(readPointer('commondir'));
    const entry = resolveContainedPath(common, 'worktrees', path.basename(registration));
    if (path.relative(entry, registration) || path.relative(fs.realpathSync.native(marker), readPointer('gitdir')))
      throw Error('Git worktree registration does not match this checkout');

    let mainRoot = path.dirname(common);
    if (path.relative(path.join(mainRoot, '.git'), common)) {
      // With a separate git directory, core.worktree can refer to a checkout elsewhere.
      const { spawnSync } = require('node:child_process');
      const git = (args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true });
      const configured = git(['--git-dir', common, 'config', '--path', '--get', 'core.worktree']);
      if (configured.status === 0) mainRoot = path.resolve(common, configured.stdout.trimEnd());
      const check = git(['-C', mainRoot, 'rev-parse', '--path-format=absolute', '--git-dir']);
      if (check.status !== 0 || path.relative(common, fs.realpathSync.native(check.stdout.trimEnd())))
        throw Error('Git worktree registration does not identify the main checkout');
    }
    checkManifest(mainRoot);
    const main = electronDist(mainRoot, binary);
    if (main) return main;
  }
  throw Error('Electron dist is missing from this checkout and its registered main repository');
}

function reviewReportSuffix(value = '') {
  if (/[^A-Za-z0-9._-]/.test(value) || value.includes('..'))
    throw Error('YIJIAN_REVIEW_REPORT_SUFFIX must be a safe filename fragment');
  return value;
}

function createSmokeRun(repoRoot, directories, prefix, evidenceRoot) {
  if (!Array.isArray(directories)) throw Error('Smoke run directories must be an array of path segments');
  const parent = evidenceRoot
    ? path.resolve(evidenceRoot)
    : resolveContainedPath(repoRoot, '.test-data', ...directories);
  if (!evidenceRoot) {
    const data = path.join(repoRoot, '.test-data');
    checkRelative(path.relative(data, parent));
    if (path.relative(path.join(data, ...directories), parent)) throw Error('Smoke data directory is redirected');
  }
  fs.mkdirSync(parent, { recursive: true });
  const run = fs.mkdtempSync(resolveContainedPath(parent, prefix));
  const temp = path.join(run, 'temp');
  fs.mkdirSync(temp);
  // Playwright allocates temporary files in the parent process as well as in Electron.
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = temp;
  return run;
}

module.exports = { resolveRepoRoot, resolveContainedPath, resolveElectronDist, createSmokeRun, reviewReportSuffix };
