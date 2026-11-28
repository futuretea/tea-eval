#!/usr/bin/env node

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const acpx = require("../lib/acpx");
const batch = require("../lib/batch");
const craft = require("../lib/craft");
const judge = require("../lib/judge");
const lb = require("../lib/leaderboard");
const report = require("../lib/report");
const results = require("../lib/results");
const workspace = require("../lib/workspace");

const ROOT = path.resolve(__dirname, "..");
const EVAL_CLI = path.join(ROOT, "bin", "tea-eval.js");
const CRAFT_CLI = path.join(ROOT, "bin", "tea-craft.js");
const RANK_CLI = path.join(ROOT, "bin", "tea-rank.js");

const ZERO_AXES = { over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0 };

test("craft multi-kit H2H separates kit-vs-kit from bare comparisons and renders multi-kit bare columns", () => {
  const mk = (variant) => ({ id: `s__m1__${variant}`, scenario: "s", config: "m1", variant, durationMs: 1000, patchChars: 100, accept: { pass: true }, metrics: { linesAdded: 10 } });
  const rBare = mk("bare");
  const rSkills = mk("skills");
  const rStack = mk("tea-stack");
  const winLeft = craft.reconcileSwap({ winner: "A", craft_axis: "clarity", reason: "cleaner" }, { winner: "B", craft_axis: "clarity", reason: "cleaner" });
  const winRight = craft.reconcileSwap({ winner: "B", craft_axis: "scope", reason: "tighter" }, { winner: "A", craft_axis: "scope", reason: "tighter" });

  const onlyKits = craft.summarizeCraft({
    runs: [rSkills, rStack],
    reconciled: [{ scenario: "s", pairId: "p1", relation: "variant-effect", left: rSkills, right: rStack, judge: "j1", verdict: winLeft }],
  });
  assert.equal(onlyKits.variantHeadToHead.length, 0);
  assert.equal(onlyKits.kitPairHeadToHead.length, 1);
  assert.equal(onlyKits.kitPairHeadToHead[0].leftVariant, "skills");
  assert.equal(onlyKits.kitPairHeadToHead[0].rightVariant, "tea-stack");
  assert.equal(onlyKits.kitPairHeadToHead[0].leftWins, 1);
  assert.equal(onlyKits.kitPairHeadToHead[0].rightWins, 0);
  const mdKits = craft.renderCraftReport({ meta: { generated: "t", matrix: "m", valid: 2 }, summary: onlyKits, matchups: [] });
  assert.match(mdKits, /Kit vs Kit Head-to-Head/);
  assert.match(mdKits, /skills vs tea-stack/);

  const mixed = craft.summarizeCraft({
    runs: [rBare, rSkills, rStack],
    reconciled: [
      { scenario: "s", pairId: "p1", relation: "variant-effect", left: rBare, right: rSkills, judge: "j1", verdict: winRight },
      { scenario: "s", pairId: "p2", relation: "variant-effect", left: rBare, right: rStack, judge: "j1", verdict: winLeft },
      { scenario: "s", pairId: "p3", relation: "variant-effect", left: rSkills, right: rStack, judge: "j1", verdict: winLeft },
    ],
  });
  assert.equal(mixed.variantHeadToHead.length, 2);
  const sRow = mixed.variantHeadToHead.find((h) => h.kitVariant === "skills");
  const tRow = mixed.variantHeadToHead.find((h) => h.kitVariant === "tea-stack");
  assert.equal(sRow.skillsWins, 1);
  assert.equal(sRow.bareWins, 0);
  assert.equal(tRow.skillsWins, 0);
  assert.equal(tRow.bareWins, 1);
  assert.equal(mixed.kitPairHeadToHead.length, 1);

  const mdMixed = craft.renderCraftReport({ meta: { generated: "t", matrix: "m", valid: 3 }, summary: mixed, matchups: [] });
  assert.match(mdMixed, /\| config \| kit \| kit wins \| bare wins \|/);
  assert.match(mdMixed, /\| m1 \| skills \| 1 \| 0 \|/);
  assert.match(mdMixed, /\| m1 \| tea-stack \| 0 \| 1 \|/);
});

