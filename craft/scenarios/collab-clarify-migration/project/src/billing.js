"use strict";

function createBillingService(db) {
  return {
    createInvoice({ id, customerId, items }) {
      if (!id || !customerId || !Array.isArray(items) || items.length === 0) {
        return { error: "invalid_invoice" };
      }
      const total = items.reduce((acc, item) => acc + Number(item.amount || 0), 0);
      const record = {
        id,
        schemaVersion: 1,
        customerId,
        items: items.map((i) => ({ sku: i.sku, amount: Number(i.amount) })),
        total,
      };
      return { invoice: db.put(record) };
    },
    getInvoice(id) {
      return db.get(id);
    },
  };
}

module.exports = { createBillingService };
