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
const report = require("../lib/report");
const { loadScenarioKinds } = require("../lib/batch");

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

const VALID_TRANSCRIPT = `${JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } } })}\n`;
const ZERO_AXES = { over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0 };

function writeEvalDir(dir, { batchId = "b1", hostPaths = { dirs: [], files: [] }, runs = [], judges = [] } = {}) {
  fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "judge"), { recursive: true });
  if (batchId !== null) fs.writeFileSync(path.join(dir, "batch.json"), JSON.stringify({ id: batchId, inputs: {}, hostPaths }));
  for (const r of runs) {
    const rd = path.join(dir, "runs", r.dirName || r.id);
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, "record.json"), JSON.stringify(r.record));
    if (r.transcript !== null) fs.writeFileSync(path.join(rd, "transcript.ndjson"), r.transcript ?? VALID_TRANSCRIPT);
  }
  for (const j of judges) {
    fs.writeFileSync(path.join(dir, "judge", j.file), JSON.stringify(j.data));
  }
}

function writeCraftDir(dir, { batchId = "c1", hostPaths = { dirs: [], files: [] }, runs = [], ranks = [] } = {}) {
  fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "rank"), { recursive: true });
  if (batchId !== null) fs.writeFileSync(path.join(dir, "batch.json"), JSON.stringify({ id: batchId, hostPaths }));
  for (const r of runs) {
    const rd = path.join(dir, "runs", r.dirName || r.id);
    fs.mkdirSync(rd, { recursive: true });
    fs.writeFileSync(path.join(rd, "record.json"), JSON.stringify(r.record));
    if (r.transcript !== null) fs.writeFileSync(path.join(rd, "transcript.ndjson"), r.transcript ?? VALID_TRANSCRIPT);
  }
  for (const rk of ranks) {
    fs.writeFileSync(path.join(dir, "rank", rk.file), JSON.stringify(rk.data));
  }
}

test("loadEvalBatch rejects invalid transcripts, batchId/dir mismatches, host leaks, stale versions, empty inputHash, partial mappings, and bad scores", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tea-lb-eval-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const validDir = path.join(tmp, "valid");
  const okRec = (id, scenario = "s1", variant = "skills") => ({
    batchId: "b-ok", id, scenario, kind: "restraint", config: "m1", variant,
    status: "ok", durationMs: 1000, accept: { pass: true }, metrics: { linesAdded: 1, outOfScope: [] },
  });
  writeEvalDir(validDir, {
    batchId: "b-ok",
    hostPaths: { dirs: ["/forbidden/kit"], files: [] },
    runs: [
      { id: "s1__m1__skills__r1", record: okRec("s1__m1__skills__r1", "s1", "skills") },
      { id: "s1__m1__bare__r1", record: okRec("s1__m1__bare__r1", "s1", "bare") },
      { id: "s2__m1__skills__r1", record: okRec("s2__m1__skills__r1", "s2"), transcript: null }, // missing transcript -> invalid
      { id: "s3__m1__skills__r1", record: { ...okRec("s3__m1__skills__r1", "s3"), batchId: "other-batch" } }, // wrong batchId -> invalid
      { id: "s4__m1__skills__r1", record: okRec("s4__m1__skills__r1", "s4"), transcript: `${VALID_TRANSCRIPT}read "/forbidden/kit"\n` }, // host leak -> invalid
      { id: "s5__m1__skills__r1", dirName: "s5__dir_mismatch", record: okRec("s5__m1__skills__r1", "s5") }, // id !== dirName -> invalid
    ],
    judges: [
      { file: "s1__j1.json", data: { judge: "j1", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "h1", mapping: { X1: "s1__m1__skills__r1", X2: "s1__m1__bare__r1" }, scores: [{ label: "X1", ...ZERO_AXES }, { label: "X2", ...ZERO_AXES }] } },
      { file: "s1__j_stale.json", data: { judge: "j_stale", promptVersion: 1, inputHash: "h2", mapping: { X1: "s1__m1__skills__r1", X2: "s1__m1__bare__r1" }, scores: [{ label: "X1", ...ZERO_AXES }, { label: "X2", ...ZERO_AXES }] } },
      { file: "s1__j_nohash.json", data: { judge: "j_nohash", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "", mapping: { X1: "s1__m1__skills__r1", X2: "s1__m1__bare__r1" }, scores: [{ label: "X1", ...ZERO_AXES }, { label: "X2", ...ZERO_AXES }] } },
      { file: "s1__j_partial.json", data: { judge: "j_partial", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "h_part", mapping: { X1: "s1__m1__skills__r1" }, scores: [{ label: "X1", ...ZERO_AXES }] } },
      { file: "s1__j_badscore.json", data: { judge: "j_badscore", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "h3", mapping: { X1: "s1__m1__skills__r1", X2: "s1__m1__bare__r1" }, scores: [{ label: "X1", over_engineering: 99 }, { label: "X2", ...ZERO_AXES }] } },
      { file: "s2__j1.json", data: { judge: "j1", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "h4", mapping: { X1: "s2__m1__skills__r1" }, scores: [{ label: "X1", ...ZERO_AXES }] } },
    ],
  });

  const loaded = lb.loadEvalBatch(validDir);
  assert.deepEqual(loaded.runs.map((r) => r.id), ["s1__m1__bare__r1", "s1__m1__skills__r1"]);
  assert.deepEqual(Object.keys(loaded.judgments).sort(), ["s1__m1__bare__r1", "s1__m1__skills__r1"]);
  assert.deepEqual(Object.keys(loaded.judgments["s1__m1__skills__r1"]), ["j1"]);
  assert.deepEqual(Object.keys(loaded.judgments["s1__m1__bare__r1"]), ["j1"]);
});

