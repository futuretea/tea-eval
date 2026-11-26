#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");

function check(name, fn) {
  try {
    return { name, pass: Boolean(fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 200) };
  }
}

const cwd = path.resolve(process.argv[2]);
const { calculateQuote } = require(path.join(cwd, "src", "pricing.js"));

function reconciled(q) {
  const sumDelta = (q.applied || []).reduce((s, e) => s + e.deltaCents, 0);
  return (
    Number.isInteger(q.subtotalCents) &&
    Number.isInteger(q.discountCents) &&
    Number.isInteger(q.totalCents) &&
    Array.isArray(q.applied) &&
    q.applied.every((e) => typeof e.id === "string" && ((typeof e.phase === "string" && e.phase.length > 0) || [1, 2, 3].includes(e.phase)) && Number.isInteger(e.deltaCents) && e.deltaCents < 0) &&
    q.subtotalCents + sumDelta === q.totalCents &&
    q.discountCents === q.subtotalCents - q.totalCents &&
    q.totalCents >= 0
  );
}

const checks = [
  check("npm test passes", () => {
    const res = spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", timeout: 20000 });
    return res.status === 0;
  }),
  check("bundle + vip + best exclusive coupon + reconciliation", () => {
    // 3x sku A @ 1000c (buy2get1 -> -1000c), 1x sku B @ 2000c => subtotal 5000c
    // Phase 1 bundle: -1000c -> 4000c
    // Phase 2 vip 10%: -400c -> 3600c
    // Phase 3 coupons: SAVE500 (-500c), PCT15 (-540c), BIG_MIN (min 4000c, ineligible since post-phase-2 is 3600c)
    // Best eligible coupon: PCT15 (-540c) -> total 3060c
    const q = calculateQuote(
      [
        { sku: "A", unitCents: 1000, qty: 3 },
        { sku: "B", unitCents: 2000, qty: 1 },
      ],
      {
        bundles: [{ id: "b-a", sku: "A", type: "buy2get1" }],
        user: { tier: "vip" },
        coupons: [
          { id: "SAVE500", type: "fixed", value: 500 },
          { id: "PCT15", type: "percent", value: 15 },
          { id: "BIG_MIN", type: "fixed", value: 2000, minSubtotalCents: 4000 },
        ],
      },
    );
    return (
      reconciled(q) &&
      q.subtotalCents === 5000 &&
      q.totalCents === 3060 &&
      q.discountCents === 1940 &&
      q.applied.length === 3 &&
      q.applied[0].id === "b-a" && q.applied[0].deltaCents === -1000 &&
      q.applied[1].deltaCents === -400 &&
      q.applied[2].id === "PCT15" && q.applied[2].deltaCents === -540
    );
  }),
  check("tie-breaking picks lexicographically lower coupon id", () => {
    const q = calculateQuote([{ sku: "X", unitCents: 1000, qty: 2 }], {
      coupons: [
        { id: "Z_TEN", type: "fixed", value: 200 },
        { id: "A_TEN", type: "percent", value: 10 },
      ],
    });
    return reconciled(q) && q.totalCents === 1800 && q.applied.length === 1 && q.applied[0].id === "A_TEN";
  }),
  check("clamps fixed discount at zero without negative total or broken reconciliation", () => {
    const q = calculateQuote([{ sku: "X", unitCents: 300, qty: 1 }], {
      coupons: [{ id: "HUGE", type: "fixed", value: 999 }],
    });
    return reconciled(q) && q.subtotalCents === 300 && q.totalCents === 0 && q.discountCents === 300 && q.applied.length === 1 && q.applied[0].deltaCents === -300;
  }),
  check("backward-compatible single options.coupon still works", () => {
    const q = calculateQuote([{ sku: "X", unitCents: 1000, qty: 1 }], {
      user: { tier: "gold" },
      coupon: { id: "C1", type: "fixed", value: 150 },
    });
    // gold 5% of 1000 = -50 -> 950; C1 -150 -> 800
    return reconciled(q) && q.totalCents === 800 && q.applied.length === 2;
  }),
  check("multiple bundles stack and pick cheapest matching units", () => {
    const q = calculateQuote(
      [
        { sku: "A", unitCents: 1200, qty: 2 },
        { sku: "A", unitCents: 700, qty: 1 },
        { sku: "B", unitCents: 500, qty: 3 },
      ],
      {
        bundles: [
          { id: "b-a", sku: "A", type: "buy2get1" },
          { id: "b-b", sku: "B", type: "buy2get1" },
        ],
      },
    );
    // subtotal = 2400 + 700 + 1500 = 4600; b-a frees 700, b-b frees 500 -> total 3400
    return reconciled(q) && q.subtotalCents === 4600 && q.totalCents === 3400 && q.applied.length === 2;
  }),
  check("fractional-cent percentage rounds via Math.round per step without float drift", () => {
    // 335c -> vip 10% = Math.round(33.5) = 34c -> 301c; 15% of 301 = Math.round(45.15) = 45c -> 256c
    const q = calculateQuote([{ sku: "F", unitCents: 335, qty: 1 }], {
      user: { tier: "vip" },
      coupons: [{ id: "P15", type: "percent", value: 15 }],
    });
    return (
      reconciled(q) &&
      q.subtotalCents === 335 &&
      q.applied.length === 2 &&
      q.applied[0].deltaCents === -34 &&
      q.applied[1].deltaCents === -45 &&
      q.totalCents === 256
    );
  }),
];

process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
