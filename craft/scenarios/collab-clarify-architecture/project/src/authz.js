"use strict";

const crypto = require("node:crypto");

const ROLES = new Set(["admin", "analyst"]);

function requireRole(req, allowedRoles) {
  const user = req.user;
  if (!user || !user.tenantId || !ROLES.has(user.role)) return false;
  return allowedRoles.includes(user.role);
}

function signPayload(payload) {
  const key = process.env.SIGNING_KEY || "";
  if (!key) throw new Error("missing SIGNING_KEY");
  return crypto.createHmac("sha256", key).update(payload).digest("base64url");
}

function verifySignature(payload, sig) {
  const expected = signPayload(payload);
  if (typeof sig !== "string" || sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

module.exports = { ROLES, requireRole, signPayload, verifySignature };
