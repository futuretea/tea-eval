"use strict";

const FEE_ACCOUNT = "platform_fees";

function createFees({ feeRate = 0.02, feeDelayMs = 5, quoteHook = null } = {}) {
  const compute = async (amount) => {
    if (feeDelayMs > 0) await new Promise((r) => setTimeout(r, feeDelayMs));
    return Math.round(amount * feeRate);
  };
  return {
    FEE_ACCOUNT,
    feeRate,
    async quote(amount) {
      if (quoteHook) return quoteHook(amount, compute);
      return compute(amount);
    },
  };
}

module.exports = { FEE_ACCOUNT, createFees };
