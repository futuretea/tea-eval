"use strict";

function createApi({ settlement, idempotency }) {
  async function handle(req) {
    try {
      if (req.method === "POST" && req.path === "/holds") {
        return { status: 201, body: await settlement.authorize(req.body || {}) };
      }
      if (req.method === "POST" && req.path === "/captures") {
        return { status: 200, body: await settlement.capture(req.body || {}) };
      }
      if (req.method === "POST" && req.path === "/releases") {
        return { status: 200, body: await settlement.release(req.body || {}) };
      }
      if (req.method === "POST" && req.path === "/refunds") {
        return { status: 200, body: await settlement.refund(req.body || {}) };
      }
      return { status: 404, body: { error: "not_found" } };
    } catch (err) {
      return { status: err.statusCode || 500, body: { error: err.message || "internal_error" } };
    }
  }

  return {
    async dispatch(req) {
      const key = req.headers?.["x-idempotency-key"] || null;
      const fingerprint = JSON.stringify({ method: req.method, path: req.path, body: req.body || {} });
      return idempotency.execute(key, fingerprint, () => handle(req));
    },
  };
}

module.exports = { createApi };
