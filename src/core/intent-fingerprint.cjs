'use strict';

const { createHash } = require('node:crypto');
const { types } = require('node:util');

// Inspect data descriptors rather than reading getters or invoking toJSON. Canonical
// objects sort their keys; arrays retain their order and may not omit elements.
function canonical(value, ancestors = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || types.isProxy(value)) throw Error('草稿须为纯 JSON 数据');
  const array = Array.isArray(value),
    proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
    throw Error('草稿 JSON 对象原型无效');
  if (ancestors.has(value)) throw Error('草稿 JSON 不能循环引用');
  const descriptors = Object.getOwnPropertyDescriptors(value),
    keys = Reflect.ownKeys(descriptors);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (
      typeof key !== 'string' ||
      key === 'toJSON' ||
      !Object.hasOwn(descriptor, 'value') ||
      (!(array && key === 'length') && !descriptor.enumerable)
    )
      throw Error('草稿须为纯 JSON 数据');
  }
  ancestors.add(value);
  try {
    if (array) {
      if (
        keys.length !== value.length + 1 ||
        keys.some((key) => key !== 'length' && !/^(0|[1-9]\d*)$/.test(key))
      )
        throw Error('草稿 JSON 数组格式无效');
      const rows = [];
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(descriptors, String(i))) throw Error('草稿 JSON 数组不能缺项');
        rows.push(canonical(descriptors[i].value, ancestors));
      }
      return '[' + rows.join(',') + ']';
    }
    return (
      '{' +
      keys
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(descriptors[key].value, ancestors))
        .join(',') +
      '}'
    );
  } finally {
    ancestors.delete(value);
  }
}
function intentFingerprint(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

module.exports = { canonical, intentFingerprint };
