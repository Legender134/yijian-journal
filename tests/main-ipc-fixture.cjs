'use strict';
const assert = require('node:assert/strict');

function registeredHandler(register, channel, fixture) {
  const handlers = new Map();
  register(fixture, {
    ...fixture,
    handle(name, fn) {
      assert.equal(handlers.has(name), false, 'duplicate IPC channel ' + name);
      handlers.set(name, fn);
    },
  });
  const handler = handlers.get(channel);
  assert.equal(typeof handler, 'function', 'missing IPC handler ' + channel);
  return handler;
}

module.exports = { registeredHandler };
