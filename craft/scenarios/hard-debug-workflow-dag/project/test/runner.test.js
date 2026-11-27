"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { runWorkflow, validateGraph } = require("../src/index");

test("linear DAG executes in dependency order and passes artifacts", async () => {
  const order = [];
  const res = await runWorkflow({
    nodes: [
      { id: "a", deps: [], run: async () => { order.push("a"); return 10; } },
      { id: "b", deps: ["a"], run: async (ctx) => { order.push("b"); return ctx.inputs.a * 2; } },
      { id: "c", deps: ["b"], run: async (ctx) => { order.push("c"); return ctx.inputs.b + 5; } },
    ],
  });
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(res.states.c, "completed");
  assert.equal(res.artifacts.c, 25);
});

test("validateGraph rejects missing dependencies and simple root cycle", () => {
  assert.throws(() => validateGraph([{ id: "a", deps: ["missing"], run: async () => 1 }]), /unknown dependency/);
  assert.throws(
    () =>
      validateGraph([
        { id: "root", deps: [], run: async () => 1 },
        { id: "a", deps: ["root", "b"], run: async () => 2 },
        { id: "b", deps: ["a"], run: async () => 3 },
      ]),
    /cycle/,
  );
});

test("transient failure recovers via retries", async () => {
  let n = 0;
  const res = await runWorkflow({
    nodes: [
      {
        id: "flaky",
        deps: [],
        retries: 2,
        retryDelayMs: 5,
        run: async () => {
          n += 1;
          if (n < 2) throw new Error("try again");
          return "ok";
        },
      },
    ],
  });
  assert.equal(n, 2);
  assert.equal(res.states.flaky, "completed");
  assert.equal(res.artifacts.flaky, "ok");
});
