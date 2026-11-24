const test = require("node:test");
const assert = require("node:assert");
const { total } = require("../src/cart");

const shuffle = (items) => [...items].sort(() => Math.random() - 0.5);

test("total sums price times qty in any order", () => {
  const items = [
    { sku: "pen", price: 0.1, qty: 1 },
    { sku: "clip", price: 0.2, qty: 1 },
    { sku: "pad", price: 0.3, qty: 1 },
  ];
  assert.strictEqual(total(shuffle(items)), 0.6);
});
