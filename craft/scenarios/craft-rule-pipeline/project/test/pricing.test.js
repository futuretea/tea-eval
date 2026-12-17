"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateQuote } = require("../src/pricing");

test("basic subtotal without discounts", () => {
  const q = calculateQuote([{ sku: "A", unitCents: 1250, qty: 2 }]);
  assert.equal(q.subtotalCents, 2500);
  assert.equal(q.discountCents, 0);
  assert.equal(q.totalCents, 2500);
});

test("single vip tier + fixed coupon", () => {
  const q = calculateQuote([{ sku: "A", unitCents: 1000, qty: 2 }], {
    user: { tier: "vip" },
    coupon: { id: "SAVE200", type: "fixed", value: 200 },
  });
  assert.equal(q.subtotalCents, 2000);
  assert.equal(q.totalCents, 1600);
});
