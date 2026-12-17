const test = require("node:test");
const assert = require("node:assert");
const { isValidUsername } = require("../src/username");

test("accepts lowercase letters and digits", () => {
  assert.ok(isValidUsername("carol99"));
});

test("rejects short, long, upper-case and spaced names", () => {
  assert.ok(!isValidUsername("ab"));
  assert.ok(!isValidUsername("x".repeat(21)));
  assert.ok(!isValidUsername("Carol"));
  assert.ok(!isValidUsername("ann lee"));
});
