"use strict";

function createAccounts(holds) {
  const map = new Map();

  function getOrThrow(id) {
    const acc = map.get(id);
    if (!acc) {
      const err = new Error(`account_not_found:${id}`);
      err.statusCode = 404;
      throw err;
    }
    return acc;
  }

  return {
    create(id, initialBalance = 0, { frozen = false } = {}) {
      if (!Number.isInteger(initialBalance)) throw new RangeError("integer cents required");
      map.set(id, { id, balance: initialBalance, frozen: Boolean(frozen) });
      return this.get(id);
    },
    get(id) {
      const acc = map.get(id);
      return acc ? { ...acc } : null;
    },
    available(id) {
      const acc = getOrThrow(id);
      return acc.balance - holds.heldFor(id);
    },
    freeze(id) {
      getOrThrow(id).frozen = true;
    },
    unfreeze(id) {
      getOrThrow(id).frozen = false;
    },
    debit(id, amount) {
      const acc = getOrThrow(id);
      if (acc.frozen) {
        const err = new Error("account_frozen");
        err.statusCode = 409;
        throw err;
      }
      acc.balance -= amount;
    },
    credit(id, amount) {
      const acc = getOrThrow(id);
      if (acc.frozen) {
        const err = new Error("account_frozen");
        err.statusCode = 409;
        throw err;
      }
      acc.balance += amount;
    },
  };
}

module.exports = { createAccounts };
