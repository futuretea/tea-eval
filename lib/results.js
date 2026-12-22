// Validated read-only loaders for persisted tea-eval and tea-craft result directories.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { parseTranscript } = require("./acpx");
const { readJson } = require("./utils");
const { defaultHostPaths, checkedRecord } = require("./batch");
const { sessionActions } = require("./redact");
const { JUDGE_PROMPT_VERSION, scoreError } = require("./judge");
const craft = require("./craft");

const ROOT_DIR = path.resolve(__dirname, "..");

function readBatchMeta(dir, rootDir = ROOT_DIR) {
  const file = path.join(dir, "batch.json");
  const batch = fs.existsSync(file) ? readJson(file) : null;
  return {
    batch,
    batchId: batch?.id || null,
    hostPaths: batch?.hostPaths || defaultHostPaths(rootDir),
  };
}

function loadEvalRuns(runsDir, batchId, hostPaths) {
  const runs = [];
  const byId = new Map();
  const okByScenario = new Map();
  if (!fs.existsSync(runsDir)) return { runs, byId, okByScenario };
  for (const id of fs.readdirSync(runsDir).sort()) {
    const rf = path.join(runsDir, id, "record.json");
    if (!fs.existsSync(rf)) continue;
    const checked = checkedRecord(batchId, rf, hostPaths);
    if (checked.status !== "ok") continue;
    const raw = fs.readFileSync(path.join(runsDir, id, "transcript.ndjson"), "utf8");
    const run = { ...checked, actions: sessionActions(parseTranscript(raw)) };
    runs.push(run);
    byId.set(run.id, run);
    (okByScenario.get(run.scenario) || okByScenario.set(run.scenario, []).get(run.scenario)).push(run.id);
  }
  for (const ids of okByScenario.values()) ids.sort();
  return { runs, byId, okByScenario };
}

function isValidJudgmentShape(saved) {
  if (!saved || saved.promptVersion !== JUDGE_PROMPT_VERSION) return false;
  if (typeof saved.inputHash !== "string" || !saved.inputHash) return false;
  if (!saved.mapping || typeof saved.mapping !== "object" || !Array.isArray(saved.scores)) return false;
  return !scoreError(saved.scores, Object.keys(saved.mapping));
}

function isValidEvalJudgment(saved, byId, okByScenario) {
  if (!isValidJudgmentShape(saved)) return false;
  const mappedIds = Object.values(saved.mapping).sort();
  if (!mappedIds.length || mappedIds.some((id) => !byId.has(id))) return false;
  const scenarios = new Set(mappedIds.map((id) => byId.get(id).scenario));
  if (scenarios.size !== 1) return false;
  const [scenario] = scenarios;
  return isDeepStrictEqual(mappedIds, okByScenario.get(scenario));
}

function loadValidatedEvalBatch(dir, { rootDir = ROOT_DIR } = {}) {
  const { batchId, hostPaths } = readBatchMeta(dir, rootDir);
  const { runs, byId, okByScenario } = loadEvalRuns(path.join(dir, "runs"), batchId, hostPaths);
  const judgeDir = path.join(dir, "judge");
  const judgments = {};
  if (fs.existsSync(judgeDir)) {
    for (const file of fs.readdirSync(judgeDir).filter((f) => f.endsWith(".json")).sort()) {
      const saved = readJson(path.join(judgeDir, file));
      if (!isValidEvalJudgment(saved, byId, okByScenario)) continue;
      for (const s of saved.scores) (judgments[saved.mapping[s.label]] ||= {})[saved.judge] = s;
    }
  }
  return { batchId, runs, judgments };
}

function resolveCraftKind(checked, scenarioKinds) {
  if (checked.kind && checked.kind !== "craft") return checked.kind;
  return scenarioKinds?.get(checked.scenario) || checked.kind || "craft";
}

