#!/usr/bin/env node

// Decoupled engineering-craft & refactoring A/B blind-ranking CLI.
// Reuses lib/batch.js, lib/acpx.js, lib/workspace.js, and lib/runner.js shared boundaries.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { runAcpx, parseTranscript, configLabel, launchEnv } = require("../lib/acpx");
const { prepareKit, prepareCandidate } = require("../lib/workspace");
const { withWorkDirs, probe, runCandidate } = require("../lib/runner");
const { collectIdentities } = require("../lib/redact");
const {
  writeJson, slug, collectHostPaths, collectKitTerms, collectStripPatterns, checkedRecord,
  pool, loadMatrix, loadScenarios, validateSlots, snapshotCraftScenarios, craftBatchInputs,
  canExtendCraftBatch, candidateMatrixHash, existingBatch, rankPacket, currentRankVerdict, newBatch,
} = require("../lib/batch");
const { readBatchMeta } = require("../lib/results");
const craft = require("../lib/craft");

const ROOT_DIR = path.resolve(__dirname, "..");
const CRAFT_SCENARIO_DIR = path.join(ROOT_DIR, "craft", "scenarios");

const HELP = `Usage: node bin/tea-craft.js <probe|run|rank|report> [options]

Options:
  --matrix <file>         Matrix JSON file (required for probe/run; defaults to <out>/matrix.json)
  --out <dir>             Output directory (required for probe/rank/report)
  --scenarios <a,b>       Comma-separated craft scenario IDs
  --scenarios-dir <dir>   External craft scenario root (default: matrix "scenariosDir", else craft/scenarios/)
  --pairs <mode>          structured (default: cross-model + bare-vs-skills) | all
  --parallel <n>          Max concurrent sessions (default: 6)
  --probe                 run: execute isolation probe before candidate sessions
  --extend-configs        run: add new configs to an existing batch when shared baseline matches
  --dry-run               Print planned session counts without executing
  -h, --help              Show help
`;

