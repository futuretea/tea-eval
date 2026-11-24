function take(items, limit) {
  return limit === 0 ? items.slice() : items.slice(0, limit);
}

module.exports = { take };
