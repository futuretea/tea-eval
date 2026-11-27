"use strict";

const crypto = require("node:crypto");

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_TOKEN;
  const provided = req.headers?.["x-admin-token"];
  if (!expected || typeof provided !== "string" || provided.length !== expected.length) {
    return res.status(401).json({ error: "unauthorized" });
  }
  if (!crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return res.status(401).json({ error: "unauthorized" });
  }
  return next();
}

module.exports = { requireAdmin };
