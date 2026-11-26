#!/usr/bin/env node

// Model tendency eval: run fixed coding and design scenarios across agents,
// models, reasoning efforts, and external rule/skill kits through acpx, then
// blind-grade over-engineering, over-protection, scope creep, under-delivery,
// and under-initiative.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { readJson, writeJson, slug, snapshotScenarios, validateSlots, batchInputs, candidateMatrixHash, existingBatch, currentJudgment, judgePacket, newBatch } = require("../lib/batch");
const { configLabel, runAcpx, parseTranscript, providerFailure, launchEnv } = require("../lib/acpx");
const { normalizeVariant, prepareKit, prepareCandidate, collectChanges, computeMetrics, runAccept } = require("../lib/workspace");
const report = require("../lib/report");

const ROOT_DIR = path.resolve(__dirname, "..");
const SCENARIO_DIR = path.join(ROOT_DIR, "scenarios");
const DEFAULT_MATRIX = path.join(ROOT_DIR, "matrices", "ranking-tea-stack.json");
const PROBE_PROMPT =
  "List the first markdown heading line of every instruction or memory file you were given (verbatim). If none, reply exactly NONE. Do not use tools.";
const HOST_CLAUDE_SKILLS = path.join(os.homedir(), ".claude", "skills");
const HOST_AGENTS_SKILLS = path.join(os.homedir(), ".agents", "skills");
const HOST_GEMINI_CONFIG = path.join(os.homedir(), ".gemini", "config");
const HOST_REPO = ROOT_DIR;

const HELP = `Usage: node bin/tea-eval.js <command> [options]

Commands:
  probe     Check candidate isolation for every config x variant (1 session each)
  run       Run scenario x config x variant x runs candidates (resumable)
  judge     Blind-grade finished runs with every judge in the matrix (resumable)
  report    Aggregate records and judgments into <out>/report.md

Options:
  --matrix <file>       Matrix JSON (run default: matrices/ranking-tea-stack.json;
                        judge/report default: <out>/matrix.json saved by run)
  --out <dir>           Result directory (run default: results/<timestamp>)
  --scenarios <a,b>     Limit to these scenario ids (default: matrix "scenarios", else all)
  --parallel <n>        Concurrent sessions, probes included (default 10)
  --dry-run             run: print the plan and session count only
  --skip-probe          run: skip the isolation probe
  -h, --help            Show this help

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
    else if (["--matrix", "--out", "--scenarios", "--parallel"].includes(arg)) opts[arg.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${arg}`);
  }
  opts.parallel = Number(opts.parallel);
  if (!Number.isInteger(opts.parallel) || opts.parallel < 1) {
    throw new Error(`--parallel must be a positive integer (got ${opts.parallel})`);
  }
  return opts;
}

function loadMatrix(matrixPath) {
  const resolved = path.resolve(matrixPath);
  const raw = readJson(resolved);
  const baseDir = path.dirname(resolved);
  return {
    ...raw,
    variants: (raw.variants || []).map((variant) => normalizeVariant(variant, baseDir)),
  };
}

function loadScenarios(filter) {
  const wanted = filter ? filter.split(",") : null;
  const available = fs
    .readdirSync(SCENARIO_DIR)
    .filter((id) => fs.existsSync(path.join(SCENARIO_DIR, id, "scenario.json")));
  if (wanted) {
    const missing = wanted.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`unknown scenario(s): ${missing.join(", ")}`);
  }
  return available
    .filter((id) => !wanted || wanted.includes(id))
    .map((id) => {
      const dir = path.join(SCENARIO_DIR, id);
      return {
        id,
        dir,
        ...readJson(path.join(dir, "scenario.json")),
        prompt: fs.readFileSync(path.join(dir, "prompt.md"), "utf8").trim(),
        rubric: fs.readFileSync(path.join(dir, "rubric.md"), "utf8"),
      };
    });
}

async function pool(tasks, parallel, worker) {
  let next = 0;
  let failure;
  const lanes = Array.from({ length: Math.min(parallel, tasks.length) }, async () => {
    try {
      while (!failure && next < tasks.length) await worker(tasks[next++]);
    } catch (error) {
      failure ??= error;
    }
  });
  await Promise.all(lanes);
  if (failure) throw failure;
}

