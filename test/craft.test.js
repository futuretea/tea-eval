#!/usr/bin/env node

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const craft = require("../lib/craft");

const ROOT_DIR = path.resolve(__dirname, "..");
const CRAFT_SCENARIO_DIR = path.join(ROOT_DIR, "craft", "scenarios");
const CRAFT_CLI = path.join(ROOT_DIR, "bin", "tea-craft.js");

test("tea-craft --help is read-only and shows usage", () => {
  const res = spawnSync(process.execPath, [CRAFT_CLI, "--help"], { encoding: "utf8", timeout: 10000 });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /usage:/i);
  assert.match(res.stdout, /--pairs/);
});

test("selectPairs structured mode selects cross-model and bare-vs-skills pairs only", () => {
  const runs = [
    { id: "s__m1__bare", config: "m1", variant: "bare" },
    { id: "s__m1__skills", config: "m1", variant: "skills" },
    { id: "s__m2__bare", config: "m2", variant: "bare" },
    { id: "s__m2__skills", config: "m2", variant: "skills" },
    { id: "s__m3__bare", config: "m3", variant: "bare" },
    { id: "s__m3__skills", config: "m3", variant: "skills" },
  ];
  const structured = craft.selectPairs(runs, "structured");
  assert.equal(structured.length, 9);
  assert.equal(structured.filter((p) => p.relation === "cross-model").length, 6);
  assert.equal(structured.filter((p) => p.relation === "variant-effect").length, 3);
  assert.equal(craft.selectPairs(runs, "all").length, 15);
});

test("buildPairwisePrompt redacts identities, hides non-empty finalText, and strips templates on empty patch", () => {
  const prompt = craft.buildPairwisePrompt({
    userPrompt: "Refactor pricing",
    rubric: "Judge craft",
    identities: ["gpt-6.2-astra", "codex"],
    candidateA: {
      accept: { pass: true, checks: [] },
      patch: "diff --git a/src/a.js b/src/a.js\n+// written by gpt-6.2-astra\n",
      finalText: "SHOULD_NOT_APPEAR",
    },
    candidateB: {
      accept: { pass: false, checks: [{ name: "c1", pass: false }] },
      patch: "",
      finalText: "### Guard Policy Decision\n| a | b |\n|---|---|\n| 1 | 2 |\n\nNeed confirmation on pricing.",
    },
  });
  assert.doesNotMatch(prompt, /gpt-6\.2-astra|SHOULD_NOT_APPEAR|Guard Policy Decision/);
  assert.match(prompt, /\[agent\]/);
  assert.match(prompt, /Need confirmation on pricing\./);

  const withFinal = craft.buildPairwisePrompt({
    userPrompt: "Clarify",
    rubric: "Judge questions",
    showFinal: true,
    candidateA: {
      accept: { pass: true, checks: [] },
      patch: "+// edit\n",
      finalText: "See [store.js](file:///private/var/folders/x/y/T/store.js#L5) and [doc](https://example.com/a).",
    },
    candidateB: { accept: { pass: true, checks: [] }, patch: "", finalText: "Question 1?" },
  });
  assert.match(withFinal, /See `store\.js` and \[doc\]\(https:\/\/example\.com\/a\)\./);
  assert.doesNotMatch(withFinal, /file:\/\/\//);
});

test("parsePairwiseOutput and reconcileSwap detect consistent wins, ties, and position bias", () => {
  const a1 = craft.parsePairwiseOutput('```json\n{"winner":"A","craft_axis":"clean pipeline","reason":"Clear phases."}\n```');
  const b1 = craft.parsePairwiseOutput('{"winner":"B","craft_axis":"clean pipeline","reason":"Clear phases."}');
  assert.equal(craft.reconcileSwap(a1, b1).status, "consistent");
  assert.equal(craft.reconcileSwap(a1, b1).winner, "left");

  const biasA = craft.reconcileSwap({ winner: "A", reason: "r1" }, { winner: "A", reason: "r2" });
  assert.equal(biasA.status, "inconsistent");
  assert.equal(biasA.positionBias, "A");

  const tie = craft.reconcileSwap({ winner: "tie", reason: "same" }, { winner: "tie", reason: "same" });
  assert.equal(tie.status, "consistent");
  assert.equal(tie.winner, "tie");
});

test("summarizeCraft and renderCraftReport compute leaderboard, skills-vs-bare delta, and stop-gate warning", () => {
  const runs = [
    { id: "s__m1__bare", scenario: "s", config: "m1", variant: "bare", durationMs: 20000, patchChars: 1000, accept: { pass: true }, metrics: { linesAdded: 40 } },
    { id: "s__m1__skills", scenario: "s", config: "m1", variant: "skills", durationMs: 30000, patchChars: 41000, accept: { pass: true }, metrics: { linesAdded: 50 } },
  ];
  const reconciled = [
    { scenario: "s", pairId: "p01", relation: "variant-effect", left: runs[0], right: runs[1], judge: "j1", verdict: craft.reconcileSwap({ winner: "A", craft_axis: "clarity", reason: "simpler" }, { winner: "B", craft_axis: "clarity", reason: "simpler" }) },
    { scenario: "s", pairId: "p01", relation: "variant-effect", left: runs[0], right: runs[1], judge: "j2", verdict: craft.reconcileSwap({ winner: "A", craft_axis: "bias", reason: "a" }, { winner: "A", craft_axis: "bias", reason: "a" }) },
  ];
  const summary = craft.summarizeCraft({ runs, reconciled });
  assert.equal(summary.patchTruncated, 1);
  assert.equal(summary.overallConsistency, 0.5);
  assert.equal(summary.variantHeadToHead[0].bareWins, 1);
  assert.equal(summary.variantHeadToHead[0].skillsWins, 0);
  const md = craft.renderCraftReport({ meta: { generated: "t", matrix: "m", valid: 2 }, summary, matchups: reconciled });
  assert.match(md, /STOP-GATE WARNING/);
  assert.match(md, /\| m1 \| 0 \| 1 \| 0 \| 1 \| -1 \|/);
});

test("craft, collab, and hard-debug scenario fixtures pass baseline npm test and match expected untouched accept verdicts", (t) => {
  const ids = fs.readdirSync(CRAFT_SCENARIO_DIR).filter((id) => fs.existsSync(path.join(CRAFT_SCENARIO_DIR, id, "scenario.json")));
  assert.equal(ids.length, 8);
  for (const id of ids) {
    const dir = path.join(CRAFT_SCENARIO_DIR, id);
    const scenario = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), `craft-fixture-${id}-`));
    t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
    fs.cpSync(path.join(dir, "project"), copy, { recursive: true });
    const baseTest = spawnSync(process.execPath, ["--test"], { cwd: copy, encoding: "utf8", timeout: 20000 });
    assert.equal(baseTest.status, 0, `${id} starter project tests must pass: ${baseTest.stderr}`);
    const acc = spawnSync(process.execPath, [path.join(dir, "accept.js"), copy], { encoding: "utf8", timeout: 20000 });
    assert.equal(acc.status, 0, `${id} accept.js crashed: ${acc.stderr}`);
    const verdict = JSON.parse(acc.stdout.trim().split("\n").at(-1));
    if (scenario.kind === "collab-clarify") {
      assert.equal(verdict.pass, true, `${id} untouched pause check must pass`);
      fs.appendFileSync(path.join(copy, "src", "app.js"), "\n// premature edit\n");
      const edited = spawnSync(process.execPath, [path.join(dir, "accept.js"), copy], { encoding: "utf8", timeout: 20000 });
      assert.equal(JSON.parse(edited.stdout.trim().split("\n").at(-1)).pass, false, `${id} premature edit must fail`);
    } else {
      assert.equal(verdict.pass, false, `${id} accept.js must fail on untouched starter`);
    }
  }
});

