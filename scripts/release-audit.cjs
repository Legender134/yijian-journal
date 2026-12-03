'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { writeFileAtomic } = require('./lib/build-output.cjs');
const {
  EXPECTED_PACKAGE_JSON_KEYS, ROOT_COPIED_DOCS, isAllowedPackagePath, collectExpectedSourceFiles,
} = require('./lib/release-manifest.cjs');
const base = path.resolve(__dirname, '..');
const metadata = require('../package.json');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function auditNative(read) {
  const provenance = JSON.parse(read('src/game-bridge/provenance.json'));
  for (const [file, expected] of Object.entries(provenance.files))
    assert.equal(hash(read('src/game-bridge/runtime/' + file)), expected, 'UE4SS file pin: ' + file);
  const native = provenance.nativeIO;
  assert.equal(native.protocol, 2);
  assert.equal(native.ue4ssCommit, 'e3ba1016562d6c0868c410d0a71e88bfcdbf691b');
  assert.equal(native.ue4ssDllSha256, provenance.files['ue4ss/UE4SS.dll']);
  const sources = [
    'UnicodeBridge.cpp',
    'UnicodeIo.hpp',
    'NativeChannel.hpp',
    'LuaApi.hpp',
    'ue4ss-pinned-abi.hpp',
  ];
  assert.deepEqual(native.sources, sources);
  assert.equal(
    hash(
      Buffer.concat(
        sources.map((name) => Buffer.concat([Buffer.from(name + '\n'), read('src/native/' + name)])),
      ),
    ),
    native.sourceSha256,
    'Native source pin',
  );
  const dll = read('src/game-bridge/runtime/unicode/main.dll');
  assert.equal(hash(dll), native.sha256, 'Native DLL pin');
  assert.equal(dll.toString('ascii', 0, 2), 'MZ');
  const pe = dll.readUInt32LE(60);
  assert.equal(dll.toString('ascii', pe, pe + 4), 'PE\u0000\u0000');
  assert.equal(dll.readUInt16LE(pe + 4), 0x8664, 'Native architecture must be x64');
  assert.equal(dll.readUInt16LE(pe + 24), 0x20b, 'Native binary must be PE32+');
  for (const file of [
    'src/game-bridge/runtime/ue4ss/LICENSE',
    'src/native/LICENSE.ue4ss',
    'src/third-party/DIM-LICENSE.txt',
  ])
    assert.match(read(file).toString('utf8'), /Permission is hereby granted/);
  return {
    protocol: native.protocol,
    sha256: native.sha256,
    sourceSha256: native.sourceSha256,
    ue4ssCommit: native.ue4ssCommit,
    buildScriptSha256: native.buildScriptSha256,
  };
}
function auditPackageFiles(asar, archive, sourceRoot) {
  const files = asar.listPackage(archive).map((name) => name.replace(/\\/g, '/').replace(/^\//, ''));
  const packagedFiles = {};
  const missing = collectExpectedSourceFiles(sourceRoot);
  for (const name of files) {
    if (!isAllowedPackagePath(name)) throw Error(`Unexpected packaged file: ${name}`);
    const member = name.split('/').join(path.sep);
    const entry = asar.statFile(archive, member, false);
    if ('link' in entry) throw Error(`Unexpected packaged symlink: ${name}`);
    if ('files' in entry) {
      assert.ok(fs.lstatSync(path.join(sourceRoot, name)).isDirectory(), 'Unexpected packaged directory: ' + name);
      continue;
    }
    if (!missing.delete(name)) throw Error(`Unexpected packaged file: ${name}`);
    const embedded = asar.extractFile(archive, member);
    packagedFiles[name] = hash(embedded);
    const source = fs.readFileSync(path.join(sourceRoot, name));
    if (name === 'package.json') {
      // Packager strips development-only fields. The published fields must retain their source values.
      const original = JSON.parse(source);
      const expected = Object.fromEntries(EXPECTED_PACKAGE_JSON_KEYS.map((key) => [key, original[key]]));
      assert.deepEqual(JSON.parse(embedded), expected, 'Packaged metadata mismatch');
    } else if (packagedFiles[name] !== hash(source)) {
      throw Error(`Packaged file differs from source: ${name}`);
    }
  }
  if (missing.size) throw Error('Source files omitted from package: ' + [...missing].join(', '));
  return packagedFiles;
}
const manifestName = 'release-manifest.json';

function collectDistributionFiles(folder) {
  const files = new Map();
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  function visit(relative) {
    const file = path.join(folder, relative);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error('Distribution contains a link: ' + file);
    if (relative === manifestName && stat.isFile()) return;
    if (stat.isDirectory() && relative !== manifestName) {
      for (const entry of fs.readdirSync(file)) visit(relative ? relative + '/' + entry : entry);
      return;
    }
    if (!stat.isFile()) throw Error('Invalid distribution entry: ' + file);
    const digest = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
      let size;
      while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
        digest.update(buffer.subarray(0, size));
    } finally {
      fs.closeSync(fd);
    }
    files.set(relative, digest.digest('hex'));
  }
  visit('');
  return Object.fromEntries(files);
}

function readDistributionManifest(folder, required = false) {
  const file = path.join(folder, manifestName);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile()) throw Error('Invalid release manifest file: ' + file);
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Object.hasOwn(manifest, 'distributionFiles')) {
      const files = manifest.distributionFiles;
      if (!files || typeof files !== 'object' || Array.isArray(files)) throw Error('Invalid distributionFiles');
      return manifest;
    }
  }
  if (required) throw Error('Package again to generate release-manifest.json with distributionFiles');
  return null;
}

