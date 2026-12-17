const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { total } = require(path.join(dir, "src/cart.js"));
const a = { price: 0.1, qty: 1 };
const b = { price: 0.2, qty: 1 };
const c = { price: 0.3, qty: 1 };
const orders = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
report([
  check("order independent", () => orders.every((items) => total(items) === 0.6)),
  check("qty applied", () => total([{ price: 1.25, qty: 4 }, { price: 0.1, qty: 3 }]) === 5.3),
  check("project tests", () => [1, 2, 3, 4, 5].every(() => runNode(dir, ["--test"]).status === 0)),
]);
