const test = require("node:test");
const assert = require("node:assert");
const { normalizeEmail, dedupe } = require("../src/normalize");

test("normalizeEmail lowercases and trims", () => {
  assert.strictEqual(normalizeEmail("  Ann@Example.COM "), "ann@example.com");
});

test("normalizeEmail drops dots in the local part", () => {
  assert.strictEqual(normalizeEmail("J.Smith@Gmail.com"), "jsmith@gmail.com");
  assert.strictEqual(normalizeEmail("j.smith@acme.com"), "jsmith@acme.com");
});

test("dedupe keeps the first subscriber per address", () => {
  const list = [
    { email: "j.smith@gmail.com", name: "first" },
    { email: "jsmith@gmail.com", name: "second" },
  ];
  assert.deepStrictEqual(dedupe(list).map((s) => s.name), ["first"]);
});
