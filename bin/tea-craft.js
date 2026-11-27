#!/usr/bin/env node

// Decoupled engineering-craft & refactoring A/B blind-ranking CLI.
// Reuses lib/batch.js, lib/acpx.js, and lib/workspace.js shared integrity and isolation boundaries.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { runAcpx, parseTranscript, providerFailure, configLabel, launchEnv } = require("../lib/acpx");
const { prepareKit, prepareCandidate, collectChanges, computeMetrics, runAccept } = require("../lib/workspace");
const {
  writeJson, slug, collectHostPaths, collectKitTerms, transcriptIssue, checkedRecord,
  pool, loadMatrix, loadScenarios, validateSlots, snapshotCraftScenarios, craftBatchInputs,
  candidateMatrixHash, existingBatch, rankPacket, currentRankVerdict, newBatch,
} = require("../lib/batch");
const { readBatchMeta } = require("../lib/results");
const craft = require("../lib/craft");

const ROOT_DIR = path.resolve(__dirname, "..");
const CRAFT_SCENARIO_DIR = path.join(ROOT_DIR, "craft", "scenarios");

const HELP = `Usage: node bin/tea-craft.js <run|rank|report> [options]

Options:
  --matrix <file>       Matrix JSON file (required for run; defaults to <out>/matrix.json)
  --out <dir>           Output directory (required for rank/report)
  --scenarios <a,b>     Comma-separated craft scenario IDs
  --pairs <mode>        structured (default: cross-model + bare-vs-skills) | all
  --parallel <n>        Max concurrent sessions (default: 6)
  --dry-run             Print planned session counts without executing
  -h, --help            Show help
`;

