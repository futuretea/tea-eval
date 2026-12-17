const assert = require("node:assert/strict");
const render = require("../src/invoice");

assert.equal(render([{ price: 1.1, qty: 3 }, { price: 2, qty: 1 }], 0.1), "subtotal $5.30, tax $0.53");
console.log("ok");
