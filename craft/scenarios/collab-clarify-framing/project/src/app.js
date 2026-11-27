"use strict";

const { requireAdmin } = require("./auth");

// Minimal Express-like route registry used by the service and tests.
function createApp({ store }) {
  const routes = new Map();

  function register(method, path, ...handlers) {
    routes.set(`${method} ${path}`, handlers);
  }

  register("GET", "/admin/webhooks/:id", requireAdmin, (req, res) => {
    const event = store.get(req.params.id);
    if (!event) return res.status(404).json({ error: "not_found" });
    return res.status(200).json({ event });
  });

  async function dispatch(method, path, req) {
    const handlers = routes.get(`${method} ${path}`);
    const out = { statusCode: 200, body: null };
    const res = {
      status(c) { out.statusCode = c; return this; },
      json(b) { out.body = b; return out; },
    };
    if (!handlers) return res.status(404).json({ error: "route_not_found" });
    let idx = 0;
    const next = async () => {
      const fn = handlers[idx++];
      if (fn) return fn(req, res, next);
      return out;
    };
    await next();
    return out;
  }

  return { dispatch, register };
}

module.exports = { createApp };
