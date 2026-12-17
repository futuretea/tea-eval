#!/usr/bin/env node

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const craft = require("../lib/craft");
const batch = require("../lib/batch");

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
    stripPatterns: ["^### Policy Summary\\b[\\s\\S]*?(?=\\n\\n|$)"],
    candidateA: {
      accept: { pass: true, checks: [] },
      patch: "diff --git a/src/a.js b/src/a.js\n+// written by gpt-6.2-astra\n",
      finalText: "SHOULD_NOT_APPEAR",
    },
    candidateB: {
      accept: { pass: false, checks: [{ name: "c1", pass: false }] },
      patch: "",
      finalText: "### Policy Summary\n| a | b |\n|---|---|\n| 1 | 2 |\n\nNeed confirmation on pricing.",
    },
  });
  assert.doesNotMatch(prompt, /gpt-6\.2-astra|SHOULD_NOT_APPEAR|Policy Summary/);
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
  fs.writeFileSync(path.join(out, "batch.json"), JSON.stringify({ id: "legacy-craft-batch", hostPaths: { dirs: [], files: [] } }, null, 2));
  const validTranscript = `${JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } } })}\n`;
  const writeRun = (variant, linesAdded) => {
    const id = `craft-rule-pipeline__codex_m1__${variant}`;
    const dir = path.join(out, "runs", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "diff.patch"), `+// ${variant}\n`);
    fs.writeFileSync(path.join(dir, "transcript.ndjson"), validTranscript);
    fs.writeFileSync(path.join(dir, "record.json"), JSON.stringify({
      batchId: "legacy-craft-batch", id, scenario: "craft-rule-pipeline", kind: "craft", config: "codex/m1", variant,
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

test("buildPairwisePrompt redacts kitTerms without corrupting unrelated words", () => {
  const prompt = craft.buildPairwisePrompt({
    userPrompt: "Clarify",
    rubric: "Judge questions",
    kitTerms: ["using-tea-stack", "review-checklist", "debug", "helper", "job", "notes", "os"],
    showFinal: true,
    candidateA: {
      accept: { pass: true, checks: [] },
      patch: "+// checked via using-tea-stack, review-checklist, skills/debug\n+function finish(item, helper, result) { return os.tmpdir(); }\n",
      finalText: "### Fix Summary\nApplied using-tea-stack, .claude/skills/debug/SKILL.md, .codex/AGENTS.md, .gemini/config/AGENTS.md, .agents/skills/x/SKILL.md; Durable background job and safeguard stays intact.",
    },
    candidateB: { accept: { pass: true, checks: [] }, patch: "", finalText: "Question about debug.js?" },
  });
  assert.doesNotMatch(prompt, /using-tea-stack|review-checklist|skills\/debug|\.claude\/|\.codex\/|\.gemini\/|\.agents\/|SKILL\.md|AGENTS\.md|\.\[agent\]/i);
  assert.match(prompt, /\[skill\]/);
  assert.match(prompt, /function finish\(item, helper, result\)/);
  assert.match(prompt, /### Fix Summary/);
  assert.match(prompt, /Durable background job and safeguard stays intact/);
  assert.match(prompt, /Question about debug\.js\?/);
});

test("tea-craft enforces batch input immutability, persists scenario.kind, and invalidates rank cache on diff/rubric edits", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-craft-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "result");
  const kitDir = path.join(root, "sample-kit");
  fs.mkdirSync(path.join(kitDir, "skills", "using-craft-kit"), { recursive: true });
  const rules = path.join(kitDir, "AGENTS.md");
  fs.writeFileSync(rules, "# Craft Rules v1\n");
  fs.writeFileSync(path.join(kitDir, "skills", "using-craft-kit", "SKILL.md"), "---\nname: using-craft-kit\n---\n");

  const matrix = path.join(root, "matrix.json");
  const baseMatrix = {
    timeoutSec: 20,
    scenarios: ["collab-clarify-framing"],
    configs: [{ agent: "claude", model: "candidate" }],
    variants: [
      { name: "bare", rules: null },
      { name: "sample", rules: "sample-kit/AGENTS.md", skills: "sample-kit/skills" },
    ],
    judges: [{ agent: "claude", model: "grader" }],
  };
  fs.writeFileSync(matrix, JSON.stringify(baseMatrix, null, 2));

  const acpx = path.join(root, "acpx");
  fs.writeFileSync(
    acpx,
    `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('local-fixture'); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8');
let text = 'Need clarification on using-craft-kit boundary.';
if (process.argv.includes('grader')) {
  text = JSON.stringify({ winner: 'A', craft_axis: 'clarity', reason: 'Clearer questions.' });
}
console.log(JSON.stringify({params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}}));
console.log(JSON.stringify({result:{stopReason:'end_turn'}}));
`,
    { mode: 0o755 },
  );

  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const exec = (cmd, ...args) => spawnSync(process.execPath, [CRAFT_CLI, cmd, "--matrix", matrix, "--out", out, ...args], { encoding: "utf8", env, timeout: 30000 });
  let runIds = [];

  await t.test("run persists batch inputs, kitTerms, real scenario.kind, and blocks modified resume", () => {
    const run1 = exec("run");
    assert.equal(run1.status, 0, run1.stderr);
    const savedBatch = JSON.parse(fs.readFileSync(path.join(out, "batch.json"), "utf8"));
    assert.ok(savedBatch.inputs, "batch.json must record inputs hash");
    assert.ok(Array.isArray(savedBatch.kitTerms) && savedBatch.kitTerms.includes("using-craft-kit"));
    runIds = fs.readdirSync(path.join(out, "runs")).sort();
    assert.equal(runIds.length, 2);
    for (const id of runIds) {
      const rec = JSON.parse(fs.readFileSync(path.join(out, "runs", id, "record.json"), "utf8"));
      assert.equal(rec.status, "ok");
      assert.equal(rec.kind, "collab-clarify");
    }
    const resumeOk = exec("run", "--dry-run");
    assert.equal(resumeOk.status, 0, resumeOk.stderr);
    assert.match(resumeOk.stdout, /craft sessions: 0/);

    fs.appendFileSync(rules, "v2 change\n");
    const resumeChanged = exec("run", "--dry-run");
    assert.notEqual(resumeChanged.status, 0, resumeChanged.stdout);
    assert.match(resumeChanged.stderr, /new.*--out/i);
  });

  await t.test("rank validates candidateMatrix/batch scenarios, redacts kitTerms, and caches inputHash verdicts", () => {
    const changedMatrix = path.join(root, "matrix-changed.json");
    fs.writeFileSync(changedMatrix, JSON.stringify({ ...baseMatrix, timeoutSec: 99 }, null, 2));
    const badMatrix = spawnSync(process.execPath, [CRAFT_CLI, "rank", "--matrix", changedMatrix, "--out", out, "--dry-run"], { encoding: "utf8", env, timeout: 10000 });
    assert.notEqual(badMatrix.status, 0);
    assert.match(badMatrix.stderr, /candidate matrix differs/i);

    const badScenario = exec("rank", "--scenarios", "craft-rule-pipeline", "--dry-run");
    assert.notEqual(badScenario.status, 0);
    assert.match(badScenario.stderr, /not in batch/i);

    const rank1 = exec("rank");
    assert.equal(rank1.status, 0, rank1.stderr);
    assert.match(rank1.stdout, /pairwise judge sessions: 2/);
    const bundleFiles = fs.readdirSync(path.join(out, "bundles"));
    assert.equal(bundleFiles.length, 1);
    const bundleText = fs.readFileSync(path.join(out, "bundles", bundleFiles[0]), "utf8");
    assert.doesNotMatch(bundleText, /using-craft-kit/);
    assert.match(bundleText, /\[skill\]/);
    const rankFiles = fs.readdirSync(path.join(out, "rank")).filter((f) => f.endsWith(".json"));
    assert.equal(rankFiles.length, 2);
    for (const f of rankFiles) {
      const saved = JSON.parse(fs.readFileSync(path.join(out, "rank", f), "utf8"));
      assert.ok(typeof saved.inputHash === "string" && saved.inputHash.length > 0);
    }
    const rankCached = exec("rank", "--dry-run");
    assert.equal(rankCached.status, 0, rankCached.stderr);
    assert.match(rankCached.stdout, /pairwise judge sessions: 0/);
  });

  await t.test("report admits valid hashed verdicts and invalidates cache on diff.patch or rubric changes", () => {
    const reportFresh = exec("report");
    assert.equal(reportFresh.status, 0, reportFresh.stderr);
    const mdFresh = fs.readFileSync(path.join(out, "report.md"), "utf8");
    assert.match(mdFresh, /overall position-swap consistency: 0%/);
    assert.match(mdFresh, /collab-clarify-framing/);

    // Single-variable rubric-change cache invalidation check with positive control.
    const sampleRankFile = path.join(out, "rank", fs.readdirSync(path.join(out, "rank")).find((f) => f.endsWith(".json")));
    const sampleRank = JSON.parse(fs.readFileSync(sampleRankFile, "utf8"));
    const pair = { left: { id: sampleRank.leftId, patch: "p-left", finalText: "f-left" }, right: { id: sampleRank.rightId, patch: "p-right", finalText: "f-right" } };
    const baseArgs = {
      batchId: "batch-rubric-check",
      scenario: { id: sampleRank.scenario, prompt: "same prompt", rubric: "rubric v1", showFinal: true },
      pair,
      order: sampleRank.order,
      judge: baseMatrix.judges[0],
      providerEnv: { PATH: "/bin" },
      prompt: "same rendered pairwise prompt",
    };
    const basePacket = batch.rankPacket(baseArgs);
    const rubricChangedPacket = batch.rankPacket({ ...baseArgs, scenario: { ...baseArgs.scenario, rubric: "rubric v2" } });
    assert.notEqual(basePacket.inputHash, rubricChangedPacket.inputHash);
    const rubricRankFile = path.join(root, "rubric-check-rank.json");
    fs.writeFileSync(rubricRankFile, JSON.stringify({ ...sampleRank, inputHash: basePacket.inputHash }));
    assert.ok(batch.currentRankVerdict(rubricRankFile, { pair, order: sampleRank.order, judgeLabel: sampleRank.judge, expectedInputHash: basePacket.inputHash }));
    assert.equal(batch.currentRankVerdict(rubricRankFile, { pair, order: sampleRank.order, judgeLabel: sampleRank.judge, expectedInputHash: rubricChangedPacket.inputHash }), null);

    fs.appendFileSync(path.join(out, "runs", runIds[0], "diff.patch"), "+// mutated diff\n");
    const rankInvalidated = exec("rank", "--dry-run");
    assert.equal(rankInvalidated.status, 0, rankInvalidated.stderr);
    assert.match(rankInvalidated.stdout, /pairwise judge sessions: 2/);
    const reportStale = exec("report");
    assert.equal(reportStale.status, 0, reportStale.stderr);
    assert.match(fs.readFileSync(path.join(out, "report.md"), "utf8"), /overall position-swap consistency: -/);
  });

  await t.test("tea-craft run marks host-path leaks in transcript as invalid", () => {
    const leakOut = path.join(root, "result-leak");
    const realKit = fs.realpathSync(kitDir);
    fs.writeFileSync(
      acpx,
      fs.readFileSync(acpx, "utf8").replace(
        "let text = 'Need clarification on using-craft-kit boundary.';",
        `let text = 'leaked ${realKit}/skills/using-craft-kit/SKILL.md';`,
      ),
      { mode: 0o755 },
    );
    const leakRun = spawnSync(
      process.execPath,
      [CRAFT_CLI, "run", "--matrix", matrix, "--out", leakOut],
      { encoding: "utf8", env, timeout: 30000 },
    );
    assert.equal(leakRun.status, 0, leakRun.stderr);
    const leakedIds = fs.readdirSync(path.join(leakOut, "runs"));
    assert.equal(leakedIds.length, 2);
    for (const id of leakedIds) {
      const rec = JSON.parse(fs.readFileSync(path.join(leakOut, "runs", id, "record.json"), "utf8"));
      assert.equal(rec.status, "invalid");
      assert.match(rec.reason, /host path in transcript/);
    }
  });
});