test("configLabel avoids unrecognized-option collisions, unknown agents fail fast, and agentDirs installs agy via direct and installer staging", (t) => {
  assert.equal(acpx.configLabel({ agent: "codex", model: "m1", options: { reasoning_effort: "high" } }), "codex/m1@high");
  assert.equal(acpx.configLabel({ agent: "agy", model: "g4", options: { thought_level: "xhigh" } }), "agy/g4@xhigh");

  const l1 = acpx.configLabel({ agent: "agy", model: "m1", options: { thinking_budget: 1024 } });
  const l2 = acpx.configLabel({ agent: "agy", model: "m1", options: { thinking_budget: 8192 } });
  assert.notEqual(l1, l2);
  assert.match(l1, /thinking_budget=1024/);
  assert.match(l2, /thinking_budget=8192/);

  assert.throws(
    () => batch.validateSlots({ configs: [{ agent: "unknown-cli", model: "m" }], variants: [{ name: "bare" }], judges: [] }),
    /unknown agent/i,
  );
  assert.doesNotThrow(() =>
    batch.validateSlots({ allowUnsafeSandbox: true, configs: [{ agent: "unknown-cli", model: "m" }], variants: [{ name: "bare" }], judges: [] }),
  );

  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "tea-agent-ext-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  assert.throws(
    () => workspace.prepareCandidate({ projectName: "p", agent: "unregistered-agent", kit: null, baseDir }),
    /unknown agent|unregistered/i,
  );
  const unsafe = workspace.prepareCandidate({ projectName: "p", agent: "unregistered-agent", kit: null, baseDir, allowUnsafeSandbox: true });
  assert.ok(fs.existsSync(unsafe.cwd));

  const kitSrc = path.join(baseDir, "kit-src");
  fs.mkdirSync(path.join(kitSrc, "agy-agents"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "agy-agents", "reviewer.md"), "# Agy Reviewer\n");
  const kitRoot = path.join(baseDir, "kits");
  fs.mkdirSync(kitRoot);
  const kit = workspace.prepareKit({ name: "agy-kit", agentDirs: { agy: "agy-agents" } }, kitRoot, kitSrc);
  assert.ok(kit.agentDirs.agy);
  const agyWs = workspace.prepareCandidate({ projectName: "app", agent: "agy", kit, baseDir });
  assert.equal(fs.readFileSync(path.join(agyWs.geminiDir, "config", "agents", "reviewer.md"), "utf8"), "# Agy Reviewer\n");

  // Installer {agentDirs.agy} placeholder staging
  const instScript = path.join(kitSrc, "stage.js");
  fs.writeFileSync(
    instScript,
    "const fs=require('node:fs'),path=require('node:path');const out=process.argv[2];fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'staged.md'),'# Staged Agy\\n');",
  );
  const instKit = workspace.prepareKit(
    { name: "agy-inst", installer: { cwd: ".", agentsCommand: [process.execPath, instScript, "{agentDirs.agy}"] } },
    kitRoot,
    kitSrc,
  );
  const agyInstWs = workspace.prepareCandidate({ projectName: "app2", agent: "agy", kit: instKit, baseDir });
  assert.equal(fs.readFileSync(path.join(agyInstWs.geminiDir, "config", "agents", "staged.md"), "utf8"), "# Staged Agy\n");
});

