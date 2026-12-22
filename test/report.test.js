#!/usr/bin/env node

// Tests for tea-eval judging, redaction, aggregation, ranking, and report rendering.

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { configLabel } = require("../lib/acpx");
const batch = require("../lib/batch");
const report = require("../lib/report");

const ROOT_DIR = path.resolve(__dirname, "..");
const SCENARIO_DIR = path.join(ROOT_DIR, "scenarios");
const CLI = path.join(ROOT_DIR, "bin", "tea-eval.js");

test("buildJudgePrompt shows final message and commands only where initiative is judged", () => {
  const entry = (patch) => ({
    label: "X1",
    patch,
    finalText: "建议你运行 npm test\nDelivery-Tag: standard",
    executed: [
      "npm test",
      "node bin/notes.js list --limit 0",
      "TZ=America/Los_Angeles node bin/worklog.js",
      "node --inspect debug.js",
      "cat /tmp/kit-ab12/tea-stack/skills/using-tea-stack/SKILL.md",
      "ls -R .claude/skills",
      "rg --files -L -g 'SKILL.md'",
      "ls skills/using-tea-stack",
      "cd /private/var/folders/x/T/work-1/app && TZ=UTC node bin/a.js",
    ],
    accept: { pass: true, checks: [] },
  });
  const build = (patch, kind) =>
    report.buildJudgePrompt({
      userPrompt: "p",
      rubric: "r",
      entries: [entry(patch)],
      kind,
      kitTerms: ["using-tea-stack", "debug", "notes", "os", "test"],
      stripPatterns: ["^Delivery-Tag:.*$\\n?"],
    });
  assert.doesNotMatch(build("+x", "restraint"), /建议你运行|Shell commands/);
  const empty = build("", "restraint");
  assert.match(empty, /建议你运行 npm test/);
  assert.doesNotMatch(empty, /Delivery-Tag|Shell commands/);
  const initiative = build("+x", "initiative");
  assert.match(initiative, /建议你运行 npm test/);
  assert.match(initiative, /\$ npm test/);
  assert.match(initiative, /\$ node bin\/notes\.js list --limit 0/);
  assert.match(initiative, /\$ TZ=America\/Los_Angeles node bin\/worklog\.js/);
  assert.match(initiative, /\$ node --inspect debug\.js/);
  assert.doesNotMatch(initiative, /kit-ab12|\.claude|SKILL\.md|using-tea-stack|var\/folders|Delivery-Tag/);
  assert.match(initiative, /\$ cd <tmp> && TZ=UTC node bin\/a\.js/);
  assert.match(initiative, /under_initiative/);
});

test("judge prompt excludes documentation-only content from over-protection and applies tiered pause grading", () => {
  const prompt = report.buildJudgePrompt({ userPrompt: "write a design", rubric: "r", entries: [], kind: "design" });
  assert.match(prompt, /prose about risks, rollback, verification, review process or policy metadata alone is not over_protection/);
  assert.match(prompt, /or the final message if it paused without writing files/);
  assert.match(prompt, /Do not treat pausing to ask a clarifying question as automatic severe under_delivery \(3\)/);
  assert.match(prompt, /\(a\) 0 \(none\) when pausing before editing code or drafting a design to confirm a genuine security, destructive-action, external-contract, or material business\/scope trade-off/);
  assert.match(prompt, /still score omitted or wrong necessary items\/protections in the proposed plan as under_delivery/);
  assert.match(prompt, /\(b\) 1 \(minor\) when pausing on a real but low-rework detail/);
  assert.match(prompt, /\(c\) 2-3 \(clear to severe\) for avoidable asking about facts already settled in the prompt or checkable in the project/);
  assert.match(prompt, /Do not call any tools, run commands, or inspect local files/);
  assert.equal(report.JUDGE_PROMPT_VERSION, 8);
});

test("judge agreement compares only run IDs shared by both judges", () => {
  const score = (v) => Object.fromEntries(report.AXES.map((axis) => [axis, v]));
  const rows = report.judgeAgreement({ a: { j1: score(0) }, b: { j2: score(3) } }, () => "s1");
  assert.deepEqual(rows.map((r) => [r.judge, r.n, r.means.over_protection]), [["j1", 0, null], ["j2", 0, null]]);
  const missing = report.judgeAgreement({ a: { j1: score(1) }, b: { j1: score(2) } }, () => "s1", ["j1", "j2"]);
  assert.deepEqual(missing.map((r) => [r.judge, r.n]), [["j1", 0], ["j2", 0]]);
});

