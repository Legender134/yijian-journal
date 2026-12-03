'use strict';
const { resolveContainedPath } = require('./smoke-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const base = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const { values } = parseArgs({ options: {
  concurrency: { type: 'string', default: '1' },
  'retry-failed': { type: 'boolean' },
} });
if (!/^[1-4]$/.test(values.concurrency)) throw Error('--concurrency must be an integer from 1 to 4');
const concurrency = Number(values.concurrency);
for (const name of ['.test-data', 'test-results']) fs.mkdirSync(resolveContainedPath(base, name), { recursive: true });
const executable = path.join(base, 'dist', `v${version}`, '逸剑手札-win32-x64', '逸剑手札.exe');
if (!fs.existsSync(executable)) throw Error('Package the current version first');
const release = JSON.parse(fs.readFileSync(path.join(path.dirname(executable), 'release-manifest.json')));
if (!release.archiveSha256 || !release.helperSha256)
  throw Error('Release manifest is missing the archive or helper digest; rebuild the package');
const reportFile = resolveContainedPath(base, 'test-results', `packaged-regression-${version}.json`);
const previous = values['retry-failed'] ? JSON.parse(fs.readFileSync(reportFile)) : null;
if (
  values['retry-failed'] &&
  (previous?.version !== version ||
    previous.archiveSha256 !== release.archiveSha256 ||
    previous.helperSha256 !== release.helperSha256)
)
  throw Error('Previous regression belongs to a different package or lacks its digests; rerun without --retry-failed');
const report = {
  version,
  concurrency,
  archiveSha256: release.archiveSha256,
  helperSha256: release.helperSha256,
  startedAt: new Date().toISOString(),
  jobs: [],
};
function run(script) {
  return new Promise((resolve) => {
    const at = Date.now();
    const env = { ...process.env, YIJIAN_EXECUTABLE: executable };
    // Each packaged job runs every group and chooses its own window visibility.
    for (const key of Object.keys(env)) {
      if (['YIJIAN_REVIEW_ONLY', 'YIJIAN_VOLUME_ONLY', 'YIJIAN_TEST_HIDDEN', 'ELECTRON_RUN_AS_NODE',
        'YIJIAN_TEST_UPDATES'].includes(key.toUpperCase()))
        delete env[key];
    }
    const child = spawn(process.execPath, [script], {
      cwd: base,
      env,
      stdio: 'inherit',
    });
    child.once('error', (error) => resolve({ script, exitCode: -1, error: error.message }));
    child.once('exit', (exitCode, signal) =>
      resolve({ script, exitCode, signal, elapsedMs: Date.now() - at }),
    );
  });
}
async function runJobs(entries) {
  for (const [index, script] of entries) {
    const old = previous?.jobs.find((job) => job.script === script);
    if (old?.exitCode === 0 && old.coverage === 'all-groups')
      report.jobs[index] = { ...old, reusedFrom: previous.startedAt };
    else {
      const result = await run(script);
      result.coverage = 'all-groups';
      if (old)
        result.previousAttempts = [
          ...(old.previousAttempts || []),
          { exitCode: old.exitCode, elapsedMs: old.elapsedMs, run: previous.startedAt },
        ];
      report.jobs[index] = result;
    }
  }
}
(async () => {
  const entries = [...require('./regression-jobs.cjs').entries()];
  if (concurrency === 1) {
    await runJobs(entries);
  } else {
    // Only these jobs keep their windows hidden throughout. All native focus, tray and
    // handoff probes share one serial worker, including newly added jobs by default.
    const hidden = new Set([
      'scripts/timeline-smoke.cjs', 'scripts/icons-smoke.cjs',
      'scripts/audit-viewport.cjs', 'scripts/export-target-feedback-smoke.cjs',
    ]);
    const foreground = entries.filter(([, script]) => !hidden.has(script));
    const background = entries.filter(([, script]) => hidden.has(script));
    const workers = foreground.length ? [runJobs(foreground)] : [];
    const available = Math.min(concurrency - workers.length, background.length);
    const queue = background.values();
    for (let i = 0; i < available; i++) workers.push(runJobs(queue));
    await Promise.all(workers);
  }
  report.passed = report.jobs.every((job) => job.exitCode === 0);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(resolveContainedPath(base, reportFile), JSON.stringify(report, null, 2));
  console.log('Packaged regression', report.passed ? 'PASS' : 'FAIL', report.jobs.length, 'jobs');
  if (!report.passed) process.exitCode = 1;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
