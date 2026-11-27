"use strict";

const { requireBillingKey } = require("./auth");

function createApp({ billing }) {
  const routes = new Map();
  const register = (method, path, handler) => routes.set(`${method} ${path}`, handler);

  register("POST", "/invoices", async (req) => {
    if (!requireBillingKey(req)) return { status: 401, body: { error: "unauthorized" } };
    const result = billing.createInvoice(req.body || {});
    if (result.error) return { status: 400, body: { error: result.error } };
    return { status: 201, body: result.invoice };
  });

  register("GET", "/invoices/:id", async (req) => {
    if (!requireBillingKey(req)) return { status: 401, body: { error: "unauthorized" } };
    const inv = billing.getInvoice(req.params?.id);
    if (!inv) return { status: 404, body: { error: "not_found" } };
    return { status: 200, body: inv };
  });

  return {
    async dispatch(req) {
      const handler = routes.get(`${req.method} ${req.path}`);
      if (!handler) return { status: 404, body: { error: "not_found" } };
      return handler(req);
    },
  };
}

module.exports = { createApp };