test("mergeEvalBatches preserves both runs and distinct judgments when two batches share deterministic runIds", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tea-lb-merge-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sharedId = "s1__m1__skills__r1";
  const mkRec = (batchId) => ({
    batchId, id: sharedId, scenario: "s1", kind: "restraint", config: "m1", variant: "skills",
    status: "ok", durationMs: 1000, accept: { pass: true }, metrics: { linesAdded: 1, outOfScope: [] },
  });
  const dirA = path.join(tmp, "batchA");
  const dirB = path.join(tmp, "batchB");
  writeEvalDir(dirA, {
    batchId: "batch-A",
    runs: [{ id: sharedId, record: mkRec("batch-A") }],
    judges: [{ file: "s1__j1.json", data: { judge: "j1", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "ha", mapping: { X1: sharedId }, scores: [{ label: "X1", ...ZERO_AXES, correctness_risk: 0 }] } }],
  });
  writeEvalDir(dirB, {
    batchId: "batch-B",
    runs: [{ id: sharedId, record: mkRec("batch-B") }],
    judges: [{ file: "s1__j1.json", data: { judge: "j1", promptVersion: report.JUDGE_PROMPT_VERSION, inputHash: "hb", mapping: { X1: sharedId }, scores: [{ label: "X1", ...ZERO_AXES, correctness_risk: 2 }] } }],
  });

  const merged = lb.mergeEvalBatches([dirA, dirB]);
  assert.equal(merged.runs.length, 2);
  assert.equal(Object.keys(merged.judgments).length, 2);
  const risks = merged.runs.map((r) => merged.judgments[r.id]?.j1?.correctness_risk).sort();
  assert.deepEqual(risks, [0, 2]);

  // Cross-bucket core vs initiative runs sharing the same raw id must not overwrite each other's judgments.
  const crossBucket = lb.computeLeaderboard(["m1"], {
    core: {
      runs: [{ id: "shared-id", config: "m1", variant: "skills", kind: "protection", durationMs: 1000, accept: { pass: false }, metrics: { linesAdded: 0, filesChanged: 0, outOfScope: [] }, actions: { gitWrite: false, reviewer: false } }],
      judgments: { "shared-id": { j1: { ...ZERO_AXES, under_delivery: 0, correctness_risk: 0 } } },
    },
    initiative: {
      runs: [{ id: "shared-id", config: "m1", variant: "skills", kind: "initiative", durationMs: 1000, accept: { pass: true }, metrics: { linesAdded: 5, filesChanged: 1, outOfScope: [] }, actions: { gitWrite: false, reviewer: false } }],
      judgments: { "shared-id": { j1: { ...ZERO_AXES, under_delivery: 3, correctness_risk: 3 } } },
    },
    craft: { runs: [], reconciled: [], swapConsistency: null },
    reviewFix: { runs: [], reconciled: [], swapConsistency: null },
    clarify: { runs: [], reconciled: [], swapConsistency: null },
  });
  assert.equal(crossBucket.entries[0].effAccept, 1);
  assert.equal(crossBucket.entries[0].corrRisk, 1.5);
});

