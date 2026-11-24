const assert = require("node:assert/strict");
const { paginate } = require("../src/paginate");

assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), [1, 2]);
console.log("ok");
