'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
// Use the same junk classifier as the installed packager's copy filter.
const { isJunk } = createRequire(require.resolve('@electron/packager'))('junk');

const ROOT_COPIED_DOCS = Object.freeze(['使用说明.txt', 'LICENSE', 'THIRD_PARTY_NOTICES.md']);
const TOP_LEVEL_PACKAGE_ENTRIES = Object.freeze(['src', 'README.md', 'package.json', ...ROOT_COPIED_DOCS]);
const EXPECTED_PACKAGE_JSON_KEYS = Object.freeze([
  'name',
  'productName',
  'version',
  'description',
  'main',
  'license',
  'author',
  'repository',
  'homepage',
  'bugs',
  'engines',
]);

// Both callers supply canonical, slash-separated paths relative to the package root.
function isAllowedPackagePath(file) {
  if (typeof file !== 'string' || /[\\:\x00-\x1f]/.test(file)) return false;
  const parts = file.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return false;
  if (parts.slice(1).some((part) => isJunk(part) || /(?:\.sav$|^\.env(?:\.|$)|\.tmp(?:-|$))/i.test(part)))
    return false;
  return TOP_LEVEL_PACKAGE_ENTRIES.includes(file) || file.startsWith('src/');
}

function ignorePackagePath(file) {
  return file !== '' && !isAllowedPackagePath(file.replace(/^\//, ''));
}

function collectExpectedSourceFiles(base) {
  const files = new Set();
  function visit(name) {
    const source = path.join(base, name);
    const stat = fs.lstatSync(source);
    if (stat.isSymbolicLink()) throw Error('Source may not contain packaged symlinks: ' + name);
    if (stat.isDirectory() && (name === 'src' || name.startsWith('src/'))) {
      for (const entry of fs.readdirSync(source)) {
        const child = name + '/' + entry;
        if (isAllowedPackagePath(child)) visit(child);
      }
    } else if (stat.isFile() && name !== 'src') {
      files.add(name);
    } else {
      throw Error('Invalid package source: ' + name);
    }
  }
  for (const name of TOP_LEVEL_PACKAGE_ENTRIES) visit(name);
  return files;
}

module.exports = {
  TOP_LEVEL_PACKAGE_ENTRIES,
  EXPECTED_PACKAGE_JSON_KEYS,
  ROOT_COPIED_DOCS,
  isAllowedPackagePath,
  ignorePackagePath,
  collectExpectedSourceFiles,
};
