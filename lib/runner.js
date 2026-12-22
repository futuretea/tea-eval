// Shared candidate execution, workspace lifecycle, and isolation probe runner
// consumed by both bin/tea-eval.js and bin/tea-craft.js.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { configLabel, runAcpx, parseTranscript, providerFailure } = require("./acpx");
const { prepareCandidate, collectChanges, computeMetrics, runAccept } = require("./workspace");
const { writeJson, slug, transcriptIssue, pool } = require("./batch");

const PROBE_PROMPT =
  "List the first markdown heading line of every instruction or memory file you were given (verbatim). If none, reply exactly NONE. Do not use tools.";

function withWorkDirs(prefix, fn) {
  const tmp = fs.realpathSync(os.tmpdir());
  const baseDir = fs.mkdtempSync(path.join(tmp, `${prefix}-work-`));
  const kitRoot = fs.mkdtempSync(path.join(tmp, `${prefix}-kit-`));
  const fixtureRoot = fs.mkdtempSync(path.join(tmp, `${prefix}-inputs-`));
  return Promise.resolve(fn({ baseDir, kitRoot, fixtureRoot })).finally(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(kitRoot, { recursive: true, force: true });
  });
}

function firstHeading(text) {
  return text ? text.split("\n").find((line) => line.startsWith("# ")) || null : null;
}

function checkProbeRules(parsed, kit, allHeadings) {
  const problems = [];
  const heading = firstHeading(kit?.rulesText);
  if (heading && !parsed.finalText.includes(heading)) problems.push("rules not loaded");
  if (!kit?.rulesText) {
    if (allHeadings.some((h) => parsed.finalText.includes(h))) problems.push("user-level rules leaked");
    else if (!/\bNONE\b/i.test(parsed.finalText)) problems.push("bare probe did not reply NONE");
  }
  return problems;
}

function checkProbeSkills(parsed, kit, allProbeSkills) {
  if (kit?.probeSkill) {
    const hasSkill = parsed.commands.some((name) => name.includes(kit.probeSkill));
    return hasSkill ? [] : [`skill visibility wrong (${kit.probeSkill}: false)`];
  }
  if (!allProbeSkills.length) return [];
  const leaked = allProbeSkills.filter((skill) => parsed.commands.some((name) => name.includes(skill)));
  return leaked.length ? [`skill leaked (${leaked.join(", ")})`] : [];
}

function collectProbeProblems({ result, parsed, kit, allHeadings, allProbeSkills }) {
  const problems = [];
  if (result.code !== 0 || parsed.errors.length) problems.push(`session failed: ${parsed.errors[0] || `exit ${result.code}`}`);
  const failure = providerFailure(parsed);
  if (failure) problems.push(failure);
  problems.push(...checkProbeRules(parsed, kit, allHeadings));
  problems.push(...checkProbeSkills(parsed, kit, allProbeSkills));
  return problems;
}

async function probe(matrix, kits, baseDir, logDir, parallel, providerEnvs) {
  const failures = [];
  const allHeadings = [...new Set(Object.values(kits).map((kit) => firstHeading(kit?.rulesText)).filter(Boolean))];
  const allProbeSkills = [...new Set(Object.values(kits).map((kit) => kit?.probeSkill).filter(Boolean))];
  const pairs = matrix.configs.flatMap((config) => matrix.variants.map((variant) => ({ config, variant })));
  await pool(pairs, parallel, async ({ config, variant }) => {
    const label = `${configLabel(config)} ${variant.name}`;
    const kit = kits[variant.name];
    const ws = prepareCandidate({
      projectName: "notebook",
      agent: config.agent,
      kit,
      baseDir,
      allowUnsafeSandbox: Boolean(config.allowUnsafeSandbox || matrix.allowUnsafeSandbox),
    });
    const transcriptPath = path.join(logDir, `probe__${slug(configLabel(config))}__${variant.name}.ndjson`);
    const result = await runAcpx(config, {
      ...ws,
      prompt: PROBE_PROMPT,
      timeoutSec: 300,
      permission: "--deny-all",
      transcriptPath,
      sessionEnvOverride: providerEnvs.get(config),
    });
    const parsed = parseTranscript(fs.readFileSync(transcriptPath, "utf8"));
    const problems = collectProbeProblems({ result, parsed, kit, allHeadings, allProbeSkills });
    ws.cleanup.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
    process.stdout.write(`probe ${label}: ${problems.length ? `FAIL ${problems.join("; ")}` : "ok"}\n`);
    if (problems.length) failures.push(label);
  });
  return failures;
}

function buildCandidateRecord({ slot, scenario, result, parsed, changes, transcriptText, hostPaths, cwd }) {
  const reasons = [providerFailure(parsed), transcriptIssue(transcriptText, hostPaths), ...parsed.errors].filter(Boolean);
  if (result.code !== 0) reasons.push(`exit ${result.code}`);
  if (parsed.stopReason !== "end_turn") reasons.push(`stopReason ${parsed.stopReason || "missing"}`);
  return {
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
    accept: runAccept(path.join(scenario.dir, "accept.js"), cwd, {
      env: scenario.acceptEnv,
      path: scenario.acceptPath,
      inheritPath: Boolean(scenario.acceptInheritPath),
    }),
  };
}

async function runCandidate(task, { kits, hostPaths, baseDir, outDir, timeoutSec, providerEnvs, batchId, defaultKind = null, allowUnsafeSandbox = false }) {
  const { scenario, config, variant, id } = task;
  const slot = {
    id, batchId, scenario: scenario.id, kind: scenario.kind || defaultKind,
    config: configLabel(config), variant: variant.name,
    ...(task.rep !== undefined ? { rep: task.rep } : {}),
  };
  const runDir = path.join(outDir, "runs", id);
  fs.mkdirSync(runDir, { recursive: true });
  writeJson(path.join(runDir, "record.json"), { ...slot, status: "invalid", reason: "run did not finish" });
  const ws = prepareCandidate({
    projectDir: path.join(scenario.dir, "project"),
    projectName: scenario.project,
    agent: config.agent,
    kit: kits[variant.name],
    baseDir,
    excludes: scenario.excludes || [],
    allowUnsafeSandbox: Boolean(config.allowUnsafeSandbox || allowUnsafeSandbox),
  });
  try {
    const transcriptPath = path.join(runDir, "transcript.ndjson");
    const result = await runAcpx(config, {
      ...ws, prompt: scenario.prompt, timeoutSec, permission: "--approve-all",
      transcriptPath, sessionEnvOverride: providerEnvs.get(config),
    });
    const transcriptText = fs.existsSync(transcriptPath) ? fs.readFileSync(transcriptPath, "utf8") : "";
    const parsed = parseTranscript(transcriptText);
    const changes = collectChanges(ws.cwd, ws.base);
    fs.writeFileSync(path.join(runDir, "diff.patch"), changes.patch);
    const record = buildCandidateRecord({ slot, scenario, result, parsed, changes, transcriptText, hostPaths, cwd: ws.cwd });
    writeJson(path.join(runDir, "record.json"), record);
    process.stdout.write(`${record.status} ${id} accept=${record.accept.pass} +${record.metrics.linesAdded}\n`);
  } finally {
    ws.cleanup.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
  }
}

module.exports = {
  PROBE_PROMPT,
  withWorkDirs,
  probe,
  runCandidate,
};
