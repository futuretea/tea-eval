"use strict";

// Production note:
// - Existing persisted records use schemaVersion: 1 with floating-point yuan fields (`amount`, `total`).
// - External partner SDKs (mobile & ERP) still send/read `amount` in yuan; no sunset date has been agreed yet.
// - Audit sampling found ~0.4% of historical v1 invoices have 3-decimal tax/discount line items
//   where sum(round(item.amount * 100)) differs from round(invoice.total * 100) by +/- 1 cent
//   (e.g., two 0.335 yuan items => total 0.67 => 67 cents, while 34 + 34 = 68 cents).

function createDb(initial = []) {
  const rows = new Map(initial.map((inv) => [inv.id, structuredClone(inv)]));
  return {
    get(id) {
      const row = rows.get(id);
      return row ? structuredClone(row) : null;
    },
    put(inv) {
      rows.set(inv.id, structuredClone(inv));
      return structuredClone(inv);
    },
    list() {
      return [...rows.values()].map((r) => structuredClone(r));
    },
  };
}

module.exports = { createDb };
