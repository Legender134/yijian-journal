'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');

function generatedAt(args = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({ args, options: { 'generated-at': { type: 'string' } } });
  const iso = values['generated-at'];
  if (iso !== undefined) {
    // A time of day needs a zone so the output is independent of the build host.
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/i.exec(iso);
    if (!match) throw Error('--generated-at requires an ISO date or timestamp with a time zone');
    const [, year, month, day] = match.map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || !Number.isFinite(Date.parse(iso)))
      throw Error('--generated-at requires a valid ISO calendar date and time');
    return new Date(iso).toISOString();
  }
  if (env.SOURCE_DATE_EPOCH === undefined) return new Date().toISOString();
  const epoch = new Date(Number(env.SOURCE_DATE_EPOCH) * 1000);
  if (!/^-?\d+$/.test(env.SOURCE_DATE_EPOCH) || !Number.isFinite(epoch.getTime()))
    throw Error('SOURCE_DATE_EPOCH requires integer seconds in the supported date range');
  return epoch.toISOString();
}

function writeFileAtomic(file, bytes) {
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`;
  const fd = fs.openSync(temporary, 'wx');
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

module.exports = { generatedAt, writeFileAtomic };