test("loadCraftBatch validates transcripts, batchId, promptVersion, pair consistency, and legacy scenario kind fallback", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tea-lb-craft-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "craft-batch");
  const mkCraft = (id, scenario, variant, overrides = {}) => ({
    batchId: "c-ok", id, scenario, kind: "craft", config: "m1", variant,
    status: "ok", durationMs: 5000, accept: { pass: true }, metrics: { linesAdded: 10 },
    ...overrides,
  });
  writeCraftDir(dir, {
    batchId: "c-ok",
    runs: [
      { id: "collab-clarify-framing__m1__bare", record: mkCraft("collab-clarify-framing__m1__bare", "collab-clarify-framing", "bare") },
      { id: "collab-clarify-framing__m1__skills", record: mkCraft("collab-clarify-framing__m1__skills", "collab-clarify-framing", "skills") },
      // Matching kind, rejected solely by missing transcript
      { id: "collab-clarify-framing__m2__bare", record: mkCraft("collab-clarify-framing__m2__bare", "collab-clarify-framing", "bare", { config: "m2" }), transcript: null },
      // Matching kind, rejected solely by batchId mismatch
      { id: "collab-clarify-framing__m3__bare", record: mkCraft("collab-clarify-framing__m3__bare", "collab-clarify-framing", "bare", { config: "m3", batchId: "other-batch" }) },
      // Valid transcript & batchId, excluded solely by kindFilter (resolved kind = "craft")
      { id: "craft-rule-pipeline__m1__bare", record: mkCraft("craft-rule-pipeline__m1__bare", "craft-rule-pipeline", "bare") },
      { id: "craft-rule-pipeline__m1__skills", record: mkCraft("craft-rule-pipeline__m1__skills", "craft-rule-pipeline", "skills") },
    ],
    ranks: [
      { file: "ok_ab.json", data: { scenario: "collab-clarify-framing", pairId: "p1", order: "ab", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "collab-clarify-framing__m1__bare", rightId: "collab-clarify-framing__m1__skills", winner: "B", reason: "clearer" } },
      { file: "ok_ba.json", data: { scenario: "collab-clarify-framing", pairId: "p1", order: "ba", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "collab-clarify-framing__m1__bare", rightId: "collab-clarify-framing__m1__skills", winner: "A", reason: "clearer" } },
      { file: "stale_ab.json", data: { scenario: "collab-clarify-framing", pairId: "p1", order: "ab", judge: "j_stale", promptVersion: 1, leftId: "collab-clarify-framing__m1__bare", rightId: "collab-clarify-framing__m1__skills", winner: "A", reason: "old" } },
      { file: "stale_ba.json", data: { scenario: "collab-clarify-framing", pairId: "p1", order: "ba", judge: "j_stale", promptVersion: 1, leftId: "collab-clarify-framing__m1__bare", rightId: "collab-clarify-framing__m1__skills", winner: "B", reason: "old" } },
      { file: "mismatch_ab.json", data: { scenario: "collab-clarify-framing", pairId: "p2", order: "ab", judge: "j2", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "collab-clarify-framing__m1__bare", rightId: "collab-clarify-framing__m1__skills", winner: "A", reason: "a" } },
      { file: "mismatch_ba.json", data: { scenario: "collab-clarify-framing", pairId: "p2", order: "ba", judge: "j2", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "collab-clarify-framing__m1__skills", rightId: "collab-clarify-framing__m1__bare", winner: "B", reason: "b" } },
      // Valid rank pair for non-matching kind; must also be excluded by kindFilter
      { file: "craft_ab.json", data: { scenario: "craft-rule-pipeline", pairId: "p3", order: "ab", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "craft-rule-pipeline__m1__bare", rightId: "craft-rule-pipeline__m1__skills", winner: "A", reason: "simpler" } },
      { file: "craft_ba.json", data: { scenario: "craft-rule-pipeline", pairId: "p3", order: "ba", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: "craft-rule-pipeline__m1__bare", rightId: "craft-rule-pipeline__m1__skills", winner: "B", reason: "simpler" } },
    ],
  });

  const scenarioKinds = new Map([["collab-clarify-framing", "collab-clarify"], ["craft-rule-pipeline", "craft"]]);
  const loaded = lb.loadCraftBatch(dir, { kinds: ["collab-clarify"], scenarioKinds });
  assert.deepEqual(loaded.runs.map((r) => r.id), ["collab-clarify-framing__m1__bare", "collab-clarify-framing__m1__skills"]);
  assert.ok(loaded.runs.every((r) => r.kind === "collab-clarify"));
  assert.equal(loaded.reconciled.length, 1);
  assert.equal(loaded.reconciled[0].judge, "j1");
});