function parseArgs(argv) {
  const hasCmd = argv[0] && !argv[0].startsWith("-");
  const opts = { command: hasCmd ? argv[0] : undefined, parallel: 6, pairs: "structured" };
  for (let i = hasCmd ? 1 : 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--probe") opts.probe = true;
    else if (a === "--extend-configs") opts.extendConfigs = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--scenarios-dir") opts.scenariosDir = argv[(i += 1)];
    else if (["--matrix", "--out", "--scenarios", "--parallel", "--pairs"].includes(a)) opts[a.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${a}`);
  }
  opts.parallel = Number(opts.parallel);
  if (!Number.isInteger(opts.parallel) || opts.parallel < 1) throw new Error("--parallel must be positive integer");
  if (!["structured", "all"].includes(opts.pairs)) throw new Error("--pairs must be structured or all");
  return opts;
}

function resolveScenarioDir(opts, matrix) {
  return path.resolve(opts.scenariosDir || matrix.scenariosDir || CRAFT_SCENARIO_DIR);
}

function* craftSlots(matrix, scenarios) {
  const reps = Number.isInteger(matrix.runs) && matrix.runs > 1 ? matrix.runs : 1;
  for (const scenario of scenarios) {
    for (const config of matrix.configs) {
      for (const variant of matrix.variants) {
        for (let rep = 1; rep <= reps; rep += 1) {
          const suffix = reps > 1 ? `__r${rep}` : "";
          const id = `${scenario.id}__${slug(configLabel(config))}__${variant.name}${suffix}`;
          yield reps > 1 ? { scenario, config, variant, rep, id } : { scenario, config, variant, id };
        }
      }
    }
  }
}

function persistCraftBatch(outDir, { matrix, scenarios, scenarioDir, batchId, inputs, hostPaths, kitTerms, stripPatterns, saved }) {
  const mergedKitTerms = [...new Set([...(saved?.kitTerms || []), ...kitTerms])];
  const mergedStripPatterns = [...new Set([...(saved?.stripPatterns || []), ...stripPatterns])];
  writeJson(path.join(outDir, "matrix.json"), { ...matrix, scenarios: scenarios.map((s) => s.id), ...(scenarioDir !== CRAFT_SCENARIO_DIR ? { scenariosDir: scenarioDir } : {}) });
  writeJson(path.join(outDir, "batch.json"), {
    id: batchId, inputs, hostPaths, kitTerms: mergedKitTerms,
    ...(mergedStripPatterns.length ? { stripPatterns: mergedStripPatterns } : {}),
  });
}

function mergeHostPaths(saved, rawHostPaths) {
  if (!saved) return rawHostPaths;
  return {
    dirs: [...new Set([...(saved.hostPaths?.dirs || []), ...rawHostPaths.dirs])].sort(),
    files: [...new Set([...(saved.hostPaths?.files || []), ...rawHostPaths.files])].sort(),
  };
}

function resolveCraftExtend(saved, inputs, opts) {
  if (!saved || isDeepStrictEqual(saved.inputs, inputs)) return false;
  if (opts.extendConfigs && canExtendCraftBatch(saved.inputs, inputs)) return true;
  throw newBatch();
}

function selectPendingCraftTasks(outDir, matrix, scenarios, batchId, hostPaths) {
  return [...craftSlots(matrix, scenarios)].filter(({ scenario, config, variant, rep, id }) => {
    const recPath = path.join(outDir, "runs", id, "record.json");
    if (!fs.existsSync(recPath)) return true;
    const slot = { scenario: scenario.id, kind: scenario.kind || "craft", config: configLabel(config), variant: variant.name, ...(rep !== undefined ? { rep } : {}) };
    return checkedRecord(batchId, recPath, hostPaths, slot).status !== "ok";
  });
}

async function commandRun(opts, matrix) {
  const outDir = path.resolve(opts.out || path.join(ROOT_DIR, "results", `craft-${Date.now()}`));
  const scenarioDir = resolveScenarioDir(opts, matrix);
  const saved = existingBatch(outDir);
  const selected = loadScenarios(scenarioDir, opts.scenarios || matrix.scenarios?.join(","), { unknownLabel: "craft scenario" });
  const showPlan = (count) =>
    process.stdout.write(`out: ${outDir}\nscenarios: ${selected.map((s) => s.id).join(", ")}\ncraft sessions: ${count}\n`);
  if (opts.dryRun && !saved && opts.command === "run") return showPlan([...craftSlots(matrix, selected)].length);
  await withWorkDirs("tea-craft", async ({ baseDir, kitRoot, fixtureRoot }) => {
    const scenarios = snapshotCraftScenarios(selected, fixtureRoot);
    const kits = Object.fromEntries(matrix.variants.map((v) => [v.name, prepareKit(v, kitRoot)]));
    const hostPaths = mergeHostPaths(saved, collectHostPaths(kits, baseDir, ROOT_DIR));
    const kitTerms = collectKitTerms(matrix, kits);
    const stripPatterns = collectStripPatterns(matrix, kits);
    const providerEnvs = new Map(matrix.configs.map((c) => [c, launchEnv(c)]));
    const inputs = craftBatchInputs(matrix, scenarios, kits, providerEnvs);
    const extending = resolveCraftExtend(saved, inputs, opts);
    const batchId = saved?.id ?? randomUUID();
    const tasks = selectPendingCraftTasks(outDir, matrix, scenarios, batchId, hostPaths);
    if (opts.command === "run") showPlan(tasks.length);
    if (opts.dryRun) return;
    const probeDir = path.join(outDir, "probe");
    fs.mkdirSync(probeDir, { recursive: true });
    if (opts.command === "probe" || opts.probe) {
      const failures = await probe(matrix, kits, baseDir, probeDir, opts.parallel, providerEnvs);
      if (failures.length) throw new Error(`isolation probe failed: ${failures.join(", ")}`);
    }
    if (!saved || extending) {
      persistCraftBatch(outDir, { matrix, scenarios, scenarioDir, batchId, inputs, hostPaths, kitTerms, stripPatterns, saved });
    }
    if (opts.command === "run") {
      await pool(tasks, opts.parallel, (task) => runCandidate(task, {
        kits, hostPaths, baseDir, outDir, timeoutSec: matrix.timeoutSec, providerEnvs, batchId,
        defaultKind: "craft", allowUnsafeSandbox: Boolean(matrix.allowUnsafeSandbox),
      }));
    }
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

function resolveRankScenarios(opts, matrix, meta, scenarioDir) {
  const recorded = meta.batch?.inputs?.scenarios;
  if (!Array.isArray(recorded)) {
    return loadScenarios(scenarioDir, opts.scenarios || matrix.scenarios?.join(","), { unknownLabel: "craft scenario" });
  }
  const requested = opts.scenarios?.split(",") || matrix.scenarios;
  const available = recorded.map((s) => s.id);
  if (requested) {
    const missing = requested.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`craft scenario(s) not in batch: ${missing.join(", ")}`);
  }
  return recorded
    .filter((s) => !requested || requested.includes(s.id))
    .map((s) => ({ ...s, rubric: fs.readFileSync(path.join(scenarioDir, s.id, "rubric.md"), "utf8") }));
}

function rankContext(opts, matrix) {
  const outDir = path.resolve(opts.out);
  const scenarioDir = resolveScenarioDir(opts, matrix);
  const meta = readBatchMeta(outDir, ROOT_DIR);
  if (!meta.batchId) throw newBatch();
  if (meta.batch?.inputs && meta.batch.inputs.candidateMatrix !== candidateMatrixHash(matrix)) {
    throw new Error("candidate matrix differs from the recorded batch; only judges and scenario selection may change");
  }
  const scenarios = resolveRankScenarios(opts, matrix, meta, scenarioDir);
  const allRuns = loadRuns(outDir, scenarios, meta);
  const okRuns = allRuns.filter((r) => r.status === "ok");
  const invalid = allRuns.filter((r) => r.status !== "ok");
  const identities = collectIdentities(matrix.configs);
  const kitTerms = meta.batch?.kitTerms || collectKitTerms(matrix);
  const stripPatterns = meta.batch?.stripPatterns || collectStripPatterns(matrix);
  const judgeEnvs = new Map(matrix.judges.map((j) => [j, launchEnv(j)]));
  const allowLegacyNoHash = !meta.batch?.inputs;
  return { outDir, meta, scenarios, okRuns, invalid, identities, kitTerms, stripPatterns, judgeEnvs, allowLegacyNoHash };
}

async function runPairwiseJob(job, { matrix, baseDir, judgeEnvs }) {
  const { scenario, pair, order, prompt, inputHash, judge, jLabel, file } = job;
  const ws = prepareCandidate({
    projectName: "craft-judge",
    agent: judge.agent,
    kit: null,
    baseDir,
    allowUnsafeSandbox: Boolean(judge.allowUnsafeSandbox || matrix.allowUnsafeSandbox),
  });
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
}

async function commandRank(opts, matrix) {
  const { outDir, meta, scenarios, okRuns, identities, kitTerms, stripPatterns, judgeEnvs } = rankContext(opts, matrix);
  const rankDir = path.join(outDir, "rank");
  const bundleDir = path.join(outDir, "bundles");
  const jobs = [];
  const bundles = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      const showFinal = Boolean(scenario.showFinal);
      const promptAB = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.left, candidateB: pair.right, identities, kitTerms, showFinal, stripPatterns });
      const promptBA = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.right, candidateB: pair.left, identities, kitTerms, showFinal, stripPatterns });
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
    await pool(jobs, opts.parallel, (job) => runPairwiseJob(job, { matrix, baseDir, judgeEnvs }));
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

function commandReport(opts, matrix) {
  const { outDir, meta, scenarios, okRuns, invalid, identities, kitTerms, stripPatterns, judgeEnvs, allowLegacyNoHash } = rankContext(opts, matrix);
  const rankDir = path.join(outDir, "rank");
  const reconciled = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    const showFinal = Boolean(scenario.showFinal);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      const promptAB = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.left, candidateB: pair.right, identities, kitTerms, showFinal, stripPatterns });
      const promptBA = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.right, candidateB: pair.left, identities, kitTerms, showFinal, stripPatterns });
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
  if (!["probe", "run", "rank", "report"].includes(opts.command)) throw new Error(`unknown command: ${opts.command}`);
  if (opts.command !== "run" && !opts.out) throw new Error(`${opts.command} requires --out`);
  const saved = opts.out && path.join(path.resolve(opts.out), "matrix.json");
  const matrixPath = opts.matrix || (saved && fs.existsSync(saved) ? saved : null);
  if (!matrixPath) throw new Error("missing --matrix");
  const matrix = loadMatrix(matrixPath);
  validateSlots(matrix);
  if (opts.command === "run" || opts.command === "probe") return commandRun(opts, matrix);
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
