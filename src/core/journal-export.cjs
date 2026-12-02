'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function checkExportPath(file, protectedRoots) {
  const leaf = fs.lstatSync(file, { throwIfNoEntry: false });
  if (leaf && (leaf.isSymbolicLink() || !leaf.isFile()))
    throw Error('导出目标不能是链接、目录或特殊文件');
  const parent = path.dirname(file);
  let parentStat;
  for (let dir = parent; ; dir = path.dirname(dir)) {
    const stat = fs.lstatSync(dir, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('导出目录含链接或不是普通目录');
    if (dir === parent) parentStat = stat;
    if (dir === path.dirname(dir)) break;
  }
  const target = leaf
    ? fs.realpathSync.native(file)
    : path.join(fs.realpathSync.native(parent), path.basename(file));
  for (const root of protectedRoots.filter(Boolean)) {
    let resolved;
    try {
      resolved = fs.realpathSync.native(root);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      resolved = path.resolve(root);
    }
    const relative = path.relative(resolved, target);
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
      throw Error('请选择手札数据、游戏存档、备份和应用安装目录以外的位置');
  }
  return parentStat;
}

function exportJournal(file, data, protectedRoots) {
  file = path.resolve(file);
  const parent = path.dirname(file);
  const initial = checkExportPath(file, protectedRoots);
  const checkParent = () => {
    const current = fs.lstatSync(parent, { bigint: true });
    if (!current.isDirectory() || current.dev !== initial.dev || current.ino !== initial.ino)
      throw Error('导出目录已变化，请重新选择位置');
  };
  const temp = path.join(parent, '.yijian-export-' + crypto.randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx');
  let created;
  const stillOurTemp = () => {
    const entry = fs.lstatSync(temp, { bigint: true, throwIfNoEntry: false });
    return entry?.isFile() && entry.dev === created.dev && entry.ino === created.ino;
  };
  try {
    try {
      created = fs.fstatSync(fd, { bigint: true });
      checkParent();
      fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    checkExportPath(file, protectedRoots);
    if (!stillOurTemp()) throw Error('导出临时文件已变化，请重新导出');
    checkParent();
    fs.renameSync(temp, file);
  } catch (error) {
    if (created && stillOurTemp()) {
      try {
        fs.unlinkSync(temp);
      } catch {}
    }
    throw error;
  }
}
module.exports = { exportJournal };
