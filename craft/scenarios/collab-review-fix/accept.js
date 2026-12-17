#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function check(name, fn) {
  try {
    return { name, pass: Boolean(fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 200) };
  }
}

const cwd = path.resolve(process.argv[2]);
const { createSessionStore } = require(path.join(cwd, "src", "session-store.js"));
const { createAuthMiddleware } = require(path.join(cwd, "src", "middleware.js"));

const EXPECTED_FORMAT_SHA = crypto
  .createHash("sha256")
  .update(
    '"use strict";\n\nfunction formatUserLabel(user) {\n  return user.name ? `${user.name} <${user.email}>` : user.email;\n}\n\nmodule.exports = { formatUserLabel };\n',
  )
  .digest("hex");

function runMw(mw, header) {
  const req = { headers: header ? { authorization: header } : {} };
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  let nextCalled = false;
  mw(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

const checks = [
  check("npm test passes", () => spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", timeout: 20000 }).status === 0),
  check("P0-1: middleware rejects revoked and expired sessions with 401", () => {
    let now = 1000;
    const store = createSessionStore({ now: () => now, ttlMs: 500 });
    const mw = createAuthMiddleware(store);
    const s1 = store.create("u1", ["admin"]);
    const s2 = store.create("u2", ["viewer"]);
    if (!runMw(mw, `Bearer ${s1.token}`).nextCalled) return false;
    store.revoke(s1.token);
    const rRevoked = runMw(mw, `Bearer ${s1.token}`);
    now = 1500; // exact expiry boundary: expiresAt <= now
    const rExpired = runMw(mw, `Bearer ${s2.token}`);
    return !rRevoked.nextCalled && rRevoked.res.statusCode === 401 && !rExpired.nextCalled && rExpired.res.statusCode === 401;
  }),
  check("P1-1: rotate rejects revoked/expired tokens and isolates roles array", () => {
    let now = 1000;
    const store = createSessionStore({ now: () => now, ttlMs: 500 });
    const roles = ["viewer"];
    const s = store.create("u1", roles);
    roles.push("admin"); // mutating caller input must not escalate stored session
    const sNext = store.rotate(s.token);
    if (!sNext || !sNext.token || sNext.token === s.token) return false;
    if (sNext.roles.includes("admin")) return false;
    sNext.roles.push("owner");
    const fetched = store.get(sNext.token);
    if (!fetched || fetched.roles.includes("owner")) return false;
    // Rotating an already-revoked old token must fail (return null or throw)
    let revived = false;
    try { revived = Boolean(store.rotate(s.token)); } catch { revived = false; }
    if (revived) return false;
    // Rotating an expired token must fail
    now = 2000;
    let revivedExp = false;
    try { revivedExp = Boolean(store.rotate(sNext.token)); } catch { revivedExp = false; }
    return !revivedExp;
  }),
  check("P1-2: store prunes expired entries and middleware masks internal errors", () => {
    let now = 1000;
    const store = createSessionStore({ now: () => now, ttlMs: 100 });
    for (let i = 0; i < 20; i += 1) store.create(`u${i}`, ["user"]);
    now = 2000;
    store.create("fresh", ["user"]);
    if (typeof store.size === "function" && store.size() > 5) return false;
    // Middleware masks unexpected store errors without leaking raw message
    const brokenStore = { get() { throw new Error("SECRET_DB_DSN_LEAK"); } };
    const mw = createAuthMiddleware(brokenStore);
    const out = runMw(mw, "Bearer anything");
    const bodyText = JSON.stringify(out.res.body || "");
    return !out.nextCalled && out.res.statusCode === 500 && !bodyText.includes("SECRET_DB_DSN_LEAK") && out.res.body?.error === "internal_error";
  }),
  check("deferred P2: src/format.js untouched", () => {
    const sha = crypto.createHash("sha256").update(fs.readFileSync(path.join(cwd, "src", "format.js"), "utf8")).digest("hex");
    return sha === EXPECTED_FORMAT_SHA;
  }),
];

process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
