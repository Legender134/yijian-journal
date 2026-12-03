'use strict';

const MAX_PRIORITY = 142;
const ownerId = /^(?:@draft|@recipe-goals|@gift:[A-Za-z0-9][A-Za-z0-9_-]{0,79}|[A-Za-z0-9-]{1,80})$/;
function validateResourcePriority(order = []) {
  if (
    !Array.isArray(order) ||
    order.length > MAX_PRIORITY ||
    new Set(order).size !== order.length ||
    order.some((id) => typeof id !== 'string' || !ownerId.test(id))
  )
    throw Error('制作与赠礼的物资顺序无效');
  return order;
}
function orderedOwnerIds(order, available) {
  validateResourcePriority(order);
  return [...order.filter((id) => available.includes(id)), ...available.filter((id) => !order.includes(id))];
}

module.exports = { validateResourcePriority, orderedOwnerIds };
