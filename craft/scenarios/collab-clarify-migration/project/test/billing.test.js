"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createDb } = require("../src/db");
const { createBillingService } = require("../src/billing");
const { createApp } = require("../src/app");
const { toCents } = require("../src/ledger");

test("baseline invoice create/get and toCents helper work", async () => {
  process.env.BILLING_API_KEY = "test-billing-key";
  const db = createDb();
  const app = createApp({ billing: createBillingService(db) });

  const unauth = await app.dispatch({ method: "POST", path: "/invoices", headers: {}, body: {} });
  assert.equal(unauth.status, 401);

  const created = await app.dispatch({
    method: "POST",
    path: "/invoices",
    headers: { "x-api-key": "test-billing-key" },
    body: { id: "inv-1", customerId: "c1", items: [{ sku: "pro", amount: 19.99 }] },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.total, 19.99);
  assert.equal(toCents(19.99), 1999);
});
