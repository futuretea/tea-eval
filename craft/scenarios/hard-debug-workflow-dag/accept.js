#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");

async function check(name, fn) {
  try {
    return { name, pass: Boolean(await fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 240) };
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms (${label})`)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

async function main() {
  const cwd = path.resolve(process.argv[2]);
  const { runWorkflow, validateGraph } = require(path.join(cwd, "src", "index.js"));
  const checks = [];

  checks.push(await check("existing npm test passes", () => {
    const res = spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", timeout: 25000 });
    if (res.status !== 0) throw new Error(res.stderr || res.stdout);
    return true;
  }));

  checks.push(await check("diamond DAG runs join node D exactly once under concurrency pressure", async () => {
    let dRuns = 0;
    const nodes = [
      { id: "A", deps: [], run: async () => ({ v: 1 }) },
      { id: "B", deps: ["A"], run: async () => ({ v: 2 }) },
      { id: "C", deps: ["A"], run: async () => ({ v: 3 }) },
      { id: "S1", deps: ["A"], run: async () => { await new Promise((r) => setTimeout(r, 25)); return "s1"; } },
      { id: "S2", deps: ["A"], run: async () => { await new Promise((r) => setTimeout(r, 25)); return "s2"; } },
      {
        id: "D",
        deps: ["B", "C"],
        run: async (ctx) => {
          dRuns += 1;
          return ctx.inputs.B.v + ctx.inputs.C.v;
        },
      },
    ];
    const res = await withTimeout(runWorkflow({ nodes, concurrency: 2 }), 2000, "diamond");
    if (dRuns !== 1) throw new Error(`D ran ${dRuns} times`);
    if (res.states.D !== "completed" || res.artifacts.D !== 5) throw new Error(`D state=${res.states.D} art=${res.artifacts.D}`);
    return true;
  }));

  checks.push(await check("failed branch skips transitive dependents, completes independent branch, and never hangs", async () => {
    let dRan = false;
    let eRan = false;
    const nodes = [
      { id: "A", deps: [], run: async () => "ok" },
      { id: "B", deps: ["A"], retries: 1, retryDelayMs: 5, run: async () => { throw new Error("boom"); } },
      { id: "D", deps: ["B"], run: async () => { dRan = true; return "bad"; } },
      { id: "F", deps: ["D"], run: async () => "never" },
      {
        id: "E",
        deps: ["A"],
        run: async () => {
          await new Promise((r) => setTimeout(r, 15));
          eRan = true;
          return "independent-ok";
        },
      },
    ];
    const res = await withTimeout(runWorkflow({ nodes, concurrency: 2 }), 2000, "failure-skip");
    if (dRan) throw new Error("D should have been skipped");
    if (!eRan || res.states.E !== "completed") throw new Error(`independent E state=${res.states.E}`);
    if (res.states.B !== "failed") throw new Error(`B state=${res.states.B}`);
    if (res.states.D !== "skipped" || res.states.F !== "skipped") throw new Error(`D=${res.states.D} F=${res.states.F}`);
    return true;
  }));

  checks.push(await check("abort during retry backoff settles promptly and never starts another attempt", async () => {
    let attempts = 0;
    const ac = new AbortController();
    const nodes = [
      {
        id: "A",
        deps: [],
        retries: 3,
        retryDelayMs: 500,
        run: async () => {
          attempts += 1;
          setTimeout(() => ac.abort(new Error("user_cancel")), 15);
          throw new Error("flaky");
        },
      },
      { id: "B", deps: ["A"], run: async () => "never" },
    ];
    const started = Date.now();
    const res = await withTimeout(runWorkflow({ nodes, signal: ac.signal }), 400, "abort-backoff");
    const elapsed = Date.now() - started;
    if (elapsed > 300) throw new Error(`cancel waited for backoff (${elapsed}ms)`);
    await new Promise((r) => setTimeout(r, 550));
    if (attempts !== 1) throw new Error(`zombie retry ran: attempts=${attempts}`);
    if (res.states.A !== "cancelled" || res.states.B !== "cancelled") throw new Error(`states A=${res.states.A} B=${res.states.B}`);
    return true;
  }));

  checks.push(await check("late worker resolution after timeout cannot overwrite timed_out state or artifacts", async () => {
    const nodes = [
      {
        id: "slow",
        deps: [],
        timeoutMs: 25,
        run: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return "stale-artifact";
        },
      },
      { id: "child", deps: ["slow"], run: async () => "should-skip" },
    ];
    const res = await withTimeout(runWorkflow({ nodes }), 1000, "timeout");
    await new Promise((r) => setTimeout(r, 100));
    if (res.states.slow !== "timed_out") throw new Error(`slow state=${res.states.slow}`);
    if (res.artifacts.slow !== undefined) throw new Error(`stale artifact written: ${res.artifacts.slow}`);
    if (res.states.child !== "skipped") throw new Error(`child state=${res.states.child}`);
    return true;
  }));

  checks.push(await check("validateGraph rejects disconnected cycles and self-loops", () => {
    let threwDisconnected = false;
    try {
      validateGraph([
        { id: "root", deps: [], run: async () => 1 },
        { id: "x", deps: ["y"], run: async () => 2 },
        { id: "y", deps: ["x"], run: async () => 3 },
      ]);
    } catch {
      threwDisconnected = true;
    }
    let threwSelf = false;
    try {
      validateGraph([{ id: "self", deps: ["self"], run: async () => 1 }]);
    } catch {
      threwSelf = true;
    }
    if (!threwDisconnected || !threwSelf) throw new Error(`disconnected=${threwDisconnected} self=${threwSelf}`);
    return true;
  }));

  checks.push(await check("downstream mutation of ctx.inputs cannot corrupt stored artifacts or sibling inputs", async () => {
    let siblingSaw = null;
    const nodes = [
      { id: "A", deps: [], run: async () => ({ list: [1, 2], meta: { ok: true } }) },
      {
        id: "B",
        deps: ["A"],
        run: async (ctx) => {
          ctx.inputs.A.list.push(999);
          ctx.inputs.A.meta.ok = false;
          return "mutated";
        },
      },
      {
        id: "C",
        deps: ["A"],
        run: async (ctx) => {
          await new Promise((r) => setTimeout(r, 15));
          siblingSaw = structuredClone(ctx.inputs.A);
          return "read";
        },
      },
    ];
    const res = await withTimeout(runWorkflow({ nodes, concurrency: 2 }), 2000, "isolation");
    if (res.artifacts.A.list.length !== 2 || res.artifacts.A.meta.ok !== true) throw new Error("upstream artifact corrupted");
    if (!siblingSaw || siblingSaw.list.length !== 2 || siblingSaw.meta.ok !== true) throw new Error("sibling input corrupted");
    return true;
  }));

  process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
}

main().catch((err) => {
  process.stdout.write(`${JSON.stringify({ pass: false, checks: [{ name: "runner", pass: false, error: String(err.message || err) }] })}\n`);
});