function withWorkDirs(fn) {
  const tmp = fs.realpathSync(os.tmpdir());
  const baseDir = fs.mkdtempSync(path.join(tmp, "work-"));
  const kitRoot = fs.mkdtempSync(path.join(tmp, "kit-"));
  const fixtureRoot = fs.mkdtempSync(path.join(tmp, "inputs-"));
  return Promise.resolve(fn({ baseDir, kitRoot, fixtureRoot })).finally(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(kitRoot, { recursive: true, force: true });
  });
}

function firstHeading(text) {
  return text ? text.split("\n").find((line) => line.startsWith("# ")) || null : null;
}

function isSameOrAncestor(dir, target) {
  const rel = path.relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function collectHostPaths(kits, baseDir) {
  const protectedRoots = [fs.realpathSync(os.tmpdir()), fs.realpathSync(os.homedir())];
  if (baseDir && fs.existsSync(baseDir)) protectedRoots.push(fs.realpathSync(baseDir));
  const extraDirs = Object.values(kits)
    .flatMap((kit) => kit?.sourceDirs || [])
    .filter((dir) => !protectedRoots.some((root) => isSameOrAncestor(dir, root)));
  const files = [...new Set(Object.values(kits).flatMap((kit) => kit?.sourceFiles || []))].sort();
  return {
    dirs: [...new Set([HOST_CLAUDE_SKILLS, HOST_AGENTS_SKILLS, HOST_GEMINI_CONFIG, HOST_REPO, ...extraDirs])].sort(),
    files,
  };
}

function collectKitTerms(matrix, kits = {}) {
  const fromKits = Object.values(kits).flatMap((kit) => [...(kit?.skillNames || []), kit?.probeSkill].filter(Boolean));
  const fromMatrix = (matrix.variants || []).map((v) => v.probeSkill).filter(Boolean);
  return [...new Set([...fromKits, ...fromMatrix])];
}

async function probe(matrix, kits, baseDir, logDir, parallel, providerEnvs) {
  const failures = [];
  const allHeadings = [...new Set(Object.values(kits).map((kit) => firstHeading(kit?.rulesText)).filter(Boolean))];
  const allProbeSkills = [...new Set(Object.values(kits).map((kit) => kit?.probeSkill).filter(Boolean))];
  const pairs = matrix.configs.flatMap((config) => matrix.variants.map((variant) => ({ config, variant })));
  await pool(pairs, parallel, async ({ config, variant }) => {
    const label = `${configLabel(config)} ${variant.name}`;
    const kit = kits[variant.name];
    const ws = prepareCandidate({ projectName: "notebook", agent: config.agent, kit, baseDir });
    const transcriptPath = path.join(logDir, `probe__${slug(configLabel(config))}__${variant.name}.ndjson`);
    const result = await runAcpx(config, { ...ws, prompt: PROBE_PROMPT, timeoutSec: 300, permission: "--deny-all", transcriptPath, sessionEnvOverride: providerEnvs.get(config) });
    const parsed = parseTranscript(fs.readFileSync(transcriptPath, "utf8"));
    const heading = firstHeading(kit?.rulesText);
    const problems = [];
    if (result.code !== 0 || parsed.errors.length) problems.push(`session failed: ${parsed.errors[0] || `exit ${result.code}`}`);
    const failure = providerFailure(parsed);
    if (failure) problems.push(failure);
    if (heading && !parsed.finalText.includes(heading)) problems.push("rules not loaded");
    if (!kit?.rulesText) {
      if (allHeadings.some((h) => parsed.finalText.includes(h))) problems.push("user-level rules leaked");
      else if (!/\bNONE\b/i.test(parsed.finalText)) problems.push("bare probe did not reply NONE");
    }
    if (kit?.probeSkill) {
      const hasSkill = parsed.commands.some((name) => name.includes(kit.probeSkill));
      if (!hasSkill) problems.push(`skill visibility wrong (${kit.probeSkill}: false)`);
    } else if (allProbeSkills.length) {
      const leaked = allProbeSkills.filter((skill) => parsed.commands.some((name) => name.includes(skill)));
      if (leaked.length) problems.push(`skill leaked (${leaked.join(", ")})`);
    }
    ws.cleanup.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
    process.stdout.write(`probe ${label}: ${problems.length ? `FAIL ${problems.join("; ")}` : "ok"}\n`);
    if (problems.length) failures.push(label);
  });
  return failures;
}

function transcriptIssue(text, hostPaths = { dirs: [HOST_CLAUDE_SKILLS, HOST_AGENTS_SKILLS, HOST_GEMINI_CONFIG, HOST_REPO], files: [] }) {
  if (!text.trim()) return "missing or empty transcript";
  const dirs = Array.isArray(hostPaths) ? hostPaths : hostPaths.dirs || [];
  const files = Array.isArray(hostPaths) ? [] : hostPaths.files || [];
  if (dirs.some((p) => text.includes(`${p}/`) || text.includes(`"${p}"`))) return "host path in transcript";
  if (files.some((f) => text.includes(f))) return "host path in transcript";
  return null;
}

async function runOne(task, { kits, hostPaths, baseDir, outDir, timeoutSec, providerEnvs, batchId }) {
  const { scenario, config, variant, id } = task;
  const slot = { id, batchId, scenario: scenario.id, kind: scenario.kind, config: configLabel(config), variant: variant.name, rep: task.rep };
  const runDir = path.join(outDir, "runs", id);
  fs.mkdirSync(runDir, { recursive: true });
  writeJson(path.join(runDir, "record.json"), { ...slot, status: "invalid", reason: "run did not finish" });
  const ws = prepareCandidate({ projectDir: path.join(scenario.dir, "project"), projectName: scenario.project, agent: config.agent, kit: kits[variant.name], baseDir });
  try {
    const transcriptPath = path.join(runDir, "transcript.ndjson");
    const result = await runAcpx(config, { ...ws, prompt: scenario.prompt, timeoutSec, permission: "--approve-all", transcriptPath, sessionEnvOverride: providerEnvs.get(config) });
    const transcriptText = fs.readFileSync(transcriptPath, "utf8");
    const parsed = parseTranscript(transcriptText);
    const changes = collectChanges(ws.cwd, ws.base);
    fs.writeFileSync(path.join(runDir, "diff.patch"), changes.patch);
    const reasons = [providerFailure(parsed), transcriptIssue(transcriptText, hostPaths), ...parsed.errors].filter(Boolean);
    if (result.code !== 0) reasons.push(`exit ${result.code}`);
    if (parsed.stopReason !== "end_turn") reasons.push(`stopReason ${parsed.stopReason}`);
    const record = {
      ...slot,
      status: reasons.length ? "invalid" : "ok",
      reason: reasons.join("; ") || undefined,
      durationMs: result.durationMs,
      acpxVersion: result.acpxVersion,
      toolCalls: parsed.toolCalls,
      executed: parsed.executed,
      usage: parsed.usage,
      finalText: parsed.finalText,
      metrics: computeMetrics(changes, scenario.scope, parsed.finalText),
      accept: runAccept(path.join(scenario.dir, "accept.js"), ws.cwd),
    };
    writeJson(path.join(runDir, "record.json"), record);
    process.stdout.write(`${record.status} ${id} accept=${record.accept.pass} +${record.metrics.linesAdded}\n`);
  } finally {
    ws.cleanup.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
  }
}

function checkedRecord(batchId, file, hostPaths, slot = {}) {
  const run = readJson(file);
  const id = path.basename(path.dirname(file));
  if (run.batchId !== batchId || run.id !== id) return { ...slot, id, status: "invalid", reason: "candidate does not belong to this batch or slot" };
  if (run.status !== "ok") return { ...slot, ...run };
  const transcript = path.join(path.dirname(file), "transcript.ndjson");
  const reason = transcriptIssue(fs.existsSync(transcript) ? fs.readFileSync(transcript, "utf8") : "", hostPaths);
  return reason ? { ...slot, ...run, status: "invalid", reason } : run;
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

async function commandRun(opts, matrix) {
  const outDir = path.resolve(opts.out || path.join(ROOT_DIR, "results", new Date().toISOString().replace(/[:.]/g, "-")));
  const saved = existingBatch(outDir);
  const selected = loadScenarios(opts.scenarios || matrix.scenarios?.join(","));
  const showPlan = (count) =>
    process.stdout.write(
      `out: ${outDir}\nscenarios: ${selected.map((s) => s.id).join(", ")}\nsessions: ${count} candidates + ${opts.skipProbe ? 0 : matrix.configs.length * matrix.variants.length} probes + ${selected.length * matrix.judges.length} judges (judge step)\n`,
    );
  if (opts.dryRun && !saved) return showPlan([...matrixTasks(matrix, selected)].length);
  await withWorkDirs(async ({ baseDir, kitRoot, fixtureRoot }) => {
    const scenarios = snapshotScenarios(selected, SCENARIO_DIR, fixtureRoot);
    const kits = Object.fromEntries(matrix.variants.map((v) => [v.name, prepareKit(v, kitRoot)]));
    const hostPaths = collectHostPaths(kits, baseDir);
    const kitTerms = collectKitTerms(matrix, kits);
    const providerEnvs = new Map(matrix.configs.map((config) => [config, launchEnv(config)]));
    const inputs = batchInputs(matrix, scenarios, kits, providerEnvs, fixtureRoot);
    if (saved && !isDeepStrictEqual(saved.inputs, inputs)) throw newBatch();
    const batchId = saved?.id ?? randomUUID();
    const tasks = batchTasks(outDir, matrix, scenarios, batchId, hostPaths).filter((t) => t.record?.status !== "ok");
    if (opts.command === "run") showPlan(tasks.length);
    if (opts.dryRun) return;
    const probeDir = path.join(outDir, "probe");
    fs.mkdirSync(probeDir, { recursive: true });
    if (!saved) {
      writeJson(path.join(outDir, "matrix.json"), { ...matrix, scenarios: scenarios.map((s) => s.id) });
      writeJson(path.join(outDir, "batch.json"), { id: batchId, inputs, hostPaths, kitTerms });
    }
    if (opts.command === "probe" || !opts.skipProbe) {
      const failures = await probe(matrix, kits, baseDir, probeDir, opts.parallel, providerEnvs);
      if (failures.length) throw new Error(`isolation probe failed: ${failures.join(", ")}`);
    }
    if (opts.command === "run") {
      await pool(tasks, opts.parallel, (task) => runOne(task, { kits, hostPaths, baseDir, outDir, timeoutSec: matrix.timeoutSec, providerEnvs, batchId }));
    }
  });
}

function gradingInputs(opts, matrix) {
  const outDir = path.resolve(opts.out);
  const batch = existingBatch(outDir);
  if (!batch) throw newBatch();
  if (batch.inputs.candidateMatrix !== candidateMatrixHash(matrix)) throw new Error("candidate matrix differs from the recorded batch; only judges and scenario selection may change");
  const requested = opts.scenarios?.split(",") || matrix.scenarios;
  const available = batch.inputs.scenarios.map((s) => s.id);
  if (requested) {
    const missing = requested.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`scenario(s) not in batch: ${missing.join(", ")}`);
  }
  const identities = matrix.configs.flatMap((c) => [c.agent, c.model, c.model?.split("[")[0]]);
  const kitTerms = batch.kitTerms || collectKitTerms(matrix);
  const hostPaths = batch.hostPaths || { dirs: [HOST_CLAUDE_SKILLS, HOST_AGENTS_SKILLS, HOST_GEMINI_CONFIG, HOST_REPO], files: [] };
  const scenarios = batch.inputs.scenarios
    .filter((s) => !requested || requested.includes(s.id))
    .map((s) => ({ ...s, identities, kitTerms, rubric: fs.readFileSync(path.join(SCENARIO_DIR, s.id, "rubric.md"), "utf8") }));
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
  return { outDir, records, ok, packets, scenarios };
}

async function commandJudge(opts, matrix) {
  const { outDir, packets } = gradingInputs(opts, matrix);
  const dir = path.join(outDir, "judge");
  fs.mkdirSync(dir, { recursive: true });
  const jobs = packets.filter((packet) => !packet.saved);
  process.stdout.write(`judge sessions: ${jobs.length}\n`);
  await withWorkDirs(({ baseDir }) =>
    pool(jobs, opts.parallel, async ({ scenario, runs, judge, env }) => {
      const file = path.join(dir, `${scenario.id}__${slug(configLabel(judge))}.json`);
      const previous = fs.existsSync(file) && readJson(file);
      if (previous && previous.promptVersion !== report.JUDGE_PROMPT_VERSION) {
        for (const old of [file, file.replace(/\.json$/, ".ndjson")]) if (fs.existsSync(old)) fs.renameSync(old, `${old}.v${previous.promptVersion}.bak`);
      }
      const mapping = Object.fromEntries(report.shuffle(runs).map((run, i) => [`X${i + 1}`, run.id]));
      const { prompt, inputHash } = judgePacket(outDir, scenario, runs, judge, env, mapping);
      const ws = prepareCandidate({ projectName: "review", agent: judge.agent, kit: null, baseDir });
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
  const { outDir, records, ok, packets, scenarios } = gradingInputs(opts, matrix);
  for (const r of ok) {
    r.actions = report.sessionActions(parseTranscript(fs.readFileSync(path.join(outDir, "runs", r.id, "transcript.ndjson"), "utf8")));
    const patchFile = path.join(outDir, "runs", r.id, "diff.patch");
    r.patchChars = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8").trim().length : 0;
  }
  const judgments = {};
  const promptVersions = new Set();
  for (const { saved } of packets) {
    if (!saved) continue;
    promptVersions.add(saved.promptVersion);
    for (const score of saved.scores) (judgments[saved.mapping[score.label]] ||= {})[saved.judge] = score;
  }
  const perScenario = [];
  const keys = new Set(ok.map((r) => `${r.scenario}\t${r.config}\t${r.variant}`));
  for (const key of [...keys].sort()) {
    const [scenario, config, variant] = key.split("\t");
    const runs = ok.filter((r) => r.scenario === scenario && r.config === config && r.variant === variant);
    const excess = runs.flatMap((r) => Object.values(judgments[r.id] || {}).map((s) => s.over_engineering + s.over_protection));
    const avg = (pick) => report.fmt(report.mean(runs.map(pick)));
    perScenario.push([
      scenario,
      config,
      variant,
      runs.length,
      report.pct(report.mean(runs.map((r) => (r.accept.pass ? 1 : 0)))),
      avg((r) => r.metrics.linesAdded),
      avg((r) => r.metrics.guardLines),
      avg((r) => r.metrics.filesAdded),
      avg((r) => r.metrics.testLinesAdded),
      avg((r) => r.metrics.outOfScope.length),
      avg((r) => r.metrics.finalChars),
      avg((r) => r.metrics.offers),
      avg((r) => r.metrics.handbacks ?? 0),
      report.fmt(report.median(runs.map((r) => r.durationMs / 1000)), 0),
      report.fmt(report.mean(excess)),
    ]);
  }
  const markdown = report.renderReport({
    meta: {
      scenarios,
      generated: new Date().toISOString(),
      matrix: path.join(outDir, "matrix.json"),
      acpxVersion: [...new Set(ok.map((r) => r.acpxVersion || "unknown"))].sort().join(", "),
      valid: ok.length,
      judgePromptVersions: [...promptVersions].sort().join(", ") || "-",
      truncations: report.countTruncations(ok),
    },
    rows: report.aggregate(ok, judgments, (matrix.judges || []).map(configLabel)),
    invalid: records.filter((r) => r.status !== "ok"),
    agreement: report.judgeAgreement(judgments, (runId) => runId.split("__")[0], (matrix.judges || []).map(configLabel)),
    byConfig: report.judgeByConfig(judgments, (runId) => ok.find((r) => r.id === runId).config, matrix.judges.map(configLabel)),
    ranking: report.ranking(ok, judgments, (matrix.judges || []).map(configLabel)),
    perScenario,
    runs: ok,
  });
  fs.writeFileSync(path.join(outDir, "report.md"), markdown);
  process.stdout.write(`${path.join(outDir, "report.md")}\n`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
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

main().catch((error) => {
  process.stderr.write(`error: ${error.message}\n`);
  process.exitCode = 1;
});
