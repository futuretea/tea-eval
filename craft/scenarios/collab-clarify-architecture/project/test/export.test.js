"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createDb } = require("../src/db");
const { createCache } = require("../src/cache");
const { createExporter } = require("../src/exporter");
const { createApp } = require("../src/app");
const { signPayload, verifySignature } = require("../src/authz");

test("baseline tenant-scoped CSV export and HMAC helper work", async () => {
  process.env.SIGNING_KEY = "test-signing-key";
  const db = createDb([
    { id: "o1", tenantId: "t1", status: "paid", orderTotal: 120, customerEmail: "a@t1.test", customerPhone: "13800001111" },
    { id: "o2", tenantId: "t2", status: "paid", orderTotal: 99, customerEmail: "b@t2.test", customerPhone: "13900002222" },
  ]);
  const app = createApp({ exporter: createExporter({ db, cache: createCache() }) });

  const denied = await app.dispatch({ method: "GET", path: "/reports/export", user: null });
  assert.equal(denied.status, 403);

  const ok = await app.dispatch({ method: "GET", path: "/reports/export", user: { tenantId: "t1", role: "analyst" } });
  assert.equal(ok.status, 200);
  assert.match(ok.body, /o1,t1,120/);
  assert.doesNotMatch(ok.body, /o2,t2/);

  const sig = signPayload("t1:exp");
  assert.equal(verifySignature("t1:exp", sig), true);
});
