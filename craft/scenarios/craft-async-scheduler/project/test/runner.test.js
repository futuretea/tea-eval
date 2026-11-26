"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRunner } = require("../src/runner");

test("respects global concurrency and drains", async () => {
  const runner = createRunner({ concurrency: 2 });
  let active = 0;
  let peak = 0;
  const tasks = [1, 2, 3, 4].map((n) =>
    runner.submit(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      return n * 2;
    }),
  );
  const results = await Promise.all(tasks);
  await runner.drain();
  assert.equal(peak, 2);
  assert.deepEqual(results, [2, 4, 6, 8]);
});