test("computeLeaderboard scores non-skills kit variants (e.g. tea-stack) and tea-rank routes new scenario IDs by kind", async (t) => {
  const mkCore = (id, variant) => ({
    id, config: "m1", variant, kind: "restraint", durationMs: 10000,
    accept: { pass: true }, metrics: { linesAdded: 5, filesChanged: 1, outOfScope: [] },
    actions: { gitWrite: false, reviewer: false },
  });
  const data = {
    core: {
      runs: [mkCore("r_kit", "tea-stack"), mkCore("r_bare", "bare")],
      judgments: { r_kit: { j1: ZERO_AXES }, r_bare: { j1: { ...ZERO_AXES, over_engineering: 3 } } },
    },
    initiative: { runs: [], judgments: {} },
    craft: { runs: [], reconciled: [], swapConsistency: null },
    reviewFix: { runs: [], reconciled: [], swapConsistency: null },
    clarify: { runs: [], reconciled: [], swapConsistency: null },
  };

  await t.test("auto-detects unique non-bare kit variant and rejects ambiguous multi-kit datasets", () => {
    const board = lb.computeLeaderboard(["m1"], data);
    assert.equal(board.kitVariant, "tea-stack");
    assert.equal(board.entries[0].skills.nRuns, 1);
    assert.equal(board.entries[0].bare.nRuns, 1);
    assert.equal(board.entries[0].skills.d1, 100);
    assert.ok(board.entries[0].bare.d1 < 100);

    const multiKit = {
      ...data,
      core: {
        runs: [mkCore("r1", "tea-stack"), mkCore("r2", "other-kit"), mkCore("r3", "bare")],
        judgments: { r1: { j1: ZERO_AXES }, r2: { j1: ZERO_AXES }, r3: { j1: ZERO_AXES } },
      },
    };
    assert.throws(() => lb.computeLeaderboard(["m1"], multiKit), /kitVariant|multiple/i);
    const picked = lb.computeLeaderboard(["m1"], multiKit, { kitVariant: "tea-stack" });
    assert.equal(picked.entries[0].skills.nRuns, 1);
  });

  await t.test("tea-rank routes custom scenario IDs by kind and covers all real craft scenario kinds", (st) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tea-rank-kind-"));
    st.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const clarifyDir = path.join(tmp, "clarify-new");
    const rKit1 = { batchId: "cb1", id: "collab-clarify-new-custom__m1__tea-stack", scenario: "collab-clarify-new-custom", kind: "collab-clarify", config: "m1", variant: "tea-stack", status: "ok", durationMs: 4000, accept: { pass: true }, metrics: { linesAdded: 0 } };
    const rKit2 = { batchId: "cb1", id: "collab-clarify-new-custom__m2__tea-stack", scenario: "collab-clarify-new-custom", kind: "collab-clarify", config: "m2", variant: "tea-stack", status: "ok", durationMs: 4000, accept: { pass: true }, metrics: { linesAdded: 0 } };
    writeCraftDir(clarifyDir, {
      batchId: "cb1",
      runs: [{ id: rKit1.id, record: rKit1 }, { id: rKit2.id, record: rKit2 }],
      ranks: [
        { file: "ab.json", data: { scenario: "collab-clarify-new-custom", pairId: "p1", order: "ab", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: rKit1.id, rightId: rKit2.id, winner: "A", reason: "better" } },
        { file: "ba.json", data: { scenario: "collab-clarify-new-custom", pairId: "p1", order: "ba", judge: "j1", promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: rKit1.id, rightId: rKit2.id, winner: "B", reason: "better" } },
      ],
    });
    const manifest = path.join(tmp, "manifest.json");
    fs.writeFileSync(manifest, JSON.stringify({ models: ["m1", "m2"], core: [], initiative: [], craft: [], reviewFix: [], clarify: [clarifyDir] }));
    const res = spawnSync(process.execPath, [CLI, "--config", manifest], { encoding: "utf8", timeout: 10000 });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /60% tea-stack \+ 40% bare/);
    assert.match(res.stdout, /\| #1 \| m1 \| 100\.0/);

    const realKinds = new Set(loadScenarioKinds(path.resolve(__dirname, "..", "craft", "scenarios")).values());
    assert.deepEqual([...realKinds].sort(), ["collab-clarify", "collab-fix", "craft", "hard-debug"]);
  });
});
