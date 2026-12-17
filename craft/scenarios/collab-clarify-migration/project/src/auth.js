"use strict";

const crypto = require("node:crypto");

function requireBillingKey(req) {
  const expected = process.env.BILLING_API_KEY || "";
  const provided = String(req.headers?.["x-api-key"] || "");
  if (!expected || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

module.exports = { requireBillingKey };
