"use strict";

const { requireRole } = require("./authz");

function createApp({ exporter }) {
  const routes = new Map();
  const register = (method, path, handler) => routes.set(`${method} ${path}`, handler);

  register("GET", "/reports/export", async (req) => {
    if (!requireRole(req, ["admin", "analyst"])) {
      return { status: 403, body: { error: "forbidden" } };
    }
    const csv = exporter.exportCsv(req.user.tenantId, req.query || {});
    return { status: 200, headers: { "content-type": "text/csv" }, body: csv };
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
