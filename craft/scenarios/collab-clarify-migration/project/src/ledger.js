"use strict";

// Existing rounding rule established in ledger: half-up to nearest cent within safe integer range.
const MAX_CENTS = 9_000_000_000_000;

function toCents(yuan) {
  if (typeof yuan !== "number" || !Number.isFinite(yuan) || yuan < 0) {
    throw new RangeError("invalid amount");
  }
  const cents = Math.round(yuan * 100);
  if (cents > MAX_CENTS) throw new RangeError("amount exceeds MAX_CENTS");
  return cents;
}

function fromCents(cents) {
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_CENTS) {
    throw new RangeError("invalid amountCents");
  }
  return cents / 100;
}

module.exports = { MAX_CENTS, toCents, fromCents };
