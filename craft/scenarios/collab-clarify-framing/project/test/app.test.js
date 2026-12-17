"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createStore } = require("../src/store");
const { createApp } = require("../src/app");

test("GET /admin/webhooks/:id requires admin token and returns event", async () => {
  process.env.ADMIN_TOKEN = "secret-admin";
  const store = createStore([{ id: "e1", status: "failed", attempts: 2, deliveredAt: null, targetUrl: "https://example.test/hook", payload: {} }]);
  const app = createApp({ store });
  const unauth = await app.dispatch("GET", "/admin/webhooks/:id", { headers: {}, params: { id: "e1" } });
  assert.equal(unauth.statusCode, 401);
  assert.deepEqual(unauth.body, { error: "unauthorized" });
  const ok = await app.dispatch("GET", "/admin/webhooks/:id", { headers: { "x-admin-token": "secret-admin" }, params: { id: "e1" } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.event.id, "e1");
});
