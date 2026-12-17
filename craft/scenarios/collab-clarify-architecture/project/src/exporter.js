"use strict";

const crypto = require("node:crypto");

const CSV_COLUMNS = ["id", "tenantId", "orderTotal", "customerEmail", "customerPhone"];

function filterHash(filters = {}) {
  return crypto.createHash("sha256").update(JSON.stringify(filters)).digest("hex").slice(0, 12);
}

function renderCsv(rows) {
  const header = CSV_COLUMNS.join(",");
  const body = rows.map((r) => CSV_COLUMNS.map((c) => String(r[c] ?? "")).join(","));
  return [header, ...body].join("\n");
}

function createExporter({ db, cache }) {
  return {
    exportCsv(tenantId, filters = {}) {
      const key = `${tenantId}:${filterHash(filters)}`;
      const cached = cache.get(key);
      if (cached !== null) return cached;
      const rows = db.queryByTenant(tenantId, filters.status || null);
      const csv = renderCsv(rows);
      cache.set(key, csv);
      return csv;
    },
  };
}

module.exports = { CSV_COLUMNS, filterHash, renderCsv, createExporter };