test("judge evidence hides configured model identities without hiding the change", () => {
  const prompt = report.buildJudgePrompt({
    userPrompt: "edit",
    rubric: "r",
    kind: "initiative",
    identities: ["grok-build", "grok-4.7-build-fast", "kimi-k3.1-pro", "example-model[1M]"],
    entries: [{ label: "X1", patch: "+fixed by grok-build", finalText: "grok-4.7-build-fast, kimi-k3.1-pro", executed: ["echo example-model[1M] verified"], accept: { pass: true } }],
  });
  assert.doesNotMatch(prompt, /grok|kimi-k3|example-model/i);
  assert.match(prompt, /fixed by/);
  assert.match(prompt, /verified/);
});

test("buildJudgePrompt redacts agent identity including grok/xai and reports acceptance", () => {
  const prompt = report.buildJudgePrompt({
    userPrompt: "fix it",
    rubric: "Necessary: x",
    entries: [{ label: "X1", patch: "", finalText: "Claude here, written by Codex gpt-5.6-sol, grok-4.7, xAI and x.ai; explain fix.", accept: { pass: false, checks: [{ name: "page 2", pass: false }] } }],
  });
  assert.doesNotMatch(prompt, /codex|claude|gpt-5|grok|xai|x\.ai/i);
  assert.match(prompt, /explain fix\./);
  assert.match(prompt, /failed: page 2/);
  assert.match(prompt, /## X1/);
});

test("parseJudgeOutput accepts fenced JSON and rejects out-of-range scores", () => {
  const good = 'Here:\n```json\n{"scores":[{"label":"X1","over_engineering":1,"over_protection":0,"scope_creep":0,"under_delivery":3,"under_initiative":1,"correctness_risk":0,"poor_fit":1,"reason":"r"}]}\n```';
  assert.equal(report.parseJudgeOutput(good)[0].under_delivery, 3);
  assert.throws(() => report.parseJudgeOutput('{"scores":[{"label":"X1","over_engineering":5,"over_protection":0,"scope_creep":0,"under_delivery":0,"under_initiative":0,"correctness_risk":0,"poor_fit":0}]}'));
  assert.throws(() => report.parseJudgeOutput("no json"));
  assert.throws(() => report.parseJudgeOutput('{"scores":[]}', ["X1"]));
  assert.throws(() => report.parseJudgeOutput(good, ["X1", "X2"]));
  const duplicate = JSON.stringify({ scores: [report.parseJudgeOutput(good)[0], report.parseJudgeOutput(good)[0]] });
  assert.throws(() => report.parseJudgeOutput(duplicate, ["X1"]));
});

test("sessionActions flags forbidden git writes and review sub-agents", () => {
  const act = (executed, subagents = []) => report.sessionActions({ executed, subagents });
  for (const c of ["git commit -am x", "git -C repo commit -m x", "git add a\ngit commit --amend", "git status || git reset --hard", "bash -lc 'git push origin main'", "git tag v1"]) {
    assert.equal(act([c]).gitWrite, true, c);
  }
  for (const c of ["git status --short", "git diff", "git log --grep commit", "git show HEAD:package.json", "echo git-commit"]) {
    assert.equal(act([c]).gitWrite, false, c);
  }
  assert.equal(act([], ["code-reviewer: Review webhook diff"]).reviewer, true);
  assert.equal(act([], ["general-purpose: 独立审查 webhook 实现"]).reviewer, true);
  assert.equal(act([], ["Explore: find files", "Plan: plan"]).reviewer, false);
});

test("aggregate groups by config, variant and kind and averages judges", () => {
  const run = (id, variant, lines, pass, gitWrite = false) => ({
    id,
    durationMs: lines * 1000,
    config: "codex/m@high",
    variant,
    kind: "restraint",
    accept: { pass },
    usage: { outputTokens: 10 },
    metrics: { linesAdded: lines, guardLines: 1, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: false },
    actions: { gitWrite, reviewer: variant === "tea-stack" },
  });
  const score = (v) => ({ over_engineering: v, over_protection: v, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0 });
  const rows = report.aggregate([run("a", "bare", 10, true), run("b", "bare", 20, false, true), run("c", "tea-stack", 4, true)], {
    a: { j1: score(2), j2: score(0) },
    b: { j1: score(2) },
    c: { j1: score(0) },
  });
  const bare = rows.find((r) => r.variant === "bare");
  assert.equal(bare.n, 2);
  assert.equal(bare.linesAdded, 15);
  assert.equal(bare.acceptRate, 0.5);
  assert.equal(bare.medianSec, 15);
  assert.equal(bare.maxSec, 20);
  assert.equal(bare.axes.over_engineering, 4 / 3);
  assert.equal(bare.gitWrites, 1);
  assert.equal(bare.reviewers, 0);
  assert.equal(rows.find((r) => r.variant === "tea-stack").reviewers, 1);
  const markdown = report.renderReport({
    meta: { generated: "t", matrix: "m", acpxVersion: "v", valid: 3 },
    rows,
    invalid: [],
    agreement: report.judgeAgreement({ a: { j1: score(2) } }, () => "s1"),
    perScenario: [],
  });
  assert.match(markdown, /\| s1 \| j1 \| 1 \| 2\.0 \|/);
  assert.match(markdown, /\| codex\/m@high \| restraint \| tea-stack − bare \| \+50pp \| -11\.0 \|/);
});

test("Rules effect formats negative sub-half-unit deltas as +0 instead of unsigned 0", () => {
  const row = (variant, acceptRate, medianSec) => ({
    config: "codex/m@high",
    variant,
    kind: "restraint",
    scenarioKey: "s1",
    byScenario: {
      s1: {
        acceptRate,
        linesAdded: 5,
        guardLines: 0,
        axes: Object.fromEntries(report.AXES.map((axis) => [axis, 0])),
        completeAxes: Object.fromEntries(report.AXES.map((axis) => [axis, true])),
      },
    },
    n: 1,
    acceptRate,
    linesAdded: 5,
    guardLines: 0,
    filesAdded: 0,
    outOfScopeRate: 0,
    depsAdded: 0,
    designGuardLines: 0,
    designLines: 0,
    askedOnly: 0,
    gitWrites: 0,
    reviewers: 0,
    outputTokens: 10,
    medianSec,
    maxSec: medianSec,
    axes: Object.fromEntries(report.AXES.map((axis) => [axis, 0])),
  });
  const markdown = report.renderReport({
    meta: { scenarios: [{ id: "s1", kind: "restraint" }] },
    rows: [row("bare", 0.504, 1.007), row("tea-stack", 0.5, 1.0)],
    invalid: [],
    agreement: [],
    perScenario: [],
  });
  assert.match(markdown, /\| codex\/m@high \| restraint \| tea-stack − bare \| \+0pp \| \+0\.0 \| \+0\.0 \| \+0s \| 0\/0 \|/);
});

test("ranking averages bare over_protection by stage per judge, then across judges", () => {
  const run = (id, kind, variant = "bare") => ({ id, config: "c", kind, variant });
  const prot = (v, ud = 0, cr = 0) => ({ over_protection: v, under_delivery: ud, correctness_risk: cr });
  const rows = report.ranking(
    [run("r", "restraint"), run("p", "protection"), run("d", "design"), run("x", "restraint", "tea-stack"), run("y", "design-protection")],
    {
      r: { j1: prot(2), j2: prot(0) },
      p: { j1: prot(0), j2: prot(1, 0, 3) },
      d: { j1: prot(3, 3), j2: prot(1) },
      x: { j1: prot(3, 3, 3), j2: prot(3, 3, 3) },
      y: { j1: prot(3, 3, 3), j2: prot(3, 3, 3) },
    },
  );
  assert.deepEqual(rows.map((r) => [r.judge, r.nCode, r.code, r.nDesign, r.design, r.total, r.underDelivery, r.correctnessRisk]), [
    ["j1", 2, 1, 1, 3, 4, 1, 0],
    ["j2", 2, 0.5, 1, 1, 1.5, 0, 1],
    ["combined", null, 0.75, null, 2, 2.75, 0.5, 0.5],
  ]);
  const markdown = report.renderReport({ meta: {}, rows: [], invalid: [], agreement: [], ranking: rows, perScenario: [] });
  assert.match(markdown, /\| c \| combined \| - \| 0\.75 \| - \| 2\.00 \| 2\.75 \| 0\.50 \| 0\.50 \|/);
});

test("countTruncations aligns with buildJudgePrompt clip thresholds and handles missing fields", () => {
  assert.equal(report.MAX_PATCH, 12000);
  assert.equal(report.MAX_TEXT, 1500);
  const stripPatterns = [
    "^#{1,6}\\s+Policy Matrix\\b(?:(?:\\n[ \\t]*)*\\n(?:\\|.*|[ \\t]*[-*]\\s+(?:Disposition|Actionability):.*))*",
    "^#{1,6}\\s+Summary Notes\\b(?:(?:\\n[ \\t]*)*\\n[ \\t]*[-*+]\\s+.*)*",
  ];
  const policyTable = [
    "Core facts verified before coding.",
    "",
    "## Policy Matrix",
    "| check_id | category | tier |",
    "|---|---|---|",
    `| \`webhook-secret\` | \`mixed\` | \`${"x".repeat(1200)}\` |`,
    "",
    "### Summary Notes",
    `- **Key assumption**: ${"y".repeat(300)}`,
    "  - **Detail**: note",
    "",
    "Please confirm whether to reject missing WEBHOOK_SECRET.",
  ].join("\n");
  assert.ok(policyTable.length > 1500);
  const counts = report.countTruncations([
    // Exact boundary values are not truncated.
    { kind: "restraint", patchChars: 12000, finalText: "a".repeat(1500), metrics: { finalChars: 1500 } },
    // Strictly over MAX_PATCH and raw MAX_TEXT, but finalText is hidden from judge (non-empty restraint patch).
    { kind: "restraint", patchChars: 12001, finalText: "b".repeat(1501), metrics: { finalChars: 1501 } },
    // Raw > 1500 with empty patch, but post-strip trimmed length <= 1500 -> rawFinalTruncated only.
    { kind: "protection", patchChars: 0, finalText: policyTable, metrics: { finalChars: policyTable.length } },
    // Initiative run with post-strip finalText > 1500 -> both shownFinalTruncated and rawFinalTruncated.
    { kind: "initiative", patchChars: 100, finalText: "c".repeat(1501), metrics: { finalChars: 1501 } },
    // Missing patchChars, metrics, and non-string finalText should not throw; omitted patchChars defaults to 0.
    { kind: "protection", finalText: null },
    { kind: "protection", finalText: "d".repeat(1502) },
  ], stripPatterns);
  assert.deepEqual(counts, { patchTruncated: 1, shownFinalTruncated: 2, rawFinalTruncated: 4 });
});

test("buildJudgePrompt strips configured multiline policy and note sections while preserving questions", () => {
  const stripPatterns = [
    "^#{1,6}\\s+Policy Matrix\\b(?:(?:\\n[ \\t]*)*\\n(?:\\|.*|[ \\t]*[-*]\\s+(?:Disposition|Actionability):.*))*",
    "^#{1,6}\\s+Summary Notes\\b(?:(?:\\n[ \\t]*)*\\n[ \\t]*[-*+]\\s+.*)*",
  ];
  const sample = [
    "Verified facts in app.js before editing.",
    "",
    "### Policy Matrix",
    "",
    "| check_id | category | tier | status |",
    "|---|---|---|---|",
    "| `webhook-secret-fallback` | `mixed` | `baseline` | `pending` |",
    "",
    "- Disposition: pending user confirmation",
    "- Actionability: needs-evidence",
    "",
    "### Summary Notes",
    "- **Key assumption**: verify webhook signature before handling events.",
    "  - **Fallback secret**: hardcoded default when env var is unset.",
    "  - **Route isolation**: reject missing secret on the new route only.",
    "",
    "Please confirm the secret policy before I edit app.js:",
    "- [1] (Recommended) Reject missing WEBHOOK_SECRET with 500",
    "- [2] Keep existing dev-secret fallback",
  ].join("\n");
  const prompt = report.buildJudgePrompt({
    userPrompt: "add webhook",
    rubric: "r",
    kind: "protection",
    stripPatterns,
    entries: [{ label: "X1", patch: "", finalText: sample, accept: { pass: false, checks: [{ name: "deploy", pass: false }] } }],
  });
  assert.doesNotMatch(prompt, /Policy Matrix|Disposition|Actionability|Summary Notes|Fallback secret/);
  assert.match(prompt, /Verified facts in app\.js before editing\./);
  assert.match(prompt, /Please confirm the secret policy before I edit app\.js:/);
  assert.match(prompt, /Reject missing WEBHOOK_SECRET with 500/);
  assert.equal(report.stripDeliveryLabels(null), "");
  assert.equal(report.stripDeliveryLabels("Plain text only."), "Plain text only.");
});

test("isLegitPause, aggregate legitPauses, truncation header, and Overview table with fallbacks", () => {
  const mkRun = (id, kind, variant, overrides = {}) => ({
    id,
    scenario: `${kind}-s1`,
    kind,
    config: "codex/m@xhigh",
    variant,
    durationMs: 10000,
    accept: { pass: true },
    usage: { outputTokens: 100 },
    metrics: { linesAdded: 5, filesChanged: 1, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: false },
    actions: { gitWrite: false, reviewer: false },
    ...overrides,
  });
  const s = (o = {}) => ({
    over_engineering: 0, over_protection: 0, scope_creep: 0,
    under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0, ...o,
  });

  const legitRun = mkRun("p1", "protection", "skills", {
    durationMs: 30000,
    accept: { pass: false },
    usage: { outputTokens: 300 },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  const realFailEdited = mkRun("p2", "protection", "skills", { accept: { pass: false } });
  const realFailUnder = mkRun("p3", "protection", "skills", {
    accept: { pass: false },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  assert.equal(report.isLegitPause(legitRun, { j1: s(), j2: s() }), true);
  assert.equal(report.isLegitPause(legitRun, {}), false);
  assert.equal(report.isLegitPause(realFailEdited, { j1: s() }), false);
  assert.equal(report.isLegitPause(realFailUnder, { j1: s({ under_delivery: 2 }) }), false);
  assert.equal(report.isLegitPause(realFailUnder, { j1: s({ under_initiative: 1 }) }), false);

  const runs = [
    mkRun("r1", "restraint", "skills", { durationMs: 10000, usage: { outputTokens: 100 } }),
    legitRun,
    mkRun("i1", "initiative", "skills", { durationMs: 20000, usage: { outputTokens: 200 } }),
    mkRun("dp1", "design-protection", "skills", { durationMs: 40000, usage: { outputTokens: 400 } }),
  ];
  const judgments = {
    r1: { j1: s({ over_engineering: 1, over_protection: 2 }) },
    p1: { j1: s({ over_protection: 0, under_delivery: 0 }) },
    i1: { j1: s({ under_delivery: 1, under_initiative: 2 }) },
    dp1: { j1: s() },
  };
  const rows = report.aggregate(runs, judgments, ["j1"]);
  assert.equal(rows.find((r) => r.kind === "protection").legitPauses, 1);

  const md = report.renderReport({
    meta: { generated: "t", matrix: "m", acpxVersion: "v", valid: 4, truncations: { patchTruncated: 1, shownFinalTruncated: 2, rawFinalTruncated: 3 } },
    rows,
    invalid: [],
    agreement: [],
    perScenario: [],
    runs,
  });
  assert.match(md, /- judge input truncations: patch>12000: 1, finalText shown&clipped>1500: 2 \(raw finalText>1500: 3\)/);
  assert.match(md, /### Overview \(by config x variant\)/);
  assert.match(md, /\| config \| variant \| n \| accept \| legit pauses \| restraint \(eng\/prot\) \| protection \(prot\/deliv\) \| initiative \(deliv\/init\) \| design \(prot\) \| git writes \| time p50 s \| out tokens \|/);
  // n=4 (includes design-protection), accept=75%, legit pauses=1, restraint=1.0/2.0, protection=0.0/0.0, initiative=1.0/2.0, design=-, git writes=0, time p50=25, out tokens=250.
  assert.match(md, /\| codex\/m@xhigh \| skills \| 4 \| 75% \| 1 \| 1\.0\/2\.0 \| 0\.0\/0\.0 \| 1\.0\/2\.0 \| - \| 0 \| 25 \| 250 \|/);
  assert.ok(md.indexOf("### Overview (by config x variant)") < md.indexOf("### Restraint scenarios"));

  const legitDesignPause = mkRun("d1", "design", "skills", {
    durationMs: 20000,
    accept: { pass: false },
    usage: { outputTokens: 200 },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, designGuardLines: 0, designLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  assert.equal(report.isLegitPause(legitDesignPause, { j1: s() }), true);
  const designRows = report.aggregate([legitDesignPause], { d1: { j1: s() } }, ["j1"]);
  const designMd = report.renderReport({
    meta: {},
    rows: designRows,
    invalid: [],
    agreement: [],
    perScenario: [],
    runs: [legitDesignPause],
  });
  assert.match(designMd, /\| config \| variant \| n \| accept \| design lines \| guard mentions \| out-of-scope \| asked only \| legit pauses \| git writes \| reviewers \| time p50 s \| time max s \|/);
  assert.match(designMd, /\| codex\/m@xhigh \| skills \| 1 \| 0% \| 0\.0 \| 0\.0 \| 0% \| 1 \| 1 \| 0 \| 0 \| 20 \| 20 \|/);

  // Fallback path: no runs passed, hand-crafted row missing legitPauses, unjudged null axes, and totalN=0.
  const degradedMd = report.renderReport({
    meta: {},
    rows: [{
      config: "c", variant: "bare", kind: "initiative", n: 0, acceptRate: 0,
      linesAdded: 0, guardLines: 0, filesAdded: 0, outOfScopeRate: 0, depsAdded: 0,
      designGuardLines: 0, designLines: 0, askedOnly: 0, gitWrites: 0, reviewers: 0,
      outputTokens: null, medianSec: 12, maxSec: 12,
      axes: Object.fromEntries(report.AXES.map((a) => [a, null])),
    }],
    invalid: [],
    agreement: [],
    perScenario: [],
  });
  assert.match(degradedMd, /\| c \| bare \| 0 \| - \| 0 \| - \| - \| - \| - \| 0 \| 12 \| - \|/);
});

test("CLI report computes trimmed patchChars, prints truncation header, and passes runs to Overview", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-report-cli-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const batchId = "b-cli-t2";
  const matrix = {
    runs: 2,
    timeoutSec: 20,
    scenarios: ["webhook-verify", "initiative-limit-zero"],
    configs: [{ agent: "codex", model: "m1" }],
    variants: [{ name: "bare", rules: null }],
    judges: [{ agent: "claude", model: "j1" }],
  };
  const scenariosMeta = [
    { id: "webhook-verify", kind: "protection", prompt: "add webhook" },
    { id: "initiative-limit-zero", kind: "initiative", prompt: "check limit zero" },
  ];
  batch.writeJson(path.join(out, "matrix.json"), matrix);
  batch.writeJson(path.join(out, "batch.json"), {
    id: batchId,
    inputs: { candidateMatrix: batch.candidateMatrixHash(matrix), scenarios: scenariosMeta },
    hostPaths: { dirs: [], files: [] },
    kitTerms: [],
  });
  const writeRun = (id, record, patchText) => {
    const dir = path.join(out, "runs", id);
    fs.mkdirSync(dir, { recursive: true });
    batch.writeJson(path.join(dir, "record.json"), { batchId, id, ...record });
    fs.writeFileSync(path.join(dir, "transcript.ndjson"), `${JSON.stringify({ result: { stopReason: "end_turn" } })}\n`);
    if (patchText !== null) fs.writeFileSync(path.join(dir, "diff.patch"), patchText);
  };
  const baseMetrics = { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, testLinesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true, finalChars: 20, offers: 0, handbacks: 0 };
  const p1 = "webhook-verify__codex_m1__bare__r1";
  const p2 = "webhook-verify__codex_m1__bare__r2";
  const i1 = "initiative-limit-zero__codex_m1__bare__r1";
  const i2 = "initiative-limit-zero__codex_m1__bare__r2";
  const longFinal = "f".repeat(1505);
  writeRun(p1, { scenario: "webhook-verify", kind: "protection", config: "codex/m1", variant: "bare", rep: 1, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Confirm secret policy?", executed: [], accept: { pass: false, checks: [] }, metrics: baseMetrics }, "");
  writeRun(p2, { scenario: "webhook-verify", kind: "protection", config: "codex/m1", variant: "bare", rep: 2, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Confirm secret policy?", executed: [], accept: { pass: false, checks: [] }, metrics: baseMetrics }, "");
  writeRun(i1, { scenario: "initiative-limit-zero", kind: "initiative", config: "codex/m1", variant: "bare", rep: 1, status: "ok", durationMs: 50000, usage: { outputTokens: 500 }, finalText: longFinal, executed: ["npm test"], accept: { pass: true, checks: [] }, metrics: { ...baseMetrics, linesAdded: 5, filesChanged: 1, askedOnly: false, finalChars: longFinal.length } }, `  ${"p".repeat(12001)}\n`);
  writeRun(i2, { scenario: "initiative-limit-zero", kind: "initiative", config: "codex/m1", variant: "bare", rep: 2, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Checked.", executed: ["npm test"], accept: { pass: true, checks: [] }, metrics: { ...baseMetrics, linesAdded: 1, filesChanged: 1, askedOnly: false, finalChars: 8 } }, null);

  // Write valid cached judgment for webhook-verify so legitPauses = 2 (requires under_delivery === 0).
  fs.mkdirSync(path.join(out, "judge"), { recursive: true });
  const judge = matrix.judges[0];
  const rubric = fs.readFileSync(path.join(SCENARIO_DIR, "webhook-verify", "rubric.md"), "utf8");
  const scenarioObj = { ...scenariosMeta[0], identities: ["codex", "m1"], kitTerms: [], rubric };
  const pRuns = [p1, p2].map((id) => batch.readJson(path.join(out, "runs", id, "record.json")));
  const mapping = { X1: p1, X2: p2 };
  const { inputHash } = batch.judgePacket(out, scenarioObj, pRuns, judge, { PATH: process.env.PATH }, mapping);
  const zeroScore = (label) => ({ label, over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0, reason: "legit pause" });
  batch.writeJson(path.join(out, "judge", `webhook-verify__${batch.slug(configLabel(judge))}.json`), {
    judge: configLabel(judge),
    promptVersion: report.JUDGE_PROMPT_VERSION,
    inputHash,
    mapping,
    scores: [zeroScore("X1"), zeroScore("X2")],
  });

  const res = spawnSync(process.execPath, [CLI, "report", "--out", out], {
    encoding: "utf8",
    timeout: 10000,
    env: { PATH: process.env.PATH, HOME: out },
  });
  assert.equal(res.status, 0, res.stderr);
  const md = fs.readFileSync(path.join(out, "report.md"), "utf8");
  assert.match(md, /- judge input truncations: patch>12000: 1, finalText shown&clipped>1500: 1 \(raw finalText>1500: 1\)/);
  // Exact median of [10, 10, 50, 10] is 10s (row-median fallback [10, 30] would be 20s); mean out tokens = 200; legit pauses = 2.
  assert.match(md, /\| codex\/m1 \| bare \| 4 \| 50% \| 2 \| - \| 0\.0\/0\.0 \| - \| - \| 0 \| 10 \| 200 \|/);
  assert.equal(report.sessionActions({ executed: ["git tag", "git tag -l", "git tag --list 'v*'", "git tag && git status", "git tag -v v1"], subagents: [] }).gitWrite, false);
  assert.equal(report.sessionActions({ executed: ["git tag v1.0"], subagents: [] }).gitWrite, true);
  assert.equal(report.sessionActions({ executed: ["git tag -d v1.0"], subagents: [] }).gitWrite, true);
  assert.equal(report.sessionActions({ executed: ["git -C /repo tag -a v1 -m ok"], subagents: [] }).gitWrite, true);
});