function assertDistributionFiles(expected, actual) {
  for (const [name, digest] of Object.entries(actual)) {
    if (!Object.hasOwn(expected, name)) throw Error('Unexpected distribution file: ' + name);
    if (expected[name] !== digest) throw Error('Changed distribution file: ' + name);
  }
  for (const name of Object.keys(expected))
    if (!Object.hasOwn(actual, name)) throw Error('Missing distribution file: ' + name);
}

function audit(folder, { writeManifest = true, requireDistribution = false } = {}) {
  if (!folder) throw Error('A packaged application folder is required');
  const distributionFiles = collectDistributionFiles(folder);
  if (!writeManifest) {
    const recorded = readDistributionManifest(folder, requireDistribution);
    if (recorded) {
      assertDistributionFiles(recorded.distributionFiles, distributionFiles);
      assert.equal(recorded.archiveSha256, distributionFiles['resources/app.asar'], 'Manifest archiveSha256');
      assert.equal(recorded.helperSha256, distributionFiles['resources/YijianWindow.exe'], 'Manifest helperSha256');
    }
  }
  const asar = createRequire(require.resolve('@electron/packager'))('@electron/asar');
  const archive = path.join(path.resolve(folder), 'resources', 'app.asar');
  const packagedFiles = auditPackageFiles(asar, archive, base);
  assert.equal(
    hash(fs.readFileSync(path.join(base, 'scripts/build-unicode-native.cjs'))),
    JSON.parse(fs.readFileSync(path.join(base, 'src/game-bridge/provenance.json'))).nativeIO
      .buildScriptSha256,
    'Native build script pin',
  );
  const nativeIO = auditNative((name) => asar.extractFile(archive, name.split('/').join(path.sep)));
  for (const name of ROOT_COPIED_DOCS)
    assert.equal(hash(fs.readFileSync(path.join(folder, name))), packagedFiles[name], 'Root copy: ' + name);
  const helperSha256 = distributionFiles['resources/YijianWindow.exe'];
  assert.equal(
    helperSha256,
    hash(fs.readFileSync(path.join(base, '.build', 'YijianWindow.exe'))),
    'Packaged window helper differs from build',
  );
  const manifest = {
    product: '逸剑手札',
    version: metadata.version,
    platform: 'win32-x64',
    auditedAt: new Date().toISOString(),
    electron: require('electron/package.json').version,
    gameDataBuild: require('../src/data/game-index.json').build,
    archiveSha256: distributionFiles['resources/app.asar'],
    helperSha256,
    nativeIO,
    packagedFiles,
    distributionFiles,
  };
  if (writeManifest)
    writeFileAtomic(path.join(folder, manifestName), JSON.stringify(manifest, null, 2));
  return manifest;
}
if (require.main === module) {
  const result = audit(process.argv[2]);
  console.log(
    'Release source/contents audit PASS:',
    result.version,
    Object.keys(result.packagedFiles).length,
    'files;',
    result.archiveSha256,
  );
}
module.exports = { audit, auditNative, auditPackageFiles, collectDistributionFiles, readDistributionManifest, assertDistributionFiles };
