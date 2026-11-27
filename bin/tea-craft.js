#!/usr/bin/env node

// Decoupled engineering-craft & refactoring A/B blind-ranking CLI.
// Reuses lib/acpx.js and lib/workspace.js sandbox isolation without touching tea-eval core.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { runAcpx, parseTranscript, providerFailure, configLabel, launchEnv } = require("../lib/acpx");
const { prepareKit, prepareCandidate, collectChanges, computeMetrics, normalizeVariant, runAccept } = require("../lib/workspace");
const { readJson, writeJson, slug, validateSlots } = require("../lib/batch");
const craft = require("../lib/craft");

const ROOT_DIR = path.resolve(__dirname, "..");
const CRAFT_SCENARIO_DIR = path.join(ROOT_DIR, "craft", "scenarios");
const HOST_PATHS_BASE = [
  path.join(os.homedir(), ".claude", "skills"),
  path.join(os.homedir(), ".agents", "skills"),
  path.join(os.homedir(), ".gemini", "config"),
  ROOT_DIR,
];

function collectHostPaths(kits, baseDir) {
  const roots = [fs.realpathSync(os.tmpdir()), fs.realpathSync(os.homedir())];
  if (baseDir && fs.existsSync(baseDir)) roots.push(fs.realpathSync(baseDir));
  const isAnc = (dir, target) => {
    const rel = path.relative(dir, target);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  const extra = Object.values(kits).flatMap((k) => k?.sourceDirs || []).filter((d) => !roots.some((r) => isAnc(d, r)));
  const files = [...new Set(Object.values(kits).flatMap((k) => k?.sourceFiles || []))].sort();
  return { dirs: [...new Set([...HOST_PATHS_BASE, ...extra])].sort(), files };
}

function transcriptIssue(text, hostPaths) {
  if (!text.trim()) return "missing or empty transcript";
  if ((hostPaths.dirs || []).some((p) => text.includes(`${p}/`) || text.includes(`"${p}"`))) return "host path in transcript";
  if ((hostPaths.files || []).some((f) => text.includes(f))) return "host path in transcript";
  return null;
}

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

async function pool(items, limit, worker) {
  let next = 0;
  let failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    try {
      while (!failure && next < items.length) await worker(items[next++]);
    } catch (err) {
      failure ??= err;
    }
  }));
  if (failure) throw failure;
}

function loadCraftScenarios(filter) {
  const wanted = filter ? filter.split(",") : null;
  const available = fs.readdirSync(CRAFT_SCENARIO_DIR).filter((id) => fs.existsSync(path.join(CRAFT_SCENARIO_DIR, id, "scenario.json")));
  if (wanted) {
    const missing = wanted.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`unknown craft scenario(s): ${missing.join(", ")}`);
  }
  return available
    .filter((id) => !wanted || wanted.includes(id))
    .sort()
    .map((id) => {
      const dir = path.join(CRAFT_SCENARIO_DIR, id);
      return {
        id,
        dir,
        ...readJson(path.join(dir, "scenario.json")),
        prompt: fs.readFileSync(path.join(dir, "prompt.md"), "utf8"),
        rubric: fs.readFileSync(path.join(dir, "rubric.md"), "utf8"),
      };
    });
}

function loadMatrix(file) {
  const resolved = path.resolve(file);
  const raw = readJson(resolved);
  const baseDir = path.dirname(resolved);
  return { ...raw, variants: (raw.variants || []).map((v) => normalizeVariant(v, baseDir)) };
}

