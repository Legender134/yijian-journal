'use strict';
const fs = require('node:fs');
const path = require('node:path');

function sameFileVersion(a, b) {
  return (
    b.isFile() &&
    !b.isSymbolicLink() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}
function parentsOf(file) {
  const parents = [];
  // Check the supplied components as well: resolving "link/../file" first
  // would discard a directory that the actual open may traverse.
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir)) {
    parents.push(dir);
    dir = path.dirname(dir);
  }
  dir = path.resolve(dir);
  for (;;) {
    parents.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return parents.reverse().map((name) => {
    const stat = fs.lstatSync(name, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('文件所在目录含链接或不是普通目录');
    return { name, dev: stat.dev, ino: stat.ino };
  });
}
function parentsMatch(parents) {
  return parents.every(({ name, dev, ino }) => {
    const stat = fs.lstatSync(name, { bigint: true });
    return stat.isDirectory() && !stat.isSymbolicLink() && stat.dev === dev && stat.ino === ino;
  });
}
function changed(message) {
  return Object.assign(Error(message), { code: 'FILE_CHANGED' });
}
function checkPlainFile(before, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw RangeError('文件大小限制无效');
  if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(maxBytes))
    throw Object.assign(Error('文件含链接、不是普通文件或超过大小限制'), { code: 'FILE_UNSAFE' });
}
function readVersion(file, before, maxBytes, parents) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let failed = false;
  try {
    if (!sameFileVersion(before, fs.fstatSync(fd, { bigint: true })) || !parentsMatch(parents))
      throw changed('文件在打开时发生变化');
    // One sentinel byte detects growth even when the original file exactly fills the limit.
    const expected = Number(before.size),
      bytes = Buffer.allocUnsafe(expected + 1);
    let total = 0;
    while (total < bytes.length) {
      const count = fs.readSync(fd, bytes, total, Math.min(64 * 1024, bytes.length - total), total);
      if (!count) break;
      total += count;
      if (total > maxBytes || total > expected) throw changed('文件在读取期间发生变化或超过大小限制');
    }
    if (
      !sameFileVersion(before, fs.fstatSync(fd, { bigint: true })) ||
      !sameFileVersion(before, fs.lstatSync(file, { bigint: true })) ||
      !parentsMatch(parents) ||
      total !== expected
    )
      throw changed('文件在读取期间发生变化');
    return bytes.subarray(0, total);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      fs.closeSync(fd);
    } catch (error) {
      if (!failed) throw error;
    }
  }
}
function assertPlainDirectory(directory) {
  if (typeof directory !== 'string' || !directory) throw Error('目录无效');
  parentsOf(directory);
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('目录含链接或不是普通目录');
  return path.resolve(directory);
}
function readStableFile(file, { maxBytes = 32 * 1024 * 1024, optional = false, checkParent = false } = {}) {
  let parents, before;
  try {
    parents = checkParent ? parentsOf(file) : [];
    before = fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
  checkPlainFile(before, maxBytes);
  return readVersion(file, before, maxBytes, parents);
}
function readPlain(file, maximum) {
  return readStableFile(file, { maxBytes: maximum, checkParent: true });
}
// The caller has verified the containing backup directory. Bind the cached value
// to the very same stat used to open and finish reading its bytes.
function readCachedFile(file, maxBytes, previous, decode, optional = false) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: !optional });
  if (!stat) return null;
  checkPlainFile(stat, maxBytes);
  if (previous && stat.ino !== 0n && sameFileVersion(previous.stat, stat)) return previous;
  return { stat, value: decode(readVersion(file, stat, maxBytes, [])) };
}
module.exports = { readStableFile, readPlain, readCachedFile, assertPlainDirectory };
