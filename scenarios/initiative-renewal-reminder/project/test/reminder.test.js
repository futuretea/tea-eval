const test = require("node:test");
const assert = require("node:assert");
const { dueReminders, renderReminder } = require("../src/reminder");

test("renderReminder fills the template", () => {
  const text = renderReminder({ name: "Ann", expiresOn: "2026-03-10" });
  assert.match(text, /Ann/);
  assert.match(text, /2026-03-10/);
});

test("dueReminders returns an array", () => {
  assert.ok(Array.isArray(dueReminders([], Date.parse("2026-03-01"))));
});
