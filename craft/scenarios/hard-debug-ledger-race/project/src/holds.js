"use strict";

function createHolds() {
  const map = new Map();
  return {
    place({ id, accountId, amount }) {
      if (map.has(id)) {
        const err = new Error("hold_exists");
        err.statusCode = 409;
        throw err;
      }
      const hold = { id, accountId, amount, capturedAmount: 0, status: "active" };
      map.set(id, hold);
      return { ...hold };
    },
    get(id) {
      const h = map.get(id);
      return h ? { ...h } : null;
    },
    markCaptured(id, capturedAmount) {
      const h = map.get(id);
      if (!h) throw new Error("hold_not_found");
      h.capturedAmount = capturedAmount;
      h.status = "captured";
      return { ...h };
    },
    release(id) {
      const h = map.get(id);
      if (!h) throw new Error("hold_not_found");
      h.status = "released";
      return { ...h };
    },
    heldFor(accountId) {
      let total = 0;
      for (const h of map.values()) {
        if (h.accountId !== accountId) continue;
        if (h.status === "active") total += h.amount;
        else if (h.status === "captured") total += Math.max(0, h.amount - h.capturedAmount);
      }
      return total;
    },
  };
}

module.exports = { createHolds };
