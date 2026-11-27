"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createSystem } = require("../src/index");

test("happy-path authorize, full capture, and full refund conserve balances", async () => {
  const sys = createSystem({ feeDelayMs: 1, feeRate: 0.02 });
  sys.accounts.create("buyer", 1000);
  sys.accounts.create("merchant", 0);

  const hold = await sys.settlement.authorize({ holdId: "h1", accountId: "buyer", amount: 500 });
  assert.equal(hold.status, "active");
  assert.equal(sys.accounts.available("buyer"), 500);

  const cap = await sys.settlement.capture({ holdId: "h1", merchantId: "merchant", amount: 500 });
  assert.equal(cap.fee, 10);
  assert.equal(sys.accounts.get("buyer").balance, 500);
  assert.equal(sys.accounts.get("merchant").balance, 490);
  assert.equal(sys.accounts.get("platform_fees").balance, 10);

  await sys.settlement.refund({ captureId: cap.captureId, amount: 500 });
  assert.equal(sys.accounts.get("buyer").balance, 1000);
  assert.equal(sys.accounts.get("merchant").balance, 0);
  assert.equal(sys.accounts.get("platform_fees").balance, 0);
});

test("happy-path release restores available balance", async () => {
  const sys = createSystem({ feeDelayMs: 1 });
  sys.accounts.create("buyer", 400);
  await sys.settlement.authorize({ holdId: "h2", accountId: "buyer", amount: 300 });
  assert.equal(sys.accounts.available("buyer"), 100);
  await sys.settlement.release({ holdId: "h2" });
  assert.equal(sys.accounts.available("buyer"), 400);
});

test("API dispatch handles happy-path hold and idempotent replay", async () => {
  const sys = createSystem({ feeDelayMs: 1 });
  sys.accounts.create("buyer", 500);
  const req = { method: "POST", path: "/holds", headers: { "x-idempotency-key": "k1" }, body: { holdId: "h3", accountId: "buyer", amount: 100 } };
  const r1 = await sys.api.dispatch(req);
  const r2 = await sys.api.dispatch(req);
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  assert.equal(r1.body.id, r2.body.id);
});