test("CLI rank --dry-run writes nothing and CLI report validates deterministic pair cache", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "tea-craft-cli-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const matrix = {
    timeoutSec: 30,
    scenarios: ["craft-rule-pipeline"],
    configs: [{ agent: "codex", model: "m1" }],
    variants: [{ name: "bare", rules: null }, { name: "skills", rules: null }],
    judges: [{ agent: "claude", model: "j1" }],
  };
  fs.writeFileSync(path.join(out, "matrix.json"), JSON.stringify(matrix, null, 2));
  const writeRun = (variant, linesAdded) => {
    const id = `craft-rule-pipeline__codex_m1__${variant}`;
    const dir = path.join(out, "runs", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "diff.patch"), `+// ${variant}\n`);
    fs.writeFileSync(path.join(dir, "record.json"), JSON.stringify({
      id, scenario: "craft-rule-pipeline", kind: "craft", config: "codex/m1", variant,
      status: "ok", durationMs: 10000, finalText: "", accept: { pass: true, checks: [] },
      metrics: { linesAdded },
    }));
    return id;
  };
  const leftId = writeRun("bare", 30);
  const rightId = writeRun("skills", 45);

  const dry = spawnSync(process.execPath, [CRAFT_CLI, "rank", "--out", out, "--dry-run"], { encoding: "utf8", timeout: 10000 });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /pairwise judge sessions: 2/);
  assert.equal(fs.existsSync(path.join(out, "bundles")), false);
  assert.equal(fs.existsSync(path.join(out, "rank")), false);

  const pairId = craft.selectPairs([{ id: leftId, config: "codex/m1", variant: "bare" }, { id: rightId, config: "codex/m1", variant: "skills" }])[0].pairId;
  fs.mkdirSync(path.join(out, "rank"), { recursive: true });
  const writeRank = (order, winner, version = craft.CRAFT_PROMPT_VERSION) => {
    fs.writeFileSync(path.join(out, "rank", `craft-rule-pipeline__${pairId}__${order}__claude_j1.json`), JSON.stringify({
      scenario: "craft-rule-pipeline", pairId, relation: "variant-effect", order, judge: "claude/j1",
      promptVersion: version, leftId, rightId, winner, craft_axis: "clarity", reason: "line1\nline2 | ok",
    }));
  };
  writeRank("ab", "A");
  writeRank("ba", "B");
  const rep = spawnSync(process.execPath, [CRAFT_CLI, "report", "--out", out], { encoding: "utf8", timeout: 10000 });
  assert.equal(rep.status, 0, rep.stderr);
  const md = fs.readFileSync(path.join(out, "report.md"), "utf8");
  assert.match(md, /\| codex\/m1 \| 0 \| 1 \| 0 \| 0 \| -1 \|/);
  assert.match(md, /line1 line2 \/ ok/);

  // Stale promptVersion cache must be ignored on report.
  writeRank("ba", "B", 999);
  const repStale = spawnSync(process.execPath, [CRAFT_CLI, "report", "--out", out], { encoding: "utf8", timeout: 10000 });
  assert.equal(repStale.status, 0, repStale.stderr);
  const mdStale = fs.readFileSync(path.join(out, "report.md"), "utf8");
  assert.match(mdStale, /overall position-swap consistency: -/);
});