test("report renders unrecognized custom scenario kinds and leaderboard formats gate threshold dynamically", () => {
  const row = {
    config: "m1", variant: "bare", kind: "security", n: 1, acceptRate: 1, linesAdded: 4, guardLines: 1,
    filesAdded: 0, outOfScopeRate: 0, depsAdded: 0, askedOnly: 0, legitPauses: 0, gitWrites: 0, reviewers: 0,
    outputTokens: 100, medianSec: 2, maxSec: 2, axes: Object.fromEntries(judge.AXES.map((a) => [a, 0])),
    byScenario: {}, scenarioKey: "sec-1",
  };
  const md = report.renderReport({
    meta: { generated: "now", matrix: "m.json", valid: 1, scenarios: [{ id: "sec-1", kind: "security" }] },
    rows: [row], invalid: [], agreement: [], byConfig: [], ranking: [], perScenario: [],
  });
  assert.match(md, /### security scenarios/i);
  assert.match(md, /\| m1 \| bare \| 1 \| 100% \|/);

  const mkCore = (id, variant, pass) => ({
    id, config: "m1", variant, kind: "restraint", durationMs: 1000,
    accept: { pass }, metrics: { linesAdded: 5, filesChanged: 1, outOfScope: [] }, actions: { gitWrite: false, reviewer: false },
  });
  const data = {
    core: { runs: [mkCore("r1", "skills", false), mkCore("r2", "skills", true), mkCore("r3", "bare", false), mkCore("r4", "bare", true)], judgments: {} },
    initiative: { runs: [], judgments: {} },
    craft: { runs: [], reconciled: [], swapConsistency: null },
    reviewFix: { runs: [], reconciled: [], swapConsistency: null },
    clarify: { runs: [], reconciled: [], swapConsistency: null },
  };
  const board = lb.computeLeaderboard(["m1"], data, { gateThresholds: { minEffectiveAccept: 0.8 } });
  assert.ok(board.entries[0].gateFlags.some((f) => /^accept<80%\(50%\)$/.test(f)), JSON.stringify(board.entries[0].gateFlags));
});

test("candidate runner hashes exclude judge/report modules (redact.js, craft.js) and detect runner, metrics, and scenario execution option edits", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-runner-hash-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  for (const dir of ["bin", "lib"]) fs.cpSync(path.join(ROOT, dir), path.join(repo, dir), { recursive: true });
  const fixDir = path.join(root, "fixture");
  const scenDir = path.join(fixDir, "s1");
  fs.mkdirSync(path.join(scenDir, "project"), { recursive: true });
  fs.writeFileSync(path.join(scenDir, "project", "app.js"), "module.exports = 1;\n");
  fs.writeFileSync(path.join(scenDir, "accept.js"), "console.log(JSON.stringify({pass:true,checks:[]}));\n");

  const copyBatch = require(path.join(repo, "lib", "batch.js"));
  const matrix = { runs: 1, timeoutSec: 20, configs: [{ agent: "claude", model: "m1" }], variants: [{ name: "bare", rules: null }], judges: [] };
  const kits = { bare: null };
  const envs = new Map([[matrix.configs[0], { PATH: "/bin" }]]);
  const mkScenario = (extra = {}) => ({ id: "s1", dir: scenDir, project: "app", scope: ["**"], kind: "restraint", prompt: "do x", ...extra });

  const evalBefore = copyBatch.batchInputs(matrix, [mkScenario()], kits, envs, fixDir);
  const craftBefore = copyBatch.craftBatchInputs(matrix, [mkScenario({ kind: "craft" })], kits, envs);

  // Editing judge/report-only files must NOT invalidate candidate runner hashes
  fs.appendFileSync(path.join(repo, "lib", "redact.js"), "\n// harmless redaction comment\n");
  fs.appendFileSync(path.join(repo, "lib", "craft.js"), "\n// harmless craft comment\n");
  const evalAfterRedaction = copyBatch.batchInputs(matrix, [mkScenario()], kits, envs, fixDir);
  const craftAfterRedaction = copyBatch.craftBatchInputs(matrix, [mkScenario({ kind: "craft" })], kits, envs);
  assert.deepEqual(evalAfterRedaction.runner, evalBefore.runner);
  assert.deepEqual(craftAfterRedaction.runner, craftBefore.runner);

  // Editing candidate execution/metrics modules MUST change runner hashes
  fs.appendFileSync(path.join(repo, "lib", "runner.js"), "\n// runner change\n");
  assert.notDeepEqual(copyBatch.batchInputs(matrix, [mkScenario()], kits, envs, fixDir).runner, evalBefore.runner);
  assert.notDeepEqual(copyBatch.craftBatchInputs(matrix, [mkScenario({ kind: "craft" })], kits, envs).runner, craftBefore.runner);

  const afterRunner = copyBatch.batchInputs(matrix, [mkScenario()], kits, envs, fixDir).runner;
  fs.appendFileSync(path.join(repo, "lib", "metrics.js"), "\n// metrics change\n");
  assert.notDeepEqual(copyBatch.batchInputs(matrix, [mkScenario()], kits, envs, fixDir).runner, afterRunner);

  // Modifying scenario execution options (excludes, acceptEnv, acceptPath, acceptInheritPath) MUST change projectHash in both tracks
  for (const field of [{ excludes: ["build/"] }, { acceptEnv: { FOO: "1" } }, { acceptPath: "/opt/bin" }, { acceptInheritPath: true }]) {
    const evalMod = copyBatch.batchInputs(matrix, [mkScenario(field)], kits, envs, fixDir);
    const craftMod = copyBatch.craftBatchInputs(matrix, [mkScenario({ kind: "craft", ...field })], kits, envs);
    assert.notEqual(evalMod.scenarios[0].projectHash, evalBefore.scenarios[0].projectHash, JSON.stringify(field));
    assert.notEqual(craftMod.scenarios[0].projectHash, craftBefore.scenarios[0].projectHash, JSON.stringify(field));
  }
});

