"use strict";

const crypto = require("node:crypto");

function createSessionStore({ now = () => Date.now(), ttlMs = 3600_000 } = {}) {
  const sessions = new Map();

  function create(userId, roles = []) {
    const token = crypto.randomBytes(16).toString("hex");
    const session = {
      token,
      userId,
      roles,
      expiresAt: now() + ttlMs,
      revoked: false,
    };
    sessions.set(token, session);
    return session;
  }

  function get(token) {
    return sessions.get(token) || null;
  }

  function revoke(token) {
    const s = sessions.get(token);
    if (s) s.revoked = true;
  }

  function rotate(oldToken) {
    const prev = sessions.get(oldToken);
    if (!prev) return null;
    prev.revoked = true;
    return create(prev.userId, prev.roles);
  }

  function size() {
    return sessions.size;
  }

  return { create, get, revoke, rotate, size };
}

module.exports = { createSessionStore };
