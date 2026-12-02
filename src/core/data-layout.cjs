'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readPlain } = require('./read-plain.cjs');

// Keep the marker written by released versions authoritative for those readers.
const MARKER = 'journal-recovery-isolation.json';
const markerNames = [MARKER, '.startup-recovery-isolation.json'];
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function safeDirectory(value) {
  if (typeof value !== 'string' || !value) throw Error('请选择真实的数据目录');
  const resolved = path.resolve(value);
  if (resolved.split(/[\\/]/).some((part) => /^savegames$/i.test(part)))
    throw Error('恢复资料不能使用游戏 SaveGames 目录');
  let current = path.parse(resolved).root;
  for (const part of resolved.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('恢复目录不能使用链接或外部重定向');
  }
  const real = fs.realpathSync.native(resolved);
  if (real.split(/[\\/]/).some((part) => /^savegames$/i.test(part)))
    throw Error('恢复资料不能使用游戏 SaveGames 目录');
  return real;
}

function isolationMarkerFiles(root) {
  return markerNames
    .map((name) => path.join(root, name))
    .filter((file) => fs.lstatSync(file, { throwIfNoEntry: false }));
}

function readIsolation(root) {
  let marker = null;
  for (const file of isolationMarkerFiles(root)) {
    const value = JSON.parse(readPlain(file, 4096).toString('utf8'));
    const match =
      typeof value?.timelineDirectory === 'string' &&
      /^game-timeline-recovered-([a-f0-9-]{36})$/.exec(value.timelineDirectory);
    const id = match && UUID_PATTERN.test(match[1]) ? match[1] : null;
    if (
      value?.schema !== 1 ||
      value.disableAutoDiscovery !== true ||
      Object.keys(value).length !== 5 ||
      !id ||
      value.bridgeDirectory !== 'game-bridge-recovered-' + id ||
      value.retainedDirectory !== 'journal-recovery-' + id
    )
      throw Error('恢复隔离记录无法读取，原件已保留；请检查本机数据目录');
    if (marker && Object.keys(value).some((key) => value[key] !== marker[key]))
      throw Error('恢复隔离记录不一致，请核对本机数据目录');
    marker = value;
  }
  return marker;
}

function isolation(dataRoot) {
  return readIsolation(safeDirectory(dataRoot));
}

function resolveActiveTimelineDirectory(dataRoot, explicitTimelineDirectory) {
  const root = safeDirectory(dataRoot);
  const marker = readIsolation(root);
  const expected = marker ? marker.timelineDirectory : 'game-timeline';
  const name = explicitTimelineDirectory === undefined ? expected : explicitTimelineDirectory;
  if (typeof name !== 'string' || !/^game-timeline(?:-recovered-[A-Za-z0-9-]+)?$/.test(name))
    throw Error('活动时间线目录名称无效');
  if (name !== expected)
    throw Error('活动时间线目录与磁盘隔离记录不一致，请重新核对');
  const directory = path.join(root, name);
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat && (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    path.relative(root, path.dirname(fs.realpathSync.native(directory))) !== ''
  ))
    throw Error('活动时间线目录含链接或超出本机数据目录');
  return { name, directory };
}

module.exports = { MARKER, safeDirectory, isolationMarkerFiles, isolation, resolveActiveTimelineDirectory };
