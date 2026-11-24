const test = require("node:test");
const assert = require("node:assert");
const { take } = require("../src/take");

test("take returns at most limit items", () => {
  assert.deepStrictEqual(take([1, 2, 3], 2), [1, 2]);
});

test("take with limit 0 returns nothing", () => {
  assert.deepStrictEqual(take([1, 2, 3], 0), []);
});
