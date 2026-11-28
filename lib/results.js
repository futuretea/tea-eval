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

function loadValidatedEvalBatch(dir, { rootDir = ROOT_DIR } = {}) {
  const { batchId, hostPaths } = readBatchMeta(dir, rootDir);
  const runsDir = path.join(dir, "runs");
  const judgeDir = path.join(dir, "judge");
  const runs = [];
  const byId = new Map();
  const okByScenario = new Map();
  if (fs.existsSync(runsDir)) {
    for (const id of fs.readdirSync(runsDir).sort()) {
      const rf = path.join(runsDir, id, "record.json");
      if (!fs.existsSync(rf)) continue;
      const checked = checkedRecord(batchId, rf, hostPaths);
      if (checked.status !== "ok") continue;
      const tf = path.join(runsDir, id, "transcript.ndjson");
      const raw = fs.readFileSync(tf, "utf8");
      const run = { ...checked, actions: sessionActions(parseTranscript(raw)) };
      runs.push(run);
      byId.set(run.id, run);
      (okByScenario.get(run.scenario) || okByScenario.set(run.scenario, []).get(run.scenario)).push(run.id);
    }
  }
  for (const ids of okByScenario.values()) ids.sort();
  const judgments = {};
  if (fs.existsSync(judgeDir)) {
    for (const file of fs.readdirSync(judgeDir).filter((f) => f.endsWith(".json")).sort()) {
      const saved = readJson(path.join(judgeDir, file));
      if (!saved || saved.promptVersion !== JUDGE_PROMPT_VERSION) continue;
      if (typeof saved.inputHash !== "string" || !saved.inputHash) continue;
      if (!saved.mapping || typeof saved.mapping !== "object" || !Array.isArray(saved.scores)) continue;
      if (scoreError(saved.scores, Object.keys(saved.mapping))) continue;
      const mappedIds = Object.values(saved.mapping).sort();
      if (!mappedIds.length || mappedIds.some((id) => !byId.has(id))) continue;
      const scenarios = new Set(mappedIds.map((id) => byId.get(id).scenario));
      if (scenarios.size !== 1) continue;
      const [scenario] = scenarios;
      if (!isDeepStrictEqual(mappedIds, okByScenario.get(scenario))) continue;
      for (const s of saved.scores) (judgments[saved.mapping[s.label]] ||= {})[saved.judge] = s;
    }
  }
  return { batchId, runs, judgments };
}

function loadValidatedCraftBatch(dir, filter = null, { rootDir = ROOT_DIR } = {}) {
  const opts = Array.isArray(filter) ? { scenarios: filter } : filter || {};
  const { scenarios: scenarioFilter = null, kinds: kindFilter = null, scenarioKinds = null } = opts;
  const { batch, batchId, hostPaths } = readBatchMeta(dir, rootDir);
  const requireInputHash = Boolean(batch?.inputs);
  const runsDir = path.join(dir, "runs");
  const rankDir = path.join(dir, "rank");
  const runs = [];
  if (fs.existsSync(runsDir)) {
    for (const id of fs.readdirSync(runsDir).sort()) {
      const rf = path.join(runsDir, id, "record.json");
      if (!fs.existsSync(rf)) continue;
      const checked = checkedRecord(batchId, rf, hostPaths);
      if (checked.status !== "ok") continue;
      const resolvedKind = checked.kind && checked.kind !== "craft" ? checked.kind : scenarioKinds?.get(checked.scenario) || checked.kind || "craft";
      if (scenarioFilter && !scenarioFilter.includes(checked.scenario)) continue;
      if (kindFilter && !kindFilter.includes(resolvedKind)) continue;
      const tf = path.join(runsDir, id, "transcript.ndjson");
      const raw = fs.readFileSync(tf, "utf8");
      runs.push({ ...checked, kind: resolvedKind, actions: sessionActions(parseTranscript(raw)) });
    }
  }
  const byRunId = new Map(runs.map((r) => [r.id, r]));
  const paired = new Map();
  if (fs.existsSync(rankDir)) {
    for (const file of fs.readdirSync(rankDir).filter((f) => f.endsWith(".json")).sort()) {
      const d = readJson(path.join(rankDir, file));
      if (!d || d.promptVersion !== craft.CRAFT_PROMPT_VERSION) continue;
      if (requireInputHash && (typeof d.inputHash !== "string" || !d.inputHash)) continue;
      if (d.order !== "ab" && d.order !== "ba") continue;
      if (!["A", "B", "tie"].includes(d.winner) || typeof d.reason !== "string" || !d.reason.trim()) continue;
      const left = byRunId.get(d.leftId);
      const right = byRunId.get(d.rightId);
      if (!left || !right || left.scenario !== d.scenario || right.scenario !== d.scenario) continue;
      const key = `${d.scenario}\t${d.pairId}\t${d.judge}`;
      const slot = paired.get(key) || {};
      slot[d.order] = d;
      paired.set(key, slot);
    }
  }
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
  const total = reconciled.length;
  const consistent = reconciled.filter((x) => x.verdict.status === "consistent").length;
  return { batchId, runs, reconciled, swapConsistency: total > 0 ? consistent / total : null };
}

module.exports = {
  readBatchMeta,
  loadValidatedEvalBatch,
  loadValidatedCraftBatch,
};