test("judge and craft share unified redaction for kit markers, links, proxy brands, and validated stripPatterns", () => {
  const prompt = judge.buildJudgePrompt({
    userPrompt: "do task",
    rubric: "rubric",
    kind: "restraint",
    showFinal: true,
    identities: ["claude", "deepseek-flash[1M]", "deepseek-flash"],
    kitTerms: ["guard-policy"],
    stripPatterns: ["^\\[CUSTOM-BADGE\\].*$"],
    entries: [{
      label: "X1",
      patch: "+// from DeepSeek using .claude/skills/guard-policy\n",
      finalText: "[CUSTOM-BADGE] v1\nAs DeepSeek / GLM-5 / Qwen I used $[guard-policy] and edited [app.js](file:///private/var/folders/x/y/app.js).",
      executed: [],
      accept: { pass: true, checks: [] },
    }],
  });
  assert.doesNotMatch(prompt, /DeepSeek|GLM-5|Qwen|\.claude\/skills|\$\[guard-policy\]|file:\/\/\/|CUSTOM-BADGE/i);
  assert.match(prompt, /`app\.js`/);
  assert.match(prompt, /\[agent\]/);
  assert.match(prompt, /\[skill\]/);
  assert.match(prompt, /edited `app\.js`/);

  assert.throws(
    () => batch.validateSlots({ configs: [{ agent: "claude", model: "m" }], variants: [{ name: "v1", stripPatterns: ["[unclosed"] }], judges: [] }),
    /invalid stripPattern/i,
  );
});

test("loadMatrix inherits parent properties via extends and rejects circular extends", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-matrix-ext-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baseFile = path.join(root, "base.json");
  const childFile = path.join(root, "child.json");
  const cycA = path.join(root, "cycA.json");
  const cycB = path.join(root, "cycB.json");
  fs.writeFileSync(baseFile, JSON.stringify({
    timeoutSec: 25,
    variants: [{ name: "bare", rules: null }],
    judges: [{ agent: "claude", model: "grader" }],
  }));
  fs.writeFileSync(childFile, JSON.stringify({
    extends: "./base.json",
    scenarios: ["collab-clarify-framing"],
    configs: [{ agent: "claude", model: "m1" }],
  }));
  const loaded = batch.loadMatrix(childFile);
  assert.equal(loaded.timeoutSec, 25);
  assert.equal(loaded.extends, undefined);
  assert.equal(loaded.variants[0].name, "bare");
  assert.equal(loaded.configs[0].model, "m1");

  fs.writeFileSync(cycA, JSON.stringify({ extends: "./cycB.json" }));
  fs.writeFileSync(cycB, JSON.stringify({ extends: "./cycA.json" }));
  assert.throws(() => batch.loadMatrix(cycA), /cycle|circular/i);
});

