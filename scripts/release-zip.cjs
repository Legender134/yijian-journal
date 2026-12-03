'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { audit, readDistributionManifest } = require('./release-audit.cjs');
const { verifyReleaseZip } = require('./publish-update.cjs');
const { writeFileAtomic } = require('./lib/build-output.cjs');
const base = path.resolve(__dirname, '..');

function writeWindowsZip(folder, temporary) {
  if (process.platform !== 'win32') throw Error('Release ZIP creation requires Windows PowerShell');
  // CreateFromDirectory on .NET Framework emits backslashes. Explicit entry names
  // keep the public ZIP compatible with the updater's canonical path validation.
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$folder = [IO.DirectoryInfo]::new($env:YIJIAN_ZIP_INPUT)
if (!$folder.Exists -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid packaged directory' }
$stream = [IO.File]::Open($env:YIJIAN_ZIP_OUTPUT, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
  $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
  try {
    function Add-Directory($directory, [string]$relative) {
      if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Packaged directory contains a link' }
      [void]$archive.CreateEntry($relative)
      foreach ($item in $directory.EnumerateFileSystemInfos()) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Packaged directory contains a link' }
        if ($item.Attributes -band [IO.FileAttributes]::Directory) { Add-Directory $item ($relative + $item.Name + '/') }
        else { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $item.FullName, ($relative + $item.Name), [IO.Compression.CompressionLevel]::Optimal) }
      }
    }
    Add-Directory $folder ($folder.Name + '/')
  } finally { $archive.Dispose() }
  $stream.Flush($true)
} finally { $stream.Dispose() }`,
    ],
    {
      env: { ...process.env, YIJIAN_ZIP_INPUT: folder, YIJIAN_ZIP_OUTPUT: temporary },
      windowsHide: true,
      stdio: 'pipe',
    },
  );
}

function createReleaseZip({ folder, zip }, writeArchive = writeWindowsZip, audited) {
  folder = path.resolve(folder);
  zip = path.resolve(zip);
  if (fs.lstatSync(zip, { throwIfNoEntry: false }))
    throw Error('Release ZIP already exists; no file was overwritten');
  function contains(root, directory) {
    const relative = path.relative(root, directory);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  }
  const directory = path.dirname(zip);
  if (contains(folder, directory) || contains(fs.realpathSync(folder), fs.realpathSync(directory)))
    throw Error('Release ZIP must be outside the packaged directory');

  const manifest = audited || readDistributionManifest(folder);
  const temporary = `${zip}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const fd = fs.openSync(temporary, 'wx');
  try {
    fs.closeSync(fd);
    writeArchive(folder, temporary);
    if (!fs.statSync(temporary).size) throw Error('Release ZIP is empty');
    if (manifest) verifyReleaseZip({ zip: temporary, folder }, manifest);
    // The two-argument .NET Framework move fails atomically if another publisher wins.
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
$ErrorActionPreference = 'Stop'
$tmpZip = $env:YIJIAN_ZIP_TEMP
$destZip = $env:YIJIAN_ZIP_DEST
[IO.File]::Move($tmpZip, $destZip)`], {
        env: { ...process.env, YIJIAN_ZIP_TEMP: temporary, YIJIAN_ZIP_DEST: zip },
        windowsHide: true,
        stdio: 'pipe',
      });
    } catch (error) {
      if (fs.lstatSync(zip, { throwIfNoEntry: false }))
        throw Error('Release ZIP already exists; no file was overwritten', { cause: error });
      throw error;
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function finishReleaseZip({ folder, zip }, audited) {
  let digest;
  if (fs.lstatSync(zip, { throwIfNoEntry: false })) {
    digest = verifyReleaseZip({ zip, folder }, audited).sha256;
  } else {
    createReleaseZip({ folder, zip }, writeWindowsZip, audited);
    digest = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  }
  const sums = path.join(path.dirname(zip), 'SHA256SUMS.txt');
  const expected = `${digest}  ${path.basename(zip)}\n`;
  if (!fs.existsSync(sums) || fs.readFileSync(sums, 'utf8') !== expected) writeFileAtomic(sums, expected);
  return digest;
}

function main() {
  const version = require('../package.json').version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version');
  const root = path.join(base, 'dist', `v${version}`);
  const folder = path.join(root, '逸剑手札-win32-x64');
  const release = audit(folder, { writeManifest: false, requireDistribution: true });
  const zip = path.join(root, `YijianJournal-${version}-windows-x64.zip`);
  const digest = finishReleaseZip({ folder, zip }, release);
  console.log('Windows release:', zip);
  console.log(digest);
}

if (require.main === module) main();
module.exports = { createReleaseZip, finishReleaseZip };
