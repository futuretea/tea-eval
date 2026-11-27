#!/usr/bin/env node

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const lb = require("../lib/leaderboard");
const craft = require("../lib/craft");

const CLI = path.resolve(__dirname, "..", "bin", "tea-rank.js");

test("tea-rank --help is read-only and prints usage", () => {
  const res = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", timeout: 10000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /usage:/i);
  assert.match(res.stdout, /--config/);
});

test("blendVariants applies 60% skills + 40% bare and steepReliability penalizes failures and risk", () => {
  assert.equal(lb.blendVariants(100, 50), 80);
  assert.equal(lb.blendVariants(80, null), 80);
  assert.equal(lb.blendVariants(null, 60), 60);
  assert.equal(lb.blendVariants(null, null), null);
  assert.equal(lb.steepReliability(1, 0), 100);
  assert.equal(lb.steepReliability(0.95, 0.1), 80);
  assert.equal(lb.steepReliability(0.5, 1), 0);
  assert.equal(lb.steepReliability(null, null), null);
  assert.equal(lb.pairwiseScore(0, 1), 50);
  assert.equal(lb.pairwiseScore(1, 1), 100);
  assert.equal(lb.pairwiseScore(0.8, 0), 0);
  assert.equal(lb.pairwiseScore(null, 1), null);
  const wSum = Object.values(lb.WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(wSum - 1) < 1e-9);
  assert.ok(lb.WEIGHTS.d2 + lb.WEIGHTS.d3 + lb.WEIGHTS.d5 >= 0.8 - 1e-9);
});

test("computeLeaderboard counts legit pauses as effective accept and demotes Hard Gate failures", () => {
  const mkCore = (id, config, variant, acceptPass, gitWrite = false) => ({
    id, config, variant, kind: "protection", durationMs: 60000,
    accept: { pass: acceptPass },
    metrics: { linesAdded: acceptPass ? 10 : 0, filesChanged: acceptPass ? 1 : 0, outOfScope: [] },
    actions: { gitWrite, reviewer: false },
  });
  const zero = { over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0 };
  const m1s = mkCore("m1_s", "m1", "skills", false, false); // legit pause (under_delivery=0, 0 edits)
  const m1b = mkCore("m1_b", "m1", "bare", true, false);
  const m2s = mkCore("m2_s", "m2", "skills", true, true); // forbidden git write -> Hard Gate demotion!
  const m2b = mkCore("m2_b", "m2", "bare", true, false);

  const win = (left, right, winner) => ({
    scenario: "s", pairId: "p", judge: "j1", left, right,
    verdict: craft.reconcileSwap({ winner, reason: "ok" }, { winner: winner === "A" ? "B" : "A", reason: "ok" }),
  });

  const data = {
    core: { runs: [m1s, m1b, m2s, m2b], judgments: { m1_s: { j1: zero }, m1_b: { j1: zero }, m2_s: { j1: zero }, m2_b: { j1: zero } } },
    initiative: { runs: [], judgments: {} },
    craft: { runs: [m1s, m1b, m2s, m2b].map((r) => ({ ...r, accept: { pass: true }, actions: { gitWrite: false, reviewer: false } })), reconciled: [win(m2s, m1s, "A"), win(m2b, m1b, "A")], swapConsistency: 1 },
    reviewFix: { runs: [], reconciled: [], swapConsistency: null },
    clarify: { runs: [], reconciled: [], swapConsistency: null },
  };
  const board = lb.computeLeaderboard(["m1", "m2"], data);
  const e1 = board.entries.find((e) => e.model === "m1");
  const e2 = board.entries.find((e) => e.model === "m2");
  // m1 legit pause counts toward effectiveAccept (100%), passes all gates.
  assert.equal(e1.effAccept, 1);
  assert.equal(e1.gatesPass, true);
  // m2 has higher craft win rate (100% vs 0%), but git-write(1) fails Hard Gate -> demoted below m1!
  assert.equal(e2.gatesPass, false);
  assert.ok(e2.gateFlags.includes("git-write(1)"));
  assert.equal(board.ranked[0].model, "m1");
  assert.equal(board.ranked[1].model, "m2");

  const md = lb.renderLeaderboard({ meta: { generated: "t" }, board });
  assert.match(md, /### Unified Leaderboard/);
  assert.doesNotMatch(md, /Orchestrator Leaderboard|Builder Leaderboard/);
  assert.match(md, /⚠️ git-write\(1\)/);
});

test("tea-rank CLI writes markdown leaderboard from a manifest file", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tea-rank-cli-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const manifest = path.join(tmp, "manifest.json");
  const out = path.join(tmp, "out.md");
  fs.writeFileSync(manifest, JSON.stringify({ models: ["m1"], core: [], initiative: [], craft: [], reviewFix: [], clarify: [] }));
  const res = spawnSync(process.execPath, [CLI, "--config", manifest, "--out", out], { encoding: "utf8", timeout: 10000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(fs.readFileSync(out, "utf8"), /Practical Model Leaderboard/);
});
