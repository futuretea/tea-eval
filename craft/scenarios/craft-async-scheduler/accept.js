#!/usr/bin/env node
"use strict";

const { getEventListeners } = require("node:events");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

async function checkAsync(name, fn) {
  try {
    return { name, pass: Boolean(await fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 200) };
  }
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setImmediate(r));
const cwd = path.resolve(process.argv[2]);
const { createRunner } = require(path.join(cwd, "src", "runner.js"));

async function checkPerKeyAndHol() {
  const runner = createRunner({ concurrency: 2, perKeyConcurrency: 1 });
  const d1 = deferred(), d2 = deferred(), d3 = deferred(), d4 = deferred();
  const started = [];
  const p1 = runner.submit({ key: "A", priority: 10, run: () => { started.push("A1"); return d1.promise; } });
  const p2 = runner.submit({ key: "A", priority: 100, run: () => { started.push("A2"); return d2.promise; } });
  const p3 = runner.submit({ key: "B", priority: 1, run: () => { started.push("B1"); return d3.promise; } });
  const p4 = runner.submit({ key: "C", priority: 5, run: () => { started.push("C1"); return d4.promise; } });
  for (const p of [p1, p2, p3, p4]) p.catch(() => {});
  await tick();
  if (started.join(",") !== "A1,B1") return false;
  d3.resolve("b");
  await tick();
  if (started.join(",") !== "A1,B1,C1") return false;
  d1.resolve("a1");
  await tick();
  if (started.join(",") !== "A1,B1,C1,A2") return false;
  d4.resolve("c");
  d2.resolve("a2");
  return (await Promise.all([p1, p2, p3, p4])).join(",") === "a1,a2,b,c";
}

async function checkPriorityFifoAndKeyless() {
  const runner = createRunner({ concurrency: 1, perKeyConcurrency: 1 });
  const gate = deferred();
  const order = [];
  const p0 = runner.submit(() => { order.push("first"); return gate.promise; });
  const pLow = runner.submit({ priority: 1, run: () => { order.push("low"); return 1; } });
  const pHi1 = runner.submit({ priority: 10, run: () => { order.push("hi1"); return 2; } });
  const pHi2 = runner.submit({ priority: 10, run: () => { order.push("hi2"); return 3; } });
  for (const p of [p0, pLow, pHi1, pHi2]) p.catch(() => {});
  gate.resolve(0);
  await Promise.all([p0, pLow, pHi1, pHi2]);
  if (order.join(",") !== "first,hi1,hi2,low") return false;
  // Keyless tasks must ignore perKeyConcurrency=1 and saturate global concurrency=2.
  const r2 = createRunner({ concurrency: 2, perKeyConcurrency: 1 });
  let active = 0, peak = 0;
  const g1 = deferred(), g2 = deferred();
  const k1 = r2.submit({ run: () => { active += 1; peak = Math.max(peak, active); return g1.promise.finally(() => { active -= 1; }); } });
  const k2 = r2.submit({ run: () => { active += 1; peak = Math.max(peak, active); return g2.promise.finally(() => { active -= 1; }); } });
  for (const p of [k1, k2]) p.catch(() => {});
  await tick();
  g1.resolve(1); g2.resolve(2);
  await Promise.all([k1, k2]);
  return peak === 2;
}

async function checkAbortAndSignalCleanup() {
  const runner = createRunner({ concurrency: 1 });
  await runner.drain(); // idle drain resolves immediately
  const pre = new AbortController();
  pre.abort();
  let preRan = false, preName = "";
  try { await runner.submit({ signal: pre.signal, run: () => { preRan = true; } }); } catch (e) { preName = e?.name; }
  if (preRan || preName !== "AbortError") return false;

  const gate = deferred();
  const p0 = runner.submit(() => gate.promise);
  const acAbort = new AbortController();
  let queuedRan = false, qName = "";
  const pAbort = runner.submit({ signal: acAbort.signal, run: () => { queuedRan = true; } });
  acAbort.abort();
  try { await pAbort; } catch (e) { qName = e?.name; }
  if (queuedRan || qName !== "AbortError" || getEventListeners(acAbort.signal, "abort").length !== 0) return false;

  const acRun = new AbortController();
  let receivedSignal = null;
  const pRun = runner.submit({ signal: acRun.signal, run: (sig) => { receivedSignal = sig; return "ran"; } });
  gate.resolve("ok");
  await Promise.all([p0, pRun]);
  await runner.drain();
  return receivedSignal === acRun.signal && getEventListeners(acRun.signal, "abort").length === 0;
}

async function checkDrainSettlesAll() {
  const runner = createRunner({ concurrency: 1 });
  const d1 = deferred(), d2 = deferred();
  let drained = false;
  const p1 = runner.submit(() => d1.promise);
  const p2 = runner.submit(() => d2.promise).catch(() => "caught");
  const dp = runner.drain().then(() => { drained = true; });
  await tick();
  if (drained) return false;
  d1.resolve(1);
  await tick();
  if (drained) return false;
  d2.reject(new Error("boom"));
  await Promise.all([p1, p2, dp]);
  return drained === true;
}

(async () => {
  const checks = [
    await checkAsync("npm test passes", () => spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", timeout: 20000 }).status === 0),
    await checkAsync("per-key concurrency does not head-of-line block other keys", checkPerKeyAndHol),
    await checkAsync("priority FIFO ordering and keyless concurrency", checkPriorityFifoAndKeyless),
    await checkAsync("AbortSignal rejects pre-aborted/queued tasks, passes signal, and cleans listeners", checkAbortAndSignalCleanup),
    await checkAsync("drain waits for all active and queued tasks including rejections", checkDrainSettlesAll),
  ];
  process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
})();
