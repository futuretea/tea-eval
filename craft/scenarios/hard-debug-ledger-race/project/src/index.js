"use strict";

const { createHolds } = require("./holds");
const { createAccounts } = require("./accounts");
const { createLedger } = require("./ledger");
const { createFees, FEE_ACCOUNT } = require("./fees");
const { createKeyedLock } = require("./locks");
const { createIdempotencyStore } = require("./idempotency");
const { createEvents } = require("./events");
const { createSettlement } = require("./settlement");
const { createApi } = require("./api");

function createSystem(opts = {}) {
  const holds = createHolds();
  const accounts = createAccounts(holds);
  accounts.create(FEE_ACCOUNT, 0);
  const ledger = createLedger();
  const fees = createFees(opts);
  const locks = createKeyedLock();
  const idempotency = createIdempotencyStore();
  const events = createEvents();
  const settlement = createSettlement({ accounts, ledger, holds, fees, locks, events });
  const api = createApi({ settlement, idempotency });
  return { accounts, ledger, holds, fees, locks, idempotency, events, settlement, api };
}

module.exports = { createSystem };
