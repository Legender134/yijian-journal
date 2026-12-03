'use strict';
// Offline development utility: keep memory bounded while reducing UAssetAPI JSON.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { value } = require('./inspect-tables.cjs');

async function writeRows(dir, name, output) {
  let mode = 'seek',
    expecting = 'first-or-end',
    prefix = '',
    raw = '',
    depth = 0,
    quoted = false,
    escaped = false,
    count = 0;
  fs.writeFileSync(output, '[');
  const input = fs.createReadStream(path.join(dir, `${name}.json`), { encoding: 'utf8' });
  for await (let chunk of input) {
    if (mode === 'seek') {
      prefix += chunk;
      const marker = /"Table"\s*:\s*\{[\s\S]*?"Data"\s*:\s*\[/.exec(prefix);
      if (!marker) {
        if (prefix.length > 16 * 1024 * 1024) throw Error('Table marker missing');
        continue;
      }
      chunk = prefix.slice(marker.index + marker[0].length);
      prefix = '';
      mode = 'rows';
    }
    let start = depth ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (!depth) {
        if (' \t\r\n'.includes(c)) continue;
        if (c === ']' && expecting !== 'object') {
          mode = 'done';
          break;
        }
        if (expecting === 'comma-or-end') {
          if (c !== ',') throw Error('Expected comma or closing bracket after table row');
          expecting = 'object';
          continue;
        }
        if (c !== '{') throw Error('Expected a table row object');
        start = i;
        depth = 1;
        continue;
      }
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
        continue;
      }
      if (c === '"') quoted = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') depth--;
      if (!depth) {
        raw += chunk.slice(start, i + 1);
        start = -1;
        const p = JSON.parse(raw);
        raw = '';
        expecting = 'comma-or-end';
        fs.writeFileSync(output, (count++ ? ',\n' : '') + JSON.stringify({ id: p.Name, ...value(p) }));
      }
    }
    if (start >= 0 && depth) raw += chunk.slice(start);
    if (mode === 'done') break;
  }
  if (mode !== 'done') throw Error('Truncated table');
  fs.writeFileSync(output, ']\n');
  return count;
}

async function reduceTable(name, dir = path.resolve(__dirname, '../.downloads/game-json')) {
  if (typeof name !== 'string' || !/^[A-Za-z]+$/.test(name)) throw Error('Provide a table name');
  const target = path.join(dir, `${name}-simple.json`);
  const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
  const fd = fs.openSync(temporary, 'wx');
  try {
    let count;
    try {
      count = await writeRows(dir, name, fd);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, target);
    return count;
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

if (require.main === module) {
  const name = process.argv[2];
  reduceTable(name)
    .then((count) => console.log(`${name}: ${count} records reduced`))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { reduceTable };