async function commandRun(opts, matrix) {
  const outDir = path.resolve(opts.out || path.join(ROOT_DIR, "results", `craft-${Date.now()}`));
  const scenarios = loadCraftScenarios(opts.scenarios || matrix.scenarios?.join(","));
  const tasks = [];
  for (const scenario of scenarios) {
    for (const config of matrix.configs) {
      for (const variant of matrix.variants) {
        const id = `${scenario.id}__${slug(configLabel(config))}__${variant.name}`;
        const recPath = path.join(outDir, "runs", id, "record.json");
        const existing = fs.existsSync(recPath) ? readJson(recPath) : null;
        if (existing?.status !== "ok") tasks.push({ scenario, config, variant, id });
      }
    }
  }
  process.stdout.write(`out: ${outDir}\nscenarios: ${scenarios.map((s) => s.id).join(", ")}\ncraft sessions: ${tasks.length}\n`);
  if (opts.dryRun) return;
  fs.mkdirSync(outDir, { recursive: true });
  const savedBatch = fs.existsSync(path.join(outDir, "batch.json")) ? readJson(path.join(outDir, "batch.json")) : null;
  const batchId = savedBatch ? savedBatch.id : randomUUID();
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const baseDir = fs.mkdtempSync(path.join(tmpRoot, "tea-craft-"));
  const kitRoot = fs.mkdtempSync(path.join(tmpRoot, "tea-craft-kits-"));
  try {
    const kits = Object.fromEntries(matrix.variants.map((v) => [v.name, prepareKit(v, kitRoot)]));
    const hostPaths = collectHostPaths(kits, baseDir);
    const providerEnvs = new Map(matrix.configs.map((c) => [c, launchEnv(c)]));
    if (!fs.existsSync(path.join(outDir, "matrix.json"))) writeJson(path.join(outDir, "matrix.json"), { ...matrix, scenarios: scenarios.map((s) => s.id) });
    if (!savedBatch) writeJson(path.join(outDir, "batch.json"), { id: batchId, hostPaths });
    await pool(tasks, opts.parallel, async ({ scenario, config, variant, id }) => {
      const runDir = path.join(outDir, "runs", id);
      fs.mkdirSync(runDir, { recursive: true });
      const ws = prepareCandidate({ projectDir: path.join(scenario.dir, "project"), projectName: scenario.project, agent: config.agent, kit: kits[variant.name], baseDir });
      const transcriptPath = path.join(runDir, "transcript.ndjson");
      try {
        const result = await runAcpx(config, { ...ws, prompt: scenario.prompt, timeoutSec: matrix.timeoutSec, permission: "--approve-all", transcriptPath, sessionEnvOverride: providerEnvs.get(config) });
        const raw = fs.existsSync(transcriptPath) ? fs.readFileSync(transcriptPath, "utf8") : "";
        const parsed = parseTranscript(raw);
        const changes = collectChanges(ws.cwd, ws.base);
        fs.writeFileSync(path.join(runDir, "diff.patch"), changes.patch);
        const providerErr = providerFailure(parsed);
        const reason =
          transcriptIssue(raw, hostPaths) ||
          (result.code !== 0 ? `acpx exited ${result.code}` : null) ||
          (parsed.stopReason !== "end_turn" ? `stopReason=${parsed.stopReason || "missing"}` : null) ||
          (parsed.errors.length ? parsed.errors[0] : null) ||
          providerErr;
        const record = {
          batchId, id, scenario: scenario.id, kind: "craft", config: configLabel(config), variant: variant.name,
          status: reason ? "invalid" : "ok", reason, acpxVersion: result.acpxVersion, durationMs: result.durationMs,
          usage: parsed.usage, finalText: parsed.finalText,
          metrics: computeMetrics(changes, scenario.scope, parsed.finalText),
          accept: runAccept(path.join(scenario.dir, "accept.js"), ws.cwd),
        };
        writeJson(path.join(runDir, "record.json"), record);
        process.stdout.write(`${record.status} ${id} accept=${record.accept.pass} +${record.metrics.linesAdded}\n`);
      } finally {
        ws.cleanup.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
      }
    });
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(kitRoot, { recursive: true, force: true });
  }
}

function loadRuns(outDir, scenarios) {
  const runsDir = path.join(outDir, "runs");
  if (!fs.existsSync(runsDir)) return [];
  const wanted = new Set(scenarios.map((s) => s.id));
  return fs.readdirSync(runsDir)
    .map((id) => path.join(runsDir, id, "record.json"))
    .filter((f) => fs.existsSync(f))
    .map((f) => {
      const r = readJson(f);
      const dir = path.dirname(f);
      const patchFile = path.join(dir, "diff.patch");
      const patch = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8") : "";
      const tf = path.join(dir, "transcript.ndjson");
      const finalText = fs.existsSync(tf) ? parseTranscript(fs.readFileSync(tf, "utf8")).finalText : r.finalText;
      return { ...r, finalText, patch, patchChars: patch.trim().length };
    })
    .filter((r) => wanted.has(r.scenario));
}