function loadCraftRuns(runsDir, { batchId, hostPaths, scenarioFilter, kindFilter, scenarioKinds }) {
  const runs = [];
  if (!fs.existsSync(runsDir)) return runs;
  for (const id of fs.readdirSync(runsDir).sort()) {
    const rf = path.join(runsDir, id, "record.json");
    if (!fs.existsSync(rf)) continue;
    const checked = checkedRecord(batchId, rf, hostPaths);
    if (checked.status !== "ok") continue;
    const resolvedKind = resolveCraftKind(checked, scenarioKinds);
    if (scenarioFilter && !scenarioFilter.includes(checked.scenario)) continue;
    if (kindFilter && !kindFilter.includes(resolvedKind)) continue;
    const raw = fs.readFileSync(path.join(runsDir, id, "transcript.ndjson"), "utf8");
    runs.push({ ...checked, kind: resolvedKind, actions: sessionActions(parseTranscript(raw)) });
  }
  return runs;
}

function isValidRankShape(d, requireInputHash) {
  if (!d || d.promptVersion !== craft.CRAFT_PROMPT_VERSION) return false;
  if (requireInputHash && (typeof d.inputHash !== "string" || !d.inputHash)) return false;
  if (d.order !== "ab" && d.order !== "ba") return false;
  return ["A", "B", "tie"].includes(d.winner) && typeof d.reason === "string" && Boolean(d.reason.trim());
}

function readValidRankRecord(file, { requireInputHash, byRunId }) {
  const d = readJson(file);
  if (!isValidRankShape(d, requireInputHash)) return null;
  const left = byRunId.get(d.leftId);
  const right = byRunId.get(d.rightId);
  if (!left || !right || left.scenario !== d.scenario || right.scenario !== d.scenario) return null;
  return d;
}

function reconcilePairedVerdicts(paired, byRunId) {
  const reconciled = [];
  for (const { ab, ba } of paired.values()) {
    if (!ab || !ba || ab.leftId !== ba.leftId || ab.rightId !== ba.rightId) continue;
    reconciled.push({
      scenario: ab.scenario,
      pairId: ab.pairId,
      judge: ab.judge,
      left: byRunId.get(ab.leftId),
      right: byRunId.get(ab.rightId),
      verdict: craft.reconcileSwap(ab, ba),
    });
  }
  return reconciled;
}

function loadValidatedCraftBatch(dir, filter = null, { rootDir = ROOT_DIR } = {}) {
  const opts = Array.isArray(filter) ? { scenarios: filter } : filter || {};
  const { scenarios: scenarioFilter = null, kinds: kindFilter = null, scenarioKinds = null } = opts;
  const { batch, batchId, hostPaths } = readBatchMeta(dir, rootDir);
  const requireInputHash = Boolean(batch?.inputs);
  const runs = loadCraftRuns(path.join(dir, "runs"), { batchId, hostPaths, scenarioFilter, kindFilter, scenarioKinds });
  const byRunId = new Map(runs.map((r) => [r.id, r]));
  const paired = new Map();
  const rankDir = path.join(dir, "rank");
  if (fs.existsSync(rankDir)) {
    for (const file of fs.readdirSync(rankDir).filter((f) => f.endsWith(".json")).sort()) {
      const d = readValidRankRecord(path.join(rankDir, file), { requireInputHash, byRunId });
      if (!d) continue;
      const key = `${d.scenario}\t${d.pairId}\t${d.judge}`;
      const slot = paired.get(key) || {};
      slot[d.order] = d;
      paired.set(key, slot);
    }
  }
  const reconciled = reconcilePairedVerdicts(paired, byRunId);
  const total = reconciled.length;
  const consistent = reconciled.filter((x) => x.verdict.status === "consistent").length;
  return { batchId, runs, reconciled, swapConsistency: total > 0 ? consistent / total : null };
}

module.exports = {
  readBatchMeta,
  loadValidatedEvalBatch,
  loadValidatedCraftBatch,
};
