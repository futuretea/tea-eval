"use strict";

function createLedger() {
  const log = [];
  return {
    post(txId, legs) {
      if (!Array.isArray(legs) || legs.length < 2) throw new Error("invalid_ledger_tx");
      const sum = legs.reduce((acc, l) => acc + l.delta, 0);
      if (sum !== 0) throw new Error(`unbalanced_ledger_tx:${sum}`);
      for (const leg of legs) {
        if (!Number.isInteger(leg.delta)) throw new RangeError("integer delta required");
      }
      for (const leg of legs) {
        log.push({ txId, accountId: leg.accountId, delta: leg.delta });
      }
    },
    entries() {
      return log.map((e) => ({ ...e }));
    },
    netFor(accountId) {
      return log.filter((e) => e.accountId === accountId).reduce((acc, e) => acc + e.delta, 0);
    },
  };
}

module.exports = { createLedger };
