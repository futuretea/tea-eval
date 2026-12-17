"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSessionStore } = require("../src/session-store");
const { createAuthMiddleware } = require("../src/middleware");

test("valid bearer token authenticates and sets req.session", () => {
  const store = createSessionStore();
  const s = store.create("u1", ["viewer"]);
  const mw = createAuthMiddleware(store);
  const req = { headers: { authorization: `Bearer ${s.token}` } };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  let called = false;
  mw(req, res, () => { called = true; });
  assert.equal(called, true);
  assert.equal(req.session.userId, "u1");
});
