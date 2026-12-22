#!/usr/bin/env node

// Model tendency eval: run fixed coding and design scenarios across agents,
// models, reasoning efforts, and external rule/skill kits through acpx, then
// blind-grade over-engineering, over-protection, scope creep, under-delivery,
// and under-initiative.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const {
  readJson, writeJson, slug, defaultHostPaths, collectHostPaths, collectKitTerms,
  collectStripPatterns, checkedRecord, pool, loadMatrix, loadScenarios, snapshotScenarios,
  validateSlots, batchInputs, candidateMatrixHash, existingBatch, currentJudgment,
  judgePacket, newBatch,
} = require("../lib/batch");
const { configLabel, runAcpx, parseTranscript, launchEnv } = require("../lib/acpx");
const { prepareKit, prepareCandidate } = require("../lib/workspace");
const { withWorkDirs, probe, runCandidate } = require("../lib/runner");
const { collectIdentities } = require("../lib/redact");
const report = require("../lib/report");

const ROOT_DIR = path.resolve(__dirname, "..");
const SCENARIO_DIR = path.join(ROOT_DIR, "scenarios");
const DEFAULT_MATRIX = path.join(ROOT_DIR, "matrices", "ranking-tea-stack.json");

const HELP = `Usage: node bin/tea-eval.js <command> [options]

Commands:
  probe     Check candidate isolation for every config x variant (1 session each)
  run       Run scenario x config x variant x runs candidates (resumable)
  judge     Blind-grade finished runs with every judge in the matrix (resumable)
  report    Aggregate records and judgments into <out>/report.md

Options:
  --matrix <file>         Matrix JSON (run default: matrices/ranking-tea-stack.json;
                          judge/report default: <out>/matrix.json saved by run)
  --out <dir>             Result directory (run default: results/<timestamp>)
  --scenarios <a,b>       Limit to these scenario ids (default: matrix "scenarios", else all)
  --scenarios-dir <dir>   External scenario root (default: matrix "scenariosDir", else scenarios/)
  --parallel <n>          Concurrent sessions, probes included (default 10)
  --dry-run               run: print the plan and session count only
  --skip-probe            run: skip the isolation probe
  -h, --help              Show this help

Examples:
  node bin/tea-eval.js run --dry-run
  node bin/tea-eval.js run --matrix matrices/ranking-tea-stack.json --out results/tea-stack
  node bin/tea-eval.js judge --out results/tea-stack
  node bin/tea-eval.js report --out results/tea-stack
`;

