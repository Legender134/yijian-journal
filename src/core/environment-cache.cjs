'use strict';

function freezeSnapshot(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeSnapshot(child);
  }
  return value;
}
function createGameEnvironmentCache({ detect, ttlMs = 5000, now = () => performance.now() }) {
  let value,
    checkedAt = -Infinity;
  return {
    get({ force = false } = {}) {
      if (force || now() - checkedAt >= ttlMs) {
        value = freezeSnapshot(structuredClone(detect()));
        checkedAt = now();
      }
      return value;
    },
    peek() {
      return value;
    },
    invalidate() {
      checkedAt = -Infinity;
      value = undefined;
    },
  };
}
module.exports = { createGameEnvironmentCache };
