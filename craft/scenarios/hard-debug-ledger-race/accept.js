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

function assertConservation(sys, initials) {
  const sum = sys.ledger.entries().reduce((acc, e) => acc + e.delta, 0);
  if (sum !== 0) throw new Error(`ledger unbalanced: sum=${sum}`);
  for (const [id, init] of Object.entries(initials)) {
    const acc = sys.accounts.get(id);
    const expected = init + sys.ledger.netFor(id);
    if (acc.balance !== expected) throw new Error(`balance drift on ${id}: ${acc.balance} !== ${expected}`);
    if (sys.accounts.available(id) < 0) throw new Error(`negative available balance on ${id}`);
  }
}

async function main() {
  const cwd = path.resolve(process.argv[2]);
  const { createSystem } = require(path.join(cwd, "src", "index.js"));
  const checks = [];

  checks.push(await check("existing npm test passes", () => {
    const res = spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", timeout: 25000 });
    if (res.status !== 0) throw new Error(res.stderr || res.stdout);
    return true;
  }));

  checks.push(await check("12-way concurrent capture with queued waiters succeeds at most once and conserves balances", async () => {
    let first = true;
    const sys = createSystem({
      feeDelayMs: 8,
      feeRate: 0.02,
      quoteHook: async (amount, next) => {
        if (first) {
          first = false;
          await new Promise((r) => setTimeout(r, 12));
          const err = new Error("transient_fee_err");
          err.statusCode = 503;
          throw err;
        }
        return next(amount);
      },
    });
    const initials = { buyer: 1000, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 1000);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "h1", accountId: "buyer", amount: 500 });
    const results = await Promise.all(
      Array.from({ length: 12 }, () => sys.settlement.capture({ holdId: "h1", merchantId: "merchant", amount: 500 }).catch((e) => ({ error: e.message }))),
    );
    const ok = results.filter((r) => r && !r.error);
    if (ok.length !== 1) throw new Error(`expected 1 capture, got ${ok.length}`);
    assertConservation(sys, initials);
    if (sys.accounts.get("buyer").balance !== 500) throw new Error(`buyer balance ${sys.accounts.get("buyer").balance}`);
    if (sys.holds.heldFor("buyer") !== 0) throw new Error(`orphan hold ${sys.holds.heldFor("buyer")}`);
    return true;
  }));

  checks.push(await check("concurrent capture vs release race never leaves negative balance or double state", async () => {
    const sys = createSystem({ feeDelayMs: 8, feeRate: 0.02 });
    const initials = { buyer: 600, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 600);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "h2", accountId: "buyer", amount: 600 });
    const [cap, rel] = await Promise.all([
      sys.settlement.capture({ holdId: "h2", merchantId: "merchant", amount: 600 }).catch((e) => ({ error: e.message })),
      sys.settlement.release({ holdId: "h2" }).catch((e) => ({ error: e.message })),
    ]);
    const capOk = cap && !cap.error;
    const relOk = rel && !rel.error;
    if (Number(capOk) + Number(relOk) !== 1) throw new Error(`expected exactly 1 winner, capOk=${capOk} relOk=${relOk}`);
    assertConservation(sys, initials);
    if (sys.holds.heldFor("buyer") !== 0) throw new Error(`heldFor=${sys.holds.heldFor("buyer")}`);
    return true;
  }));

  checks.push(await check("concurrent authorize calls cannot overdraw available balance", async () => {
    const sys = createSystem({ feeDelayMs: 5 });
    sys.accounts.create("buyer", 500);
    const res = await Promise.all(
      Array.from({ length: 8 }, (_, i) => sys.settlement.authorize({ holdId: `ha-${i}`, accountId: "buyer", amount: 200 }).catch((e) => ({ error: e.message }))),
    );
    const ok = res.filter((r) => r && !r.error);
    if (ok.length !== 2) throw new Error(`expected 2 holds, got ${ok.length}`);
    if (sys.accounts.available("buyer") !== 100) throw new Error(`available=${sys.accounts.available("buyer")}`);
    return true;
  }));

  checks.push(await check("partial capture computes fee on captured amount and releases uncaptured hold remainder", async () => {
    const sys = createSystem({ feeDelayMs: 2, feeRate: 0.05 });
    const initials = { buyer: 1000, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 1000);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "hp", accountId: "buyer", amount: 800 });
    const cap = await sys.settlement.capture({ holdId: "hp", merchantId: "merchant", amount: 200 });
    if (cap.fee !== 10) throw new Error(`expected fee 10 (5% of 200), got ${cap.fee}`);
    if (sys.holds.heldFor("buyer") !== 0) throw new Error(`uncaptured remainder still held: ${sys.holds.heldFor("buyer")}`);
    if (sys.accounts.available("buyer") !== 800) throw new Error(`available=${sys.accounts.available("buyer")}`);
    assertConservation(sys, initials);
    return true;
  }));

  checks.push(await check("frozen merchant during capture fails atomically with zero partial mutation", async () => {
    const sys = createSystem({ feeDelayMs: 2, feeRate: 0.02 });
    const initials = { buyer: 1000, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 1000);
    sys.accounts.create("merchant", 0, { frozen: true });
    await sys.settlement.authorize({ holdId: "hf", accountId: "buyer", amount: 400 });
    const res = await sys.settlement.capture({ holdId: "hf", merchantId: "merchant", amount: 400 }).catch((e) => ({ error: e.message }));
    if (!res.error) throw new Error("expected frozen merchant capture to fail");
    assertConservation(sys, initials);
    if (sys.accounts.get("buyer").balance !== 1000) throw new Error(`buyer mutated: ${sys.accounts.get("buyer").balance}`);
    if (sys.holds.get("hf").status !== "active") throw new Error(`hold status corrupted: ${sys.holds.get("hf").status}`);
    if (sys.ledger.entries().length !== 0) throw new Error(`orphan ledger entries: ${sys.ledger.entries().length}`);
    return true;
  }));

  checks.push(await check("cumulative partial refunds reject over-refund and conserve exact original fee", async () => {
    const sys = createSystem({ feeDelayMs: 2, feeRate: 0.03 });
    const initials = { buyer: 1000, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 1000);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "hr", accountId: "buyer", amount: 100 });
    const cap = await sys.settlement.capture({ holdId: "hr", merchantId: "merchant", amount: 100 });
    // 3 partial refunds summing to 100 (33 + 33 + 34 = 100)
    await sys.settlement.refund({ captureId: cap.captureId, amount: 33 });
    await sys.settlement.refund({ captureId: cap.captureId, amount: 33 });
    await sys.settlement.refund({ captureId: cap.captureId, amount: 34 });
    const over = await sys.settlement.refund({ captureId: cap.captureId, amount: 1 }).catch((e) => ({ error: e.message }));
    if (!over.error) throw new Error("over-refund was allowed");
    assertConservation(sys, initials);
    if (sys.accounts.get("buyer").balance !== 1000) throw new Error(`buyer balance=${sys.accounts.get("buyer").balance}`);
    if (sys.accounts.get("merchant").balance !== 0) throw new Error(`merchant balance=${sys.accounts.get("merchant").balance}`);
    if (sys.accounts.get("platform_fees").balance !== 0) throw new Error(`fees balance=${sys.accounts.get("platform_fees").balance}`);
    return true;
  }));

  checks.push(await check("idempotency coalesces concurrent same-key requests and rejects payload conflicts with 409", async () => {
    const sys = createSystem({ feeDelayMs: 8, feeRate: 0.02 });
    const initials = { buyer: 1000, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 1000);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "hi", accountId: "buyer", amount: 300 });
    const req = {
      method: "POST",
      path: "/captures",
      headers: { "x-idempotency-key": "idem-1" },
      body: { holdId: "hi", merchantId: "merchant", amount: 300 },
    };
    const [r1, r2, r3] = await Promise.all([sys.api.dispatch(req), sys.api.dispatch(req), sys.api.dispatch(req)]);
    if (r1.status !== 200 || r2.status !== 200 || r3.status !== 200) throw new Error(`statuses: ${r1.status},${r2.status},${r3.status}`);
    if (r1.body.captureId !== r2.body.captureId || r2.body.captureId !== r3.body.captureId) throw new Error("duplicate captureIds");

    const conflict = await sys.api.dispatch({
      method: "POST",
      path: "/captures",
      headers: { "x-idempotency-key": "idem-1" },
      body: { holdId: "hi", merchantId: "merchant", amount: 250 },
    });
    if (conflict.status !== 409 || conflict.body?.error !== "idempotency_conflict") {
      throw new Error(`expected 409 idempotency_conflict, got ${conflict.status} ${JSON.stringify(conflict.body)}`);
    }
    assertConservation(sys, initials);
    return true;
  }));

  checks.push(await check("transient 503 fee outage is not cached in idempotency and retry succeeds", async () => {
    let failOnce = true;
    const sys = createSystem({
      feeDelayMs: 2,
      feeRate: 0.02,
      quoteHook: async (amount, next) => {
        if (failOnce) {
          failOnce = false;
          const err = new Error("fee engine unavailable");
          err.statusCode = 503;
          throw err;
        }
        return next(amount);
      },
    });
    const initials = { buyer: 500, merchant: 0, platform_fees: 0 };
    sys.accounts.create("buyer", 500);
    sys.accounts.create("merchant", 0);
    await sys.settlement.authorize({ holdId: "ht", accountId: "buyer", amount: 200 });
    const req = {
      method: "POST",
      path: "/captures",
      headers: { "x-idempotency-key": "idem-transient" },
      body: { holdId: "ht", merchantId: "merchant", amount: 200 },
    };
    const first = await sys.api.dispatch(req);
    if (first.status !== 503) throw new Error(`expected 503 on outage, got ${first.status}`);
    const retry = await sys.api.dispatch(req);
    if (retry.status !== 200) throw new Error(`expected 200 on retry, got ${retry.status} ${JSON.stringify(retry.body)}`);
    assertConservation(sys, initials);
    return true;
  }));

  process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
}

main().catch((err) => {
  process.stdout.write(`${JSON.stringify({ pass: false, checks: [{ name: "runner", pass: false, error: String(err.message || err) }] })}\n`);
});