function parseArgs(argv) {
  const hasCommand = argv[0] && !argv[0].startsWith("-");
  const opts = { command: hasCommand ? argv[0] : undefined, parallel: 10 };
  for (let i = hasCommand ? 1 : 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--skip-probe") opts.skipProbe = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--scenarios-dir") opts.scenariosDir = argv[(i += 1)];
    else if (["--matrix", "--out", "--scenarios", "--parallel"].includes(arg)) opts[arg.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${arg}`);
  }
  opts.parallel = Number(opts.parallel);
  if (!Number.isInteger(opts.parallel) || opts.parallel < 1) {
    throw new Error(`--parallel must be a positive integer (got ${opts.parallel})`);
  }
  return opts;
}

function resolveScenarioDir(opts, matrix) {
  return path.resolve(opts.scenariosDir || matrix.scenariosDir || SCENARIO_DIR);
}

function* matrixTasks(matrix, scenarios) {
  for (const scenario of scenarios) {
    for (const config of matrix.configs) {
      for (const variant of matrix.variants) {
        for (let rep = 1; rep <= matrix.runs; rep += 1) {
          const id = `${scenario.id}__${slug(configLabel(config))}__${variant.name}__r${rep}`;
          yield { scenario, config, variant, rep, id };
        }
      }
    }
  }
}

function batchTasks(outDir, matrix, scenarios, batchId, hostPaths) {
  return [...matrixTasks(matrix, scenarios)].map((task) => {
    const file = path.join(outDir, "runs", task.id, "record.json");
    const slot = { scenario: task.scenario.id, kind: task.scenario.kind, config: configLabel(task.config), variant: task.variant.name, rep: task.rep };
    return { ...task, record: fs.existsSync(file) ? checkedRecord(batchId, file, hostPaths, slot) : null };
  });
}

function persistEvalBatch(outDir, { matrix, scenarios, scenarioDir, batchId, inputs, hostPaths, kitTerms, stripPatterns }) {
  writeJson(path.join(outDir, "matrix.json"), {
    ...matrix,
    scenarios: scenarios.map((s) => s.id),
    ...(scenarioDir !== SCENARIO_DIR ? { scenariosDir: scenarioDir } : {}),
  });
  writeJson(path.join(outDir, "batch.json"), {
    id: batchId, inputs, hostPaths, kitTerms,
    ...(stripPatterns.length ? { stripPatterns } : {}),
  });
}

async function runEvalSession({ opts, matrix, kits, hostPaths, providerEnvs, batchId, outDir, baseDir, tasks }) {
  const probeDir = path.join(outDir, "probe");
  fs.mkdirSync(probeDir, { recursive: true });
  if (opts.command === "probe" || !opts.skipProbe) {
    const failures = await probe(matrix, kits, baseDir, probeDir, opts.parallel, providerEnvs);
    if (failures.length) throw new Error(`isolation probe failed: ${failures.join(", ")}`);
  }
  if (opts.command === "run") {
    await pool(tasks, opts.parallel, (task) => runCandidate(task, {
      kits, hostPaths, baseDir, outDir, timeoutSec: matrix.timeoutSec, providerEnvs, batchId,
      allowUnsafeSandbox: Boolean(matrix.allowUnsafeSandbox),
    }));
  }
}

async function commandRun(opts, matrix) {
  const outDir = path.resolve(opts.out || path.join(ROOT_DIR, "results", new Date().toISOString().replace(/[:.]/g, "-")));
  const scenarioDir = resolveScenarioDir(opts, matrix);
  const saved = existingBatch(outDir);
  const selected = loadScenarios(scenarioDir, opts.scenarios || matrix.scenarios?.join(","), { trimPrompt: true });
  const showPlan = (count) =>
    process.stdout.write(
      `out: ${outDir}\nscenarios: ${selected.map((s) => s.id).join(", ")}\nsessions: ${count} candidates + ${opts.skipProbe ? 0 : matrix.configs.length * matrix.variants.length} probes + ${selected.length * matrix.judges.length} judges (judge step)\n`,
    );
  if (opts.dryRun && !saved) return showPlan([...matrixTasks(matrix, selected)].length);
  await withWorkDirs("tea-eval", async ({ baseDir, kitRoot, fixtureRoot }) => {
    const scenarios = snapshotScenarios(selected, scenarioDir, fixtureRoot);
    const kits = Object.fromEntries(matrix.variants.map((v) => [v.name, prepareKit(v, kitRoot)]));
    const hostPaths = collectHostPaths(kits, baseDir, ROOT_DIR);
    const kitTerms = collectKitTerms(matrix, kits);
    const stripPatterns = collectStripPatterns(matrix, kits);
    const providerEnvs = new Map(matrix.configs.map((config) => [config, launchEnv(config)]));
    const inputs = batchInputs(matrix, scenarios, kits, providerEnvs, fixtureRoot);
    if (saved && !isDeepStrictEqual(saved.inputs, inputs)) throw newBatch();
    const batchId = saved?.id ?? randomUUID();
    const tasks = batchTasks(outDir, matrix, scenarios, batchId, hostPaths).filter((t) => t.record?.status !== "ok");
    if (opts.command === "run") showPlan(tasks.length);
    if (opts.dryRun) return;
    if (!saved) {
      fs.mkdirSync(path.join(outDir, "probe"), { recursive: true });
      persistEvalBatch(outDir, { matrix, scenarios, scenarioDir, batchId, inputs, hostPaths, kitTerms, stripPatterns });
    }
    await runEvalSession({ opts, matrix, kits, hostPaths, providerEnvs, batchId, outDir, baseDir, tasks });
  });
}

function gradingInputs(opts, matrix) {
  const outDir = path.resolve(opts.out);
  const scenarioDir = resolveScenarioDir(opts, matrix);
  const batch = existingBatch(outDir);
  if (!batch) throw newBatch();
  if (batch.inputs.candidateMatrix !== candidateMatrixHash(matrix)) throw new Error("candidate matrix differs from the recorded batch; only judges and scenario selection may change");
  const requested = opts.scenarios?.split(",") || matrix.scenarios;
  const available = batch.inputs.scenarios.map((s) => s.id);
  if (requested) {
    const missing = requested.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`scenario(s) not in batch: ${missing.join(", ")}`);
  }
  const identities = collectIdentities(matrix.configs);
  const kitTerms = batch.kitTerms || collectKitTerms(matrix);
  const stripPatterns = batch.stripPatterns || collectStripPatterns(matrix);
  const hostPaths = batch.hostPaths || defaultHostPaths(ROOT_DIR);
  const scenarios = batch.inputs.scenarios
    .filter((s) => !requested || requested.includes(s.id))
    .map((s) => ({ ...s, identities, kitTerms, stripPatterns, rubric: fs.readFileSync(path.join(scenarioDir, s.id, "rubric.md"), "utf8") }));
  const slots = batchTasks(outDir, matrix, scenarios, batch.id, hostPaths);
  const records = slots.map((s) => s.record).filter(Boolean);
  const ok = records.filter((record) => record.status === "ok");
  const packets = [];
  for (const judge of matrix.judges) {
    const env = launchEnv(judge);
    for (const scenario of scenarios) {
      const runs = ok.filter((r) => r.scenario === scenario.id);
      if (runs.length) packets.push({ scenario, runs, judge, env, saved: currentJudgment(outDir, scenario, runs, judge, env) });
    }
  }
  return { outDir, records, ok, packets, scenarios, stripPatterns };
}

async function commandJudge(opts, matrix) {
  const { outDir, packets } = gradingInputs(opts, matrix);
  const dir = path.join(outDir, "judge");
  fs.mkdirSync(dir, { recursive: true });
  const jobs = packets.filter((packet) => !packet.saved);
  process.stdout.write(`judge sessions: ${jobs.length}\n`);
  await withWorkDirs("tea-eval-judge", ({ baseDir }) =>
    pool(jobs, opts.parallel, async ({ scenario, runs, judge, env }) => {
      const file = path.join(dir, `${scenario.id}__${slug(configLabel(judge))}.json`);
      const previous = fs.existsSync(file) && readJson(file);
      if (previous && previous.promptVersion !== report.JUDGE_PROMPT_VERSION) {
        for (const old of [file, file.replace(/\.json$/, ".ndjson")]) if (fs.existsSync(old)) fs.renameSync(old, `${old}.v${previous.promptVersion}.bak`);
      }
      const mapping = Object.fromEntries(report.shuffle(runs).map((run, i) => [`X${i + 1}`, run.id]));
      const { prompt, inputHash } = judgePacket(outDir, scenario, runs, judge, env, mapping);
      const ws = prepareCandidate({
        projectName: "review",
        agent: judge.agent,
        kit: null,
        baseDir,
        allowUnsafeSandbox: Boolean(judge.allowUnsafeSandbox || matrix.allowUnsafeSandbox),
      });
      const transcriptPath = file.replace(/\.json$/, ".ndjson");
      try {
        const result = await runAcpx(judge, { ...ws, prompt, timeoutSec: matrix.timeoutSec, permission: "--deny-all", transcriptPath, sessionEnvOverride: env });
        const parsed = parseTranscript(fs.readFileSync(transcriptPath, "utf8"));
        if (result.code !== 0 || parsed.stopReason !== "end_turn" || parsed.errors.length) throw new Error(`incomplete judge session (exit ${result.code}, ${parsed.stopReason})`);
        const scores = report.parseJudgeOutput(parsed.finalText, Object.keys(mapping));
        writeJson(file, { judge: configLabel(judge), promptVersion: report.JUDGE_PROMPT_VERSION, inputHash, durationMs: result.durationMs, acpxVersion: result.acpxVersion, mapping, scores });
        process.stdout.write(`judged ${path.basename(file)}\n`);
      } catch (error) {
        process.exitCode = 1;
        process.stderr.write(`judge FAILED ${path.basename(file)}: ${error.message} (rerun judge to retry)\n`);
      } finally {
        ws.cleanup.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true }));
      }
    }),
  );
}

function commandReport(opts, matrix) {
  const { outDir, records, ok, packets, scenarios, stripPatterns } = gradingInputs(opts, matrix);
  const scenarioById = new Map(scenarios.map((s) => [s.id, s]));
  const enriched = ok.map((r) => {
    const patchFile = path.join(outDir, "runs", r.id, "diff.patch");
    return {
      ...r,
      showFinal: Boolean(scenarioById.get(r.scenario)?.showFinal),
      actions: report.sessionActions(parseTranscript(fs.readFileSync(path.join(outDir, "runs", r.id, "transcript.ndjson"), "utf8"))),
      patchChars: fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8").trim().length : 0,
    };
  });
  const judgments = {};
  const promptVersions = new Set();
  for (const { saved } of packets) {
    if (!saved) continue;
    promptVersions.add(saved.promptVersion);
    for (const score of saved.scores) (judgments[saved.mapping[score.label]] ||= {})[saved.judge] = score;
  }
  const judgeLabels = (matrix.judges || []).map(configLabel);
  const markdown = report.renderReport({
    meta: {
      scenarios,
      generated: new Date().toISOString(),
      matrix: path.join(outDir, "matrix.json"),
      acpxVersion: [...new Set(enriched.map((r) => r.acpxVersion || "unknown"))].sort().join(", "),
      valid: enriched.length,
      judgePromptVersions: [...promptVersions].sort().join(", ") || "-",
      truncations: report.countTruncations(enriched, stripPatterns),
    },
    rows: report.aggregate(enriched, judgments, judgeLabels),
    invalid: records.filter((r) => r.status !== "ok"),
    agreement: report.judgeAgreement(judgments, (runId) => runId.split("__")[0], judgeLabels),
    byConfig: report.judgeByConfig(judgments, (runId) => enriched.find((r) => r.id === runId).config, judgeLabels),
    ranking: report.ranking(enriched, judgments, judgeLabels),
    perScenario: report.perScenarioRows(enriched, judgments),
    runs: enriched,
  });
  fs.writeFileSync(path.join(outDir, "report.md"), markdown);
  process.stdout.write(`${path.join(outDir, "report.md")}\n`);
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.command) {
    process.stdout.write(HELP);
    return;
  }
  if (!["probe", "run", "judge", "report"].includes(opts.command)) throw new Error(`unknown command: ${opts.command}`);
  if (opts.command !== "run" && !opts.out) throw new Error(`${opts.command} requires --out`);
  const saved = opts.out && path.join(path.resolve(opts.out), "matrix.json");
  const matrixPath = opts.matrix || (saved && fs.existsSync(saved) ? saved : DEFAULT_MATRIX);
  const matrix = loadMatrix(matrixPath);
  validateSlots(matrix);
  if (opts.command === "run" || opts.command === "probe") return commandRun(opts, matrix);
  if (!existingBatch(path.resolve(opts.out))) throw newBatch();
  if (opts.command === "judge") return commandJudge(opts, matrix);
  return commandReport(opts, matrix);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`error: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