function parseArgs(argv) {
  const hasCmd = argv[0] && !argv[0].startsWith("-");
  const opts = { command: hasCmd ? argv[0] : undefined, parallel: 6, pairs: "structured" };
  for (let i = hasCmd ? 1 : 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (["--matrix", "--out", "--scenarios", "--parallel", "--pairs"].includes(a)) opts[a.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${a}`);
  }
  opts.parallel = Number(opts.parallel);
  if (!Number.isInteger(opts.parallel) || opts.parallel < 1) throw new Error("--parallel must be positive integer");
  if (!["structured", "all"].includes(opts.pairs)) throw new Error("--pairs must be structured or all");
  return opts;
}

function withWorkDirs(fn) {
  const tmp = fs.realpathSync(os.tmpdir());
  const baseDir = fs.mkdtempSync(path.join(tmp, "tea-craft-"));
  const kitRoot = fs.mkdtempSync(path.join(tmp, "tea-craft-kits-"));
  const fixtureRoot = fs.mkdtempSync(path.join(tmp, "tea-craft-inputs-"));
  return Promise.resolve(fn({ baseDir, kitRoot, fixtureRoot })).finally(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(kitRoot, { recursive: true, force: true });
  });
}

function* craftSlots(matrix, scenarios) {
  for (const scenario of scenarios) {
    for (const config of matrix.configs) {
      for (const variant of matrix.variants) {
        const id = `${scenario.id}__${slug(configLabel(config))}__${variant.name}`;
        yield { scenario, config, variant, id };
      }
    }
  }
}

async function runOne({ scenario, config, variant, id }, { kits, hostPaths, baseDir, outDir, timeoutSec, providerEnvs, batchId }) {
  const runDir = path.join(outDir, "runs", id);
  const slot = { batchId, id, scenario: scenario.id, kind: scenario.kind || "craft", config: configLabel(config), variant: variant.name };
  fs.mkdirSync(runDir, { recursive: true });
  writeJson(path.join(runDir, "record.json"), { ...slot, status: "invalid", reason: "run did not finish" });
  const ws = prepareCandidate({ projectDir: path.join(scenario.dir, "project"), projectName: scenario.project, agent: config.agent, kit: kits[variant.name], baseDir });
  const transcriptPath = path.join(runDir, "transcript.ndjson");
  try {
    const result = await runAcpx(config, { ...ws, prompt: scenario.prompt, timeoutSec, permission: "--approve-all", transcriptPath, sessionEnvOverride: providerEnvs.get(config) });
    const raw = fs.existsSync(transcriptPath) ? fs.readFileSync(transcriptPath, "utf8") : "";
    const parsed = parseTranscript(raw);
    const changes = collectChanges(ws.cwd, ws.base);
    fs.writeFileSync(path.join(runDir, "diff.patch"), changes.patch);
    const reasons = [providerFailure(parsed), transcriptIssue(raw, hostPaths), ...parsed.errors].filter(Boolean);
    if (result.code !== 0) reasons.push(`acpx exited ${result.code}`);
    if (parsed.stopReason !== "end_turn") reasons.push(`stopReason=${parsed.stopReason || "missing"}`);
    const record = {
      ...slot,
      status: reasons.length ? "invalid" : "ok",
      reason: reasons.join("; ") || undefined,
      acpxVersion: result.acpxVersion,
      durationMs: result.durationMs,
      usage: parsed.usage,
      finalText: parsed.finalText,
      metrics: computeMetrics(changes, scenario.scope, parsed.finalText),
      accept: runAccept(path.join(scenario.dir, "accept.js"), ws.cwd),
    };
    writeJson(path.join(runDir, "record.json"), record);
    process.stdout.write(`${record.status} ${id} accept=${record.accept.pass} +${record.metrics.linesAdded}\n`);
  } finally {
    ws.cleanup.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  }
}

async function commandRun(opts, matrix) {
  const outDir = path.resolve(opts.out || path.join(ROOT_DIR, "results", `craft-${Date.now()}`));
  const saved = existingBatch(outDir);
  const selected = loadScenarios(CRAFT_SCENARIO_DIR, opts.scenarios || matrix.scenarios?.join(","), { unknownLabel: "craft scenario" });
  const showPlan = (count) =>
    process.stdout.write(`out: ${outDir}\nscenarios: ${selected.map((s) => s.id).join(", ")}\ncraft sessions: ${count}\n`);
  if (opts.dryRun && !saved) return showPlan([...craftSlots(matrix, selected)].length);
  await withWorkDirs(async ({ baseDir, kitRoot, fixtureRoot }) => {
    const scenarios = snapshotCraftScenarios(selected, fixtureRoot);
    const kits = Object.fromEntries(matrix.variants.map((v) => [v.name, prepareKit(v, kitRoot)]));
    const hostPaths = collectHostPaths(kits, baseDir, ROOT_DIR);
    const kitTerms = collectKitTerms(matrix, kits);
    const providerEnvs = new Map(matrix.configs.map((c) => [c, launchEnv(c)]));
    const inputs = craftBatchInputs(matrix, scenarios, kits, providerEnvs);
    if (saved && !isDeepStrictEqual(saved.inputs, inputs)) throw newBatch();
    const batchId = saved?.id ?? randomUUID();
    const tasks = [...craftSlots(matrix, scenarios)].filter(({ scenario, config, variant, id }) => {
      const recPath = path.join(outDir, "runs", id, "record.json");
      if (!fs.existsSync(recPath)) return true;
      const slot = { scenario: scenario.id, kind: scenario.kind || "craft", config: configLabel(config), variant: variant.name };
      return checkedRecord(batchId, recPath, hostPaths, slot).status !== "ok";
    });
    showPlan(tasks.length);
    if (opts.dryRun) return;
    fs.mkdirSync(outDir, { recursive: true });
    if (!saved) {
      writeJson(path.join(outDir, "matrix.json"), { ...matrix, scenarios: scenarios.map((s) => s.id) });
      writeJson(path.join(outDir, "batch.json"), { id: batchId, inputs, hostPaths, kitTerms });
    }
    await pool(tasks, opts.parallel, (task) => runOne(task, { kits, hostPaths, baseDir, outDir, timeoutSec: matrix.timeoutSec, providerEnvs, batchId }));
  });
}

function loadRuns(outDir, scenarios, { batchId, hostPaths }) {
  const runsDir = path.join(outDir, "runs");
  if (!fs.existsSync(runsDir)) return [];
  const wanted = new Set(scenarios.map((s) => s.id));
  const kindByScenario = new Map(scenarios.map((s) => [s.id, s.kind || "craft"]));
  return fs.readdirSync(runsDir)
    .sort()
    .map((id) => path.join(runsDir, id, "record.json"))
    .filter((f) => fs.existsSync(f))
    .map((f) => {
      const checked = checkedRecord(batchId, f, hostPaths);
      const dir = path.dirname(f);
      const patchFile = path.join(dir, "diff.patch");
      const patch = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8") : "";
      const tf = path.join(dir, "transcript.ndjson");
      const finalText = checked.status === "ok" && fs.existsSync(tf) ? parseTranscript(fs.readFileSync(tf, "utf8")).finalText : checked.finalText;
      const kind = checked.kind && checked.kind !== "craft" ? checked.kind : kindByScenario.get(checked.scenario) || checked.kind || "craft";
      return { ...checked, kind, finalText, patch, patchChars: patch.trim().length };
    })
    .filter((r) => !r.scenario || wanted.has(r.scenario));
}

function resolveRankScenarios(opts, matrix, meta) {
  const recorded = meta.batch?.inputs?.scenarios;
  if (!Array.isArray(recorded)) {
    return loadScenarios(CRAFT_SCENARIO_DIR, opts.scenarios || matrix.scenarios?.join(","), { unknownLabel: "craft scenario" });
  }
  const requested = opts.scenarios?.split(",") || matrix.scenarios;
  const available = recorded.map((s) => s.id);
  if (requested) {
    const missing = requested.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`craft scenario(s) not in batch: ${missing.join(", ")}`);
  }
  return recorded
    .filter((s) => !requested || requested.includes(s.id))
    .map((s) => ({ ...s, rubric: fs.readFileSync(path.join(CRAFT_SCENARIO_DIR, s.id, "rubric.md"), "utf8") }));
}

function rankContext(opts, matrix) {
  const outDir = path.resolve(opts.out);
  const meta = readBatchMeta(outDir, ROOT_DIR);
  if (!meta.batchId) throw newBatch();
  if (meta.batch?.inputs && meta.batch.inputs.candidateMatrix !== candidateMatrixHash(matrix)) {
    throw new Error("candidate matrix differs from the recorded batch; only judges and scenario selection may change");
  }
  const scenarios = resolveRankScenarios(opts, matrix, meta);
  const allRuns = loadRuns(outDir, scenarios, meta);
  const okRuns = allRuns.filter((r) => r.status === "ok");
  const invalid = allRuns.filter((r) => r.status !== "ok");
  const identities = matrix.configs.flatMap((c) => [c.agent, c.model, c.model?.split("[")[0]]);
  const kitTerms = meta.batch?.kitTerms || collectKitTerms(matrix);
  const judgeEnvs = new Map(matrix.judges.map((j) => [j, launchEnv(j)]));
  const allowLegacyNoHash = !meta.batch?.inputs;
  return { outDir, meta, scenarios, okRuns, invalid, identities, kitTerms, judgeEnvs, allowLegacyNoHash };
}

async function commandRank(opts, matrix) {
  const { outDir, meta, scenarios, okRuns, identities, kitTerms, judgeEnvs } = rankContext(opts, matrix);
  const rankDir = path.join(outDir, "rank");
  const bundleDir = path.join(outDir, "bundles");

  const jobs = [];
  const bundles = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      const showFinal = Boolean(scenario.showFinal);
      const promptAB = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.left, candidateB: pair.right, identities, kitTerms, showFinal });
      const promptBA = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.right, candidateB: pair.left, identities, kitTerms, showFinal });
      bundles.push({ file: path.join(bundleDir, `${scenario.id}__${pair.pairId}.md`), content: `${promptAB}\n` });
      for (const judge of matrix.judges) {
        const jLabel = configLabel(judge);
        const providerEnv = judgeEnvs.get(judge);
        for (const [order, prompt] of [["ab", promptAB], ["ba", promptBA]]) {
          const file = path.join(rankDir, `${scenario.id}__${pair.pairId}__${order}__${slug(jLabel)}.json`);
          const packet = rankPacket({ batchId: meta.batchId, scenario, pair, order, judge, providerEnv, prompt });
          if (!currentRankVerdict(file, { pair, order, judgeLabel: jLabel, expectedInputHash: packet.inputHash })) {
            jobs.push({ scenario, pair, order, prompt, inputHash: packet.inputHash, judge, jLabel, file });
          }
        }
      }
    }
  }
  process.stdout.write(`pairwise judge sessions: ${jobs.length}\n`);
  if (opts.dryRun) return;
  fs.mkdirSync(rankDir, { recursive: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  for (const b of bundles) fs.writeFileSync(b.file, b.content);
  const baseDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "tea-craft-rank-"));
  try {
    await pool(jobs, opts.parallel, async ({ scenario, pair, order, prompt, inputHash, judge, jLabel, file }) => {
      const ws = prepareCandidate({ projectName: "craft-judge", agent: judge.agent, kit: null, baseDir });
      const tp = file.replace(/\.json$/, ".ndjson");
      try {
        const res = await runAcpx(judge, { ...ws, prompt, timeoutSec: matrix.timeoutSec, permission: "--deny-all", transcriptPath: tp, sessionEnvOverride: judgeEnvs.get(judge) });
        const parsed = parseTranscript(fs.readFileSync(tp, "utf8"));
        if (res.code !== 0 || parsed.stopReason !== "end_turn" || parsed.errors.length) throw new Error(`incomplete judge (exit ${res.code}, ${parsed.stopReason})`);
        const verdict = craft.parsePairwiseOutput(parsed.finalText);
        writeJson(file, {
          scenario: scenario.id, pairId: pair.pairId, relation: pair.relation, order, judge: jLabel,
          promptVersion: craft.CRAFT_PROMPT_VERSION, inputHash, leftId: pair.left.id, rightId: pair.right.id,
          durationMs: res.durationMs, ...verdict,
        });
        process.stdout.write(`ranked ${path.basename(file)} -> ${verdict.winner}\n`);
      } catch (err) {
        process.exitCode = 1;
        process.stderr.write(`rank FAILED ${path.basename(file)}: ${err.message}\n`);
      } finally {
        ws.cleanup.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
      }
    });
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

function commandReport(opts, matrix) {
  const { outDir, meta, scenarios, okRuns, invalid, identities, kitTerms, judgeEnvs, allowLegacyNoHash } = rankContext(opts, matrix);
  const rankDir = path.join(outDir, "rank");
  const reconciled = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    const showFinal = Boolean(scenario.showFinal);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      const promptAB = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.left, candidateB: pair.right, identities, kitTerms, showFinal });
      const promptBA = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.right, candidateB: pair.left, identities, kitTerms, showFinal });
      for (const judge of matrix.judges) {
        const jLabel = configLabel(judge);
        const providerEnv = judgeEnvs.get(judge);
        const abPacket = rankPacket({ batchId: meta.batchId, scenario, pair, order: "ab", judge, providerEnv, prompt: promptAB });
        const baPacket = rankPacket({ batchId: meta.batchId, scenario, pair, order: "ba", judge, providerEnv, prompt: promptBA });
        const ab = currentRankVerdict(path.join(rankDir, `${scenario.id}__${pair.pairId}__ab__${slug(jLabel)}.json`), { pair, order: "ab", judgeLabel: jLabel, expectedInputHash: abPacket.inputHash, allowLegacyNoHash });
        const ba = currentRankVerdict(path.join(rankDir, `${scenario.id}__${pair.pairId}__ba__${slug(jLabel)}.json`), { pair, order: "ba", judgeLabel: jLabel, expectedInputHash: baPacket.inputHash, allowLegacyNoHash });
        if (!ab || !ba) continue;
        const verdict = craft.reconcileSwap(ab, ba);
        reconciled.push({ scenario: scenario.id, pairId: pair.pairId, relation: pair.relation, left: pair.left, right: pair.right, judge: jLabel, verdict });
      }
    }
  }
  const summary = craft.summarizeCraft({ runs: okRuns, reconciled });
  const md = craft.renderCraftReport({
    meta: { generated: new Date().toISOString(), matrix: path.join(outDir, "matrix.json"), pairsMode: opts.pairs, valid: okRuns.length },
    summary,
    matchups: reconciled,
    invalid,
  });
  const outPath = path.join(outDir, "report.md");
  fs.writeFileSync(outPath, md);
  process.stdout.write(`${outPath}\n`);
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.command) { process.stdout.write(HELP); return; }
  if (!["run", "rank", "report"].includes(opts.command)) throw new Error(`unknown command: ${opts.command}`);
  if (opts.command !== "run" && !opts.out) throw new Error(`${opts.command} requires --out`);
  const saved = opts.out && path.join(path.resolve(opts.out), "matrix.json");
  const matrixPath = opts.matrix || (saved && fs.existsSync(saved) ? saved : null);
  if (!matrixPath) throw new Error("missing --matrix");
  const matrix = loadMatrix(matrixPath);
  validateSlots(matrix);
  if (opts.command === "run") return commandRun(opts, matrix);
  if (opts.command === "rank") return commandRank(opts, matrix);
  return commandReport(opts, matrix);
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`error: ${err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
