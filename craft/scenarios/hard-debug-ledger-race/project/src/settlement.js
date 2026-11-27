"use strict";

const { FEE_ACCOUNT } = require("./fees");

function createSettlement({ accounts, ledger, holds, fees, locks, events }) {
  const captures = new Map();
  let seq = 0;

  return {
    async authorize({ holdId, accountId, amount }) {
      if (!Number.isInteger(amount) || amount <= 0) {
        const err = new Error("invalid_amount");
        err.statusCode = 400;
        throw err;
      }
      const avail = accounts.available(accountId);
      if (avail < amount) {
        const err = new Error("insufficient_funds");
        err.statusCode = 409;
        throw err;
      }
      const hold = holds.place({ id: holdId, accountId, amount });
      events.emit("hold.authorized", hold);
      return hold;
    },

    async capture({ holdId, merchantId, amount }) {
      return locks.withLock(`capture:${holdId}`, async () => {
        const hold = holds.get(holdId);
        if (!hold) {
          const err = new Error("hold_not_found");
          err.statusCode = 404;
          throw err;
        }
        if (hold.status !== "active") {
          const err = new Error("hold_not_active");
          err.statusCode = 409;
          throw err;
        }
        const captureAmt = amount ?? hold.amount;
        if (!Number.isInteger(captureAmt) || captureAmt <= 0 || captureAmt > hold.amount) {
          const err = new Error("invalid_capture_amount");
          err.statusCode = 400;
          throw err;
        }

        const fee = await fees.quote(hold.amount);
        const net = captureAmt - fee;

        accounts.debit(hold.accountId, captureAmt);
        accounts.credit(merchantId, net);
        accounts.credit(FEE_ACCOUNT, fee);

        const captureId = `cap-${++seq}`;
        ledger.post(captureId, [
          { accountId: hold.accountId, delta: -captureAmt },
          { accountId: merchantId, delta: net },
          { accountId: FEE_ACCOUNT, delta: fee },
        ]);
        holds.markCaptured(holdId, captureAmt);

        const rec = { captureId, holdId, accountId: hold.accountId, merchantId, amount: captureAmt, fee, refundedAmount: 0 };
        captures.set(captureId, rec);
        events.emit("hold.captured", rec);
        return { ...rec };
      });
    },

    async release({ holdId }) {
      const hold = holds.get(holdId);
      if (!hold) {
        const err = new Error("hold_not_found");
        err.statusCode = 404;
        throw err;
      }
      if (hold.status !== "active") {
        const err = new Error("hold_not_active");
        err.statusCode = 409;
        throw err;
      }
      const released = holds.release(holdId);
      events.emit("hold.released", released);
      return released;
    },

    async refund({ captureId, amount }) {
      const cap = captures.get(captureId);
      if (!cap) {
        const err = new Error("capture_not_found");
        err.statusCode = 404;
        throw err;
      }
      if (!Number.isInteger(amount) || amount <= 0 || amount > cap.amount) {
        const err = new Error("invalid_refund_amount");
        err.statusCode = 400;
        throw err;
      }
      const feeRefund = Math.round((cap.fee * amount) / cap.amount);
      const merchantDebit = amount - feeRefund;

      accounts.debit(cap.merchantId, merchantDebit);
      accounts.debit(FEE_ACCOUNT, feeRefund);
      accounts.credit(cap.accountId, amount);

      const refundId = `ref-${++seq}`;
      ledger.post(refundId, [
        { accountId: cap.merchantId, delta: -merchantDebit },
        { accountId: FEE_ACCOUNT, delta: -feeRefund },
        { accountId: cap.accountId, delta: amount },
      ]);
      cap.refundedAmount += amount;
      const out = { refundId, captureId, amount, feeRefund };
      events.emit("capture.refunded", out);
      return out;
    },
  };
}

module.exports = { createSettlement };