function validRankCache(file, pair, order, jLabel) {
  if (!fs.existsSync(file)) return null;
  const saved = readJson(file);
  const match = saved.leftId === pair.left.id && saved.rightId === pair.right.id && saved.order === order && saved.judge === jLabel && saved.promptVersion === craft.CRAFT_PROMPT_VERSION;
  return match ? saved : null;
}

async function commandRank(opts, matrix) {
  const outDir = path.resolve(opts.out);
  const scenarios = loadCraftScenarios(opts.scenarios || matrix.scenarios?.join(","));
  const okRuns = loadRuns(outDir, scenarios).filter((r) => r.status === "ok");
  const identities = matrix.configs.flatMap((c) => [c.agent, c.model, c.model?.split("[")[0]]);
  const rankDir = path.join(outDir, "rank");
  const bundleDir = path.join(outDir, "bundles");

  const jobs = [];
  const bundles = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      const showFinal = Boolean(scenario.showFinal);
      const promptAB = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.left, candidateB: pair.right, identities, showFinal });
      const promptBA = craft.buildPairwisePrompt({ userPrompt: scenario.prompt, rubric: scenario.rubric, candidateA: pair.right, candidateB: pair.left, identities, showFinal });
      bundles.push({ file: path.join(bundleDir, `${scenario.id}__${pair.pairId}.md`), content: `${promptAB}\n` });
      for (const judge of matrix.judges) {
        const jLabel = configLabel(judge);
        for (const [order, prompt] of [["ab", promptAB], ["ba", promptBA]]) {
          const file = path.join(rankDir, `${scenario.id}__${pair.pairId}__${order}__${slug(jLabel)}.json`);
          if (!validRankCache(file, pair, order, jLabel)) jobs.push({ scenario, pair, order, prompt, judge, jLabel, file });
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
  const judgeEnvs = new Map(matrix.judges.map((j) => [j, launchEnv(j)]));
  try {
    await pool(jobs, opts.parallel, async ({ scenario, pair, order, prompt, judge, jLabel, file }) => {
      const ws = prepareCandidate({ projectName: "craft-judge", agent: judge.agent, kit: null, baseDir });
      const tp = file.replace(/\.json$/, ".ndjson");
      try {
        const res = await runAcpx(judge, { ...ws, prompt, timeoutSec: matrix.timeoutSec, permission: "--deny-all", transcriptPath: tp, sessionEnvOverride: judgeEnvs.get(judge) });
        const parsed = parseTranscript(fs.readFileSync(tp, "utf8"));
        if (res.code !== 0 || parsed.stopReason !== "end_turn" || parsed.errors.length) throw new Error(`incomplete judge (exit ${res.code}, ${parsed.stopReason})`);
        const verdict = craft.parsePairwiseOutput(parsed.finalText);
        writeJson(file, {
          scenario: scenario.id, pairId: pair.pairId, relation: pair.relation, order, judge: jLabel,
          promptVersion: craft.CRAFT_PROMPT_VERSION, leftId: pair.left.id, rightId: pair.right.id,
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
  const outDir = path.resolve(opts.out);
  const scenarios = loadCraftScenarios(opts.scenarios || matrix.scenarios?.join(","));
  const allRuns = loadRuns(outDir, scenarios);
  const okRuns = allRuns.filter((r) => r.status === "ok");
  const invalid = allRuns.filter((r) => r.status !== "ok");
  const rankDir = path.join(outDir, "rank");
  const reconciled = [];
  for (const scenario of scenarios) {
    const scoped = okRuns.filter((r) => r.scenario === scenario.id);
    for (const pair of craft.selectPairs(scoped, opts.pairs)) {
      for (const judge of matrix.judges) {
        const jLabel = configLabel(judge);
        const ab = validRankCache(path.join(rankDir, `${scenario.id}__${pair.pairId}__ab__${slug(jLabel)}.json`), pair, "ab", jLabel);
        const ba = validRankCache(path.join(rankDir, `${scenario.id}__${pair.pairId}__ba__${slug(jLabel)}.json`), pair, "ba", jLabel);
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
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

main().catch((err) => {
  process.stderr.write(`error: ${err.message}\n`);
  process.exitCode = 1;
});