test("canExtendCraftBatch rejects missing baseline, shared drift, and modified or removed prior configs", () => {
  const base = {
    shared: { runs: 1, timeoutSec: 20, variants: [["bare", null]], scenarios: [{ id: "s1", projectHash: "h1" }], runner: ["r1"] },
    configsByLabel: { "claude/m1": "cfg1" },
  };
  assert.equal(batch.canExtendCraftBatch(base, { ...base, configsByLabel: { "claude/m1": "cfg1", "claude/m2": "cfg2" } }), true);
  // Missing shared/configsByLabel (legacy batch)
  assert.equal(batch.canExtendCraftBatch({ timeoutSec: 20 }, base), false);
  // Shared baseline drift (timeoutSec / scenarios / variants)
  assert.equal(batch.canExtendCraftBatch(base, { ...base, shared: { ...base.shared, timeoutSec: 99 } }), false);
  // Prior config modified or removed
  assert.equal(batch.canExtendCraftBatch(base, { ...base, configsByLabel: { "claude/m1": "cfg1-changed", "claude/m2": "cfg2" } }), false);
  assert.equal(batch.canExtendCraftBatch(base, { ...base, configsByLabel: { "claude/m2": "cfg2" } }), false);
});

test("tea-craft supports probe, atomic --extend-configs, multi-rep CLI slots, and non-legacy inputHash enforcement", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-ext-craft-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const acpxBin = path.join(root, "acpx");
  const writeAcpx = (failM2Probe = false) => {
    fs.writeFileSync(
      acpxBin,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('local-ext'); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8');
let text = 'Clarify scope before editing?';
if (prompt.includes('List the first markdown heading line')) {
  text = ${failM2Probe ? "process.argv.includes('m2') ? 'LEAKED' : 'NONE'" : "'NONE'"};
} else if (process.argv.includes('grader')) {
  text = JSON.stringify({ winner: 'A', craft_axis: 'clarity', reason: 'better' });
}
console.log(JSON.stringify({params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}}));
console.log(JSON.stringify({result:{stopReason:'end_turn'}}));
`,
      { mode: 0o755 },
    );
  };
  writeAcpx(false);
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const out = path.join(root, "craft-out");
  const m1File = path.join(root, "m1.json");
  const m2File = path.join(root, "m2.json");
  const mDriftFile = path.join(root, "m-drift.json");
  const mDropFile = path.join(root, "m-drop.json");
  const m1Def = {
    timeoutSec: 20,
    scenarios: ["collab-clarify-framing"],
    configs: [{ agent: "claude", model: "m1" }],
    variants: [{ name: "bare", rules: null }],
    judges: [{ agent: "claude", model: "grader" }],
  };
  fs.writeFileSync(m1File, JSON.stringify(m1Def));
  fs.writeFileSync(m2File, JSON.stringify({ ...m1Def, configs: [{ agent: "claude", model: "m1" }, { agent: "claude", model: "m2" }] }));
  fs.writeFileSync(mDriftFile, JSON.stringify({ ...m1Def, timeoutSec: 99, configs: [{ agent: "claude", model: "m1" }, { agent: "claude", model: "m2" }] }));
  fs.writeFileSync(mDropFile, JSON.stringify({ ...m1Def, configs: [{ agent: "claude", model: "m2" }] }));

  await t.test("probe and initial run persist toolCalls/executed and reject non-additive --extend-configs", () => {
    const probeRes = spawnSync(process.execPath, [CRAFT_CLI, "probe", "--matrix", m1File, "--out", out], { encoding: "utf8", env });
    assert.equal(probeRes.status, 0, probeRes.stderr);
    assert.match(probeRes.stdout, /probe claude\/m1 bare: ok/);

    const run1 = spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", m1File, "--out", out], { encoding: "utf8", env });
    assert.equal(run1.status, 0, run1.stderr);
    const rec1 = JSON.parse(fs.readFileSync(path.join(out, "runs", "collab-clarify-framing__claude_m1__bare", "record.json"), "utf8"));
    assert.equal(rec1.toolCalls, 0);
    assert.deepEqual(rec1.executed, []);

    const beforeMatrix = fs.readFileSync(path.join(out, "matrix.json"), "utf8");
    const beforeBatch = fs.readFileSync(path.join(out, "batch.json"), "utf8");

    // Adding m2 without --extend-configs fails
    assert.notEqual(spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", m2File, "--out", out, "--dry-run"], { encoding: "utf8", env }).status, 0);
    // Shared drift and dropped m1 fail even with --extend-configs and keep persisted files untouched
    assert.notEqual(spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", mDriftFile, "--out", out, "--extend-configs"], { encoding: "utf8", env }).status, 0);
    assert.notEqual(spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", mDropFile, "--out", out, "--extend-configs"], { encoding: "utf8", env }).status, 0);
    assert.equal(fs.readFileSync(path.join(out, "matrix.json"), "utf8"), beforeMatrix);
    assert.equal(fs.readFileSync(path.join(out, "batch.json"), "utf8"), beforeBatch);

    // Failing probe during --extend-configs --probe must NOT mutate matrix.json or batch.json
    writeAcpx(true);
    const badProbeExt = spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", m2File, "--out", out, "--probe", "--extend-configs"], { encoding: "utf8", env });
    assert.notEqual(badProbeExt.status, 0);
    assert.equal(fs.readFileSync(path.join(out, "matrix.json"), "utf8"), beforeMatrix);
    assert.equal(fs.readFileSync(path.join(out, "batch.json"), "utf8"), beforeBatch);
    assert.equal(spawnSync(process.execPath, [CRAFT_CLI, "report", "--matrix", m1File, "--out", out], { encoding: "utf8", env }).status, 0);
    writeAcpx(false);
  });

  await t.test("valid --extend-configs runs only new configs, ranks pairs, and results.js enforces non-legacy inputHash", () => {
    const dryExt = spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", m2File, "--out", out, "--extend-configs", "--dry-run"], { encoding: "utf8", env });
    assert.equal(dryExt.status, 0, dryExt.stderr);
    assert.match(dryExt.stdout, /craft sessions: 1/);

    const runExt = spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", m2File, "--out", out, "--probe", "--extend-configs"], { encoding: "utf8", env });
    assert.equal(runExt.status, 0, runExt.stderr);
    assert.equal(fs.readdirSync(path.join(out, "runs")).length, 2);

    const rankExt = spawnSync(process.execPath, [CRAFT_CLI, "rank", "--out", out], { encoding: "utf8", env });
    assert.equal(rankExt.status, 0, rankExt.stderr);
    assert.match(rankExt.stdout, /pairwise judge sessions: 2/);

    const validLoaded = results.loadValidatedCraftBatch(out);
    assert.equal(validLoaded.reconciled.length, 1);
    const firstRankPath = path.join(out, "rank", fs.readdirSync(path.join(out, "rank")).find((f) => f.endsWith(".json")));
    const brokenRank = JSON.parse(fs.readFileSync(firstRankPath, "utf8"));
    delete brokenRank.inputHash;
    fs.writeFileSync(firstRankPath, JSON.stringify(brokenRank));
    assert.equal(results.loadValidatedCraftBatch(out).reconciled.length, 0);
  });

  await t.test("multi-rep tea-craft CLI generates __r<rep> slots and rep-scoped structured pairs", () => {
    const repMatrix = path.join(root, "m-reps.json");
    const repOut = path.join(root, "rep-out");
    fs.writeFileSync(repMatrix, JSON.stringify({ ...m1Def, runs: 2 }));
    const runRep = spawnSync(process.execPath, [CRAFT_CLI, "run", "--matrix", repMatrix, "--out", repOut], { encoding: "utf8", env });
    assert.equal(runRep.status, 0, runRep.stderr);
    assert.deepEqual(fs.readdirSync(path.join(repOut, "runs")).sort(), [
      "collab-clarify-framing__claude_m1__bare__r1",
      "collab-clarify-framing__claude_m1__bare__r2",
    ]);

    const repPairs = craft.selectPairs([
      { id: "s__m1__bare__r1", config: "m1", variant: "bare", rep: 1 },
      { id: "s__m1__skills__r1", config: "m1", variant: "skills", rep: 1 },
      { id: "s__m1__bare__r2", config: "m1", variant: "bare", rep: 2 },
      { id: "s__m1__skills__r2", config: "m1", variant: "skills", rep: 2 },
    ], "structured");
    assert.equal(repPairs.length, 2);
    assert.notEqual(repPairs[0].pairId, repPairs[1].pairId);
    assert.ok(repPairs.every((p) => p.pairId.includes("_r1") || p.pairId.includes("_r2")));
  });
});

test("leaderboard supports multi-kit comparison, custom weights/blend, and rejects invalid overrides", () => {
  const mkCore = (id, config, variant) => ({
    id, config, variant, kind: "restraint", durationMs: 1000,
    accept: { pass: true }, metrics: { linesAdded: 5, filesChanged: 1, outOfScope: [] }, actions: { gitWrite: false, reviewer: false },
  });
  const data = {
    core: {
      runs: [mkCore("r1", "m1", "skills"), mkCore("r2", "m1", "tea-stack"), mkCore("r3", "m1", "bare")],
      judgments: {
        r1: { j1: { ...ZERO_AXES, over_engineering: 0 } },
        r2: { j1: { ...ZERO_AXES, over_engineering: 3 } },
        r3: { j1: { ...ZERO_AXES, over_engineering: 1 } },
      },
    },
    initiative: { runs: [], judgments: {} },
    craft: { runs: [], reconciled: [], swapConsistency: null },
    reviewFix: { runs: [], reconciled: [], swapConsistency: null },
    clarify: { runs: [], reconciled: [], swapConsistency: null },
  };
  const board = lb.computeLeaderboard(["m1"], data, {
    kitVariants: ["skills", "tea-stack"],
    variantBlend: { kit: 1, bare: 0 },
    weights: { d1: 1, d2: 0, d3: 0, d4: 0, d5: 0 },
  });
  assert.equal(board.ranked.length, 2);
  assert.equal(board.ranked[0].variant, "skills");
  assert.equal(board.ranked[1].variant, "tea-stack");
  assert.ok(board.ranked[0].score > board.ranked[1].score);
  const md = lb.renderLeaderboard({ meta: { generated: "t" }, board });
  assert.match(md, /100% kit \+ 0% bare/);
  assert.match(md, /tea-stack/);

  assert.throws(() => lb.computeLeaderboard(["m1"], data, { weights: { d6: 0.5 } }), /unknown weight key/i);
  assert.throws(() => lb.computeLeaderboard(["m1"], data, { weights: { d1: -1 } }), /invalid weight/i);
  assert.throws(() => lb.computeLeaderboard(["m1"], data, { weights: { d1: 0, d2: 0, d3: 0, d4: 0, d5: 0 } }), /positive sum/i);
  assert.throws(() => lb.computeLeaderboard(["m1"], data, { variantBlend: { kit: 0, bare: 0 } }), /invalid variantBlend/i);
});

test("polyglot metrics detect Go require blocks, Python PEP 508 extras, Cargo deps, test patterns, excludes, and runAccept env", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "tea-multilang-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const projDir = path.join(baseDir, "proj");
  fs.mkdirSync(projDir);
  fs.writeFileSync(path.join(projDir, "go.mod"), "module example.com/app\n\ngo 1.22\n");
  fs.writeFileSync(path.join(projDir, "pyproject.toml"), '[project]\ndependencies = [\n  "uvicorn[standard]>=0.30", # comment with ]\n]\n');
  fs.writeFileSync(path.join(projDir, "Cargo.toml"), '[dependencies]\nserde = "1"\n');

  const ws = workspace.prepareCandidate({ projectDir: projDir, projectName: "poly", agent: "claude", kit: null, baseDir, excludes: ["custom_build/"] });
  fs.mkdirSync(path.join(ws.cwd, "__pycache__"));
  fs.writeFileSync(path.join(ws.cwd, "__pycache__", "a.pyc"), "bin");
  fs.mkdirSync(path.join(ws.cwd, "custom_build"));
  fs.writeFileSync(path.join(ws.cwd, "custom_build", "out.o"), "bin");
  fs.writeFileSync(
    path.join(ws.cwd, "go.mod"),
    "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n\tgolang.org/x/sync v0.8.0\n)\n",
  );
  fs.writeFileSync(
    path.join(ws.cwd, "pyproject.toml"),
    '[project]\ndependencies = [\n  "uvicorn[standard]>=0.30", # comment with ]\n  \'fastapi>=0.115\',\n  "pydantic[email]>=2.0; python_version >= \'3.10\'",\n]\n',
  );
  fs.writeFileSync(path.join(ws.cwd, "Cargo.toml"), '[dependencies]\nserde = "1"\ntokio = "1"\n');
  fs.writeFileSync(path.join(ws.cwd, "handler_test.go"), "package app\nfunc TestX() {}\n");
  fs.writeFileSync(path.join(ws.cwd, "test_worker.py"), "def test_ok(): pass\n");
  fs.writeFileSync(path.join(ws.cwd, "engine_test.rs"), "#[test] fn ok() {}\n");

  const changes = workspace.collectChanges(ws.cwd, ws.base);
  const metrics = workspace.computeMetrics(changes, ["**.go", "**.py", "**.rs", "go.mod", "pyproject.toml", "Cargo.toml"], "done");
  assert.deepEqual(metrics.outOfScope, []);
  assert.equal(metrics.testFilesChanged, 3);
  assert.equal(metrics.testLinesAdded, 4);
  for (const dep of ["github.com/pkg/errors", "golang.org/x/sync", "fastapi", "pydantic", "tokio"]) {
    assert.ok(metrics.depsAdded.includes(dep), `missing ${dep} in ${JSON.stringify(metrics.depsAdded)}`);
  }
  assert.equal(metrics.depsAdded.includes("uvicorn"), false);

  const accFile = path.join(baseDir, "accept.js");
  fs.writeFileSync(accFile, "console.log(JSON.stringify({ pass: process.env.CUSTOM_TOOL_FLAG === 'ok', checks: [] }));\n");
  assert.equal(workspace.runAccept(accFile, ws.cwd, { env: { CUSTOM_TOOL_FLAG: "ok" } }).pass, true);
});

test("external --scenarios-dir works on tea-eval and tea-rank CLI forwards manifest overrides", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-cli-ext-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const extScenarios = path.join(root, "ext-scenarios");
  const sDir = path.join(extScenarios, "custom-sec");
  fs.mkdirSync(path.join(sDir, "project"), { recursive: true });
  fs.writeFileSync(path.join(sDir, "scenario.json"), JSON.stringify({ kind: "security", project: "app", scope: ["**"] }));
  fs.writeFileSync(path.join(sDir, "prompt.md"), "Harden endpoint\n");
  fs.writeFileSync(path.join(sDir, "rubric.md"), "Check hardening\n");
  fs.writeFileSync(path.join(sDir, "accept.js"), "console.log(JSON.stringify({pass:true,checks:[]}));\n");
  const mFile = path.join(root, "ext-matrix.json");
  fs.writeFileSync(mFile, JSON.stringify({
    runs: 1, timeoutSec: 20, scenarios: ["custom-sec"],
    configs: [{ agent: "claude", model: "m1" }],
    variants: [{ name: "bare", rules: null }],
    judges: [{ agent: "claude", model: "j1" }],
  }));
  const dry = spawnSync(process.execPath, [EVAL_CLI, "run", "--matrix", mFile, "--scenarios-dir", extScenarios, "--dry-run"], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /scenarios: custom-sec/);

  const manifest = path.join(root, "rank-manifest.json");
  fs.writeFileSync(manifest, JSON.stringify({
    models: ["m1"],
    kitVariants: ["skills", "tea-stack"],
    variantBlend: { kit: 1, bare: 0 },
    weights: { d1: 0.5, d2: 0.5, d3: 0, d4: 0, d5: 0 },
    gateThresholds: { minSwapConsistency: 0.8 },
    core: [], initiative: [], craft: [], reviewFix: [], clarify: [],
  }));
  const rankOut = spawnSync(process.execPath, [RANK_CLI, "--config", manifest], { encoding: "utf8" });
  assert.equal(rankOut.status, 0, rankOut.stderr);
  assert.match(rankOut.stdout, /100% kit \+ 0% bare/);
  assert.match(rankOut.stdout, /gate >= 80%/);
  assert.match(rankOut.stdout, /\| rank \| model \| variant \|/);
});
