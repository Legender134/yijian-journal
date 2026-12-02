'use strict';
const fs = require('node:fs');
const path = require('node:path');

function readPlain(file, maximum) {
  const parent = path.dirname(file);
  const directory = fs.lstatSync(parent, { bigint: true });
  if (!directory.isDirectory()) throw Error('文件所在目录含链接或不是普通目录');
  const sameParent = () => {
    const current = fs.lstatSync(parent, { bigint: true });
    return current.isDirectory() && current.dev === directory.dev && current.ino === directory.ino;
  };
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > BigInt(maximum))
    throw Error('文件含链接、不是普通文件或超过大小限制');
  const sameFile = (other) =>
    other.isFile() && ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every((key) => stat[key] === other[key]);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameParent() || !sameFile(fs.fstatSync(fd, { bigint: true }))) throw Error('文件在打开时发生变化');
    // The extra byte detects growth, even if the file keeps growing as we read.
    const bytes = Buffer.allocUnsafe(Number(stat.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, Math.min(64 * 1024, bytes.length - length), length);
      if (!count) break;
      length += count;
    }
    if (
      !sameFile(fs.fstatSync(fd, { bigint: true })) ||
      !sameFile(fs.lstatSync(file, { bigint: true })) ||
      !sameParent() || BigInt(length) !== stat.size
    )
      throw Error('文件在读取期间发生变化');
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}
module.exports = { readPlain };
