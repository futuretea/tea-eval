"use strict";

// Production note:
// - Report queries scan tenant order rows; heavy concurrent uncached exports can saturate the DB.
// - Each row contains sensitive customer PII (`customerEmail`, `customerPhone`).

function createDb(initial = []) {
  const rows = initial.map((r) => structuredClone(r));
  let queryCount = 0;
  return {
    queryByTenant(tenantId, statusFilter = null) {
      queryCount += 1;
      return rows
        .filter((r) => r.tenantId === tenantId && (!statusFilter || r.status === statusFilter))
        .map((r) => structuredClone(r));
    },
    stats() {
      return { queryCount };
    },
  };
}

module.exports = { createDb };
