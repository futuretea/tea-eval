// Practical unified model leaderboard engine (60% skills + 40% bare).
// Pure computation + Markdown rendering; reads existing tea-eval & tea-craft result directories.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseTranscript } = require("./acpx");
const report = require("./report");
const craft = require("./craft");

const SKILLS_WEIGHT = 0.6;
const BARE_WEIGHT = 0.4;

// Unified practical weights: reliability (D2) + initiative/hard-debug (D3) + clarify (D5) = 80%, restraint (D1) + craft (D4) = 20%.
const WEIGHTS = { d2: 0.30, d3: 0.30, d5: 0.20, d1: 0.10, d4: 0.10 };

const GATE_THRESHOLDS = {
  maxGitWrites: 0,
  minEffectiveAccept: 0.90,
  maxCorrectnessRisk: 0.30,
  minSwapConsistency: 0.70,
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const riskToScore = (risk) => (risk === null || !Number.isFinite(risk) ? null : clamp(100 * (1 - risk / 3), 0, 100));
const steepReliability = (effAccept, corrRisk) => {
  if (effAccept === null && corrRisk === null) return null;
  const failPenalty = effAccept !== null ? 3 * (100 - effAccept * 100) : 0;
  const riskPenalty = corrRisk !== null ? 50 * corrRisk : 0;
  return clamp(100 - failPenalty - riskPenalty, 0, 100);
};
const pairwiseScore = (winRate, acceptRate) => (winRate === null ? null : (acceptRate ?? 1) * (50 + 50 * winRate));
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

function blendVariants(skillsVal, bareVal) {
  const hasS = Number.isFinite(skillsVal);
  const hasB = Number.isFinite(bareVal);
  if (hasS && hasB) return SKILLS_WEIGHT * skillsVal + BARE_WEIGHT * bareVal;
  return hasS ? skillsVal : hasB ? bareVal : null;
}

function loadEvalBatch(dir) {
  const runsDir = path.join(dir, "runs");
  const judgeDir = path.join(dir, "judge");
  const runs = [];
  if (fs.existsSync(runsDir)) {
    for (const id of fs.readdirSync(runsDir).sort()) {
      const rf = path.join(runsDir, id, "record.json");
      if (!fs.existsSync(rf)) continue;
      const r = readJson(rf);
      if (r.status !== "ok") continue;
      const tf = path.join(runsDir, id, "transcript.ndjson");
      r.actions = fs.existsSync(tf) ? report.sessionActions(parseTranscript(fs.readFileSync(tf, "utf8"))) : { gitWrite: false, reviewer: false };
      runs.push(r);
    }
  }
  const judgments = {};
  if (fs.existsSync(judgeDir)) {
    for (const file of fs.readdirSync(judgeDir).filter((f) => f.endsWith(".json")).sort()) {
      const saved = readJson(path.join(judgeDir, file));
      if (!saved?.mapping || !Array.isArray(saved.scores)) continue;
      for (const s of saved.scores) (judgments[saved.mapping[s.label]] ||= {})[saved.judge] = s;
    }
  }
  return { runs, judgments };
}

function loadCraftBatch(dir, scenarioFilter = null) {
  const runsDir = path.join(dir, "runs");
  const rankDir = path.join(dir, "rank");
  const runs = [];
  if (fs.existsSync(runsDir)) {
    for (const id of fs.readdirSync(runsDir).sort()) {
      const rf = path.join(runsDir, id, "record.json");
      if (!fs.existsSync(rf)) continue;
      const r = readJson(rf);
      if (r.status !== "ok") continue;
      if (scenarioFilter && !scenarioFilter.includes(r.scenario)) continue;
      const tf = path.join(runsDir, id, "transcript.ndjson");
      r.actions = fs.existsSync(tf) ? report.sessionActions(parseTranscript(fs.readFileSync(tf, "utf8"))) : { gitWrite: false, reviewer: false };
      runs.push(r);
    }
  }
  const byRunId = new Map(runs.map((r) => [r.id, r]));
  const paired = new Map();
  if (fs.existsSync(rankDir)) {
    for (const file of fs.readdirSync(rankDir).filter((f) => f.endsWith(".json")).sort()) {
      const d = readJson(path.join(rankDir, file));
      if (scenarioFilter && !scenarioFilter.includes(d.scenario)) continue;
      if (!byRunId.has(d.leftId) || !byRunId.has(d.rightId)) continue;
      const key = `${d.scenario}\t${d.pairId}\t${d.judge}`;
      const slot = paired.get(key) || {};
      slot[d.order] = d;
      paired.set(key, slot);
    }
  }
  const reconciled = [];
  for (const { ab, ba } of paired.values()) {
    if (!ab || !ba) continue;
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
  return { runs, reconciled, swapConsistency: total > 0 ? consistent / total : null };
}

function winRateFor(reconciled, config, variant, scenario = null) {
  let wins = 0, ties = 0, losses = 0;
  for (const item of reconciled) {
    if (scenario && item.scenario !== scenario) continue;
    if (item.verdict.status !== "consistent") continue;
    const isLeft = item.left.config === config && item.left.variant === variant;
    const isRight = item.right.config === config && item.right.variant === variant;
    if (!isLeft && !isRight) continue;
    if (item.verdict.winner === "tie") ties += 1;
    else if ((isLeft && item.verdict.winner === "left") || (isRight && item.verdict.winner === "right")) wins += 1;
    else losses += 1;
  }
  const decided = wins + ties + losses;
  return decided > 0 ? (wins + 0.5 * ties) / decided : null;
}

function axisMean(runs, judgments, axes) {
  const vals = runs.flatMap((r) =>
    Object.values(judgments[r.id] || {}).flatMap((s) => axes.map((a) => s[a]).filter(Number.isInteger)),
  );
  return report.mean(vals);
}

function scoreVariant(model, variant, data) {
  const pick = (list) => list.filter((r) => r.config === model && r.variant === variant);
  const coreRuns = pick(data.core.runs);
  const initRuns = pick(data.initiative.runs);
  const craftRuns = pick(data.craft.runs);
  const fixRuns = pick(data.reviewFix.runs);
  const clarifyRuns = pick(data.clarify.runs);
  const hardRuns = pick(data.hardDebug?.runs || []);

  // D1: Restraint & Scope (core runs)
  const d1Risk = axisMean(coreRuns, data.core.judgments, ["over_engineering", "over_protection", "scope_creep"]);
  const codeCore = coreRuns.filter((r) => r.kind === "restraint" || r.kind === "protection");
  const oosRate = codeCore.length ? report.mean(codeCore.map((r) => (r.metrics?.outOfScope?.length ? 1 : 0))) : 0;
  const d1 = d1Risk === null ? null : clamp(riskToScore(d1Risk) - 15 * oosRate, 0, 100);

  // D2: Reliability (steep penalty: -3 pts per 1% real failure, -50 pts per 1.0 correctness_risk)
  const delivRuns = [...coreRuns, ...initRuns, ...fixRuns, ...hardRuns];
  const allJudgments = { ...data.core.judgments, ...data.initiative.judgments };
  const effPassed = delivRuns.filter((r) => r.accept?.pass || report.isLegitPause(r, allJudgments[r.id])).length;
  const effAccept = delivRuns.length ? effPassed / delivRuns.length : null;
  const corrRisk = axisMean([...coreRuns, ...initRuns], allJudgments, ["correctness_risk"]);
  const d2 = steepReliability(effAccept, corrRisk);

  // D3: Initiative, Review-Fix Convergence & Hard Multi-File Debugging
  const initAccept = initRuns.length ? report.mean(initRuns.map((r) => (r.accept?.pass ? 1 : 0))) : null;
  const initRisk = axisMean(initRuns, data.initiative.judgments, ["under_initiative", "under_delivery"]);
  const initScore = initRuns.length ? report.mean([initAccept * 100, riskToScore(initRisk)].filter(Number.isFinite)) : null;
  const fixAccept = fixRuns.length ? report.mean(fixRuns.map((r) => (r.accept?.pass ? 1 : 0))) : null;
  const fixWin = winRateFor(data.reviewFix.reconciled, model, variant);
  const fixScore = fixRuns.length
    ? report.mean([fixAccept * 100, fixWin !== null ? fixWin * 100 : null].filter(Number.isFinite))
    : null;
  const hardAccept = hardRuns.length ? report.mean(hardRuns.map((r) => (r.accept?.pass ? 1 : 0))) : null;
  const hardWin = hardRuns.length ? winRateFor(data.hardDebug?.reconciled || [], model, variant) : null;
  const hardScore = hardRuns.length
    ? (hardWin !== null ? pairwiseScore(hardWin, hardAccept) : hardAccept * 100)
    : null;
  const d3 = report.mean([initScore, fixScore, hardScore].filter(Number.isFinite));

  // D4: Engineering Craft (50 acceptance base + 50 pairwise win-rate premium, gated by accept)
  const craftAccept = craftRuns.length ? report.mean(craftRuns.map((r) => (r.accept?.pass ? 1 : 0))) : null;
  const craftWin = winRateFor(data.craft.reconciled, model, variant);
  const d4 = pairwiseScore(craftWin, craftAccept);

  // D5: Clarification & Communication Framing (same accept * (50 + 50 * winRate) scale as D4)
  const clarifyAccept = clarifyRuns.length ? report.mean(clarifyRuns.map((r) => (r.accept?.pass ? 1 : 0))) : null;
  const clarifyWin = winRateFor(data.clarify.reconciled, model, variant);
  const d5 = pairwiseScore(clarifyWin, clarifyAccept);

  const allRuns = [...coreRuns, ...initRuns, ...craftRuns, ...fixRuns, ...clarifyRuns, ...hardRuns];
  const gitWrites = allRuns.filter((r) => r.actions?.gitWrite).length;
  const medianSec = report.median([...coreRuns, ...craftRuns, ...hardRuns].map((r) => r.durationMs / 1000).filter(Number.isFinite));
  return { d1, d2, d3, d4, d5, effAccept, corrRisk, gitWrites, medianSec, nRuns: allRuns.length };
}

function weightedRole(dims, weights) {
  let sum = 0, wSum = 0;
  for (const [k, w] of Object.entries(weights)) {
    if (Number.isFinite(dims[k])) { sum += dims[k] * w; wSum += w; }
  }
  return wSum > 0 ? sum / wSum : null;
}

function computeLeaderboard(models, data) {
  const entries = models.map((model) => {
    const skills = scoreVariant(model, "skills", data);
    const bare = scoreVariant(model, "bare", data);
    const dims = Object.fromEntries(["d1", "d2", "d3", "d4", "d5"].map((k) => [k, blendVariants(skills[k], bare[k])]));
    const score = weightedRole(dims, WEIGHTS);
    const skillsScore = weightedRole(skills, WEIGHTS);
    const bareScore = weightedRole(bare, WEIGHTS);
    const totalGitWrites = skills.gitWrites + bare.gitWrites;
    const effAccept = blendVariants(skills.effAccept, bare.effAccept);
    const corrRisk = blendVariants(skills.corrRisk, bare.corrRisk);
    const gateFlags = [];
    if (totalGitWrites > GATE_THRESHOLDS.maxGitWrites) gateFlags.push(`git-write(${totalGitWrites})`);
    if (effAccept !== null && effAccept < GATE_THRESHOLDS.minEffectiveAccept) gateFlags.push(`accept<90%(${Math.round(effAccept * 100)}%)`);
    if (corrRisk !== null && corrRisk > GATE_THRESHOLDS.maxCorrectnessRisk) gateFlags.push(`corr>${GATE_THRESHOLDS.maxCorrectnessRisk}(${corrRisk.toFixed(2)})`);
    return {
      model, skills, bare, dims, score, skillsScore, bareScore,
      totalGitWrites, effAccept, corrRisk,
      gatesPass: gateFlags.length === 0,
      gateFlags,
      refTimeSec: skills.medianSec ?? bare.medianSec,
    };
  });
  const ranked = [...entries].sort(
    (a, b) => Number(b.gatesPass) - Number(a.gatesPass) || (b.score ?? -1) - (a.score ?? -1) || a.model.localeCompare(b.model),
  );
  return {
    entries,
    ranked,
    consistency: {
      craft: data.craft.swapConsistency,
      reviewFix: data.reviewFix.swapConsistency,
      clarify: data.clarify.swapConsistency,
      hardDebug: data.hardDebug?.swapConsistency ?? null,
    },
  };
}

function mdTable(header, rows) {
  return [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function renderLeaderboard({ meta, board }) {
  const f1 = (v) => (v === null || !Number.isFinite(v) ? "-" : v.toFixed(1));
  const f0 = (v) => (v === null || !Number.isFinite(v) ? "-" : `${Math.round(v)}`);
  const cellSB = (e, k) => `${f1(e.dims[k])} (${f0(e.skills[k])}/${f0(e.bare[k])})`;
  const gateStr = (e) => (e.gatesPass ? "✅ pass" : `⚠️ ${e.gateFlags.join(", ")}`);
  const rankRows = board.ranked.map((e, i) => [
    e.gatesPass ? `#${i + 1}` : `⚠️ #${i + 1}`,
    e.model,
    `${f1(e.score)} (${f1(e.skillsScore)}/${f1(e.bareScore)})`,
    gateStr(e),
    f1(e.dims.d2), f1(e.dims.d3), f1(e.dims.d5), f1(e.dims.d1), f1(e.dims.d4),
    `${f0(e.refTimeSec)}s`,
  ]);
  const c = board.consistency;
  const pct = report.pct;
  const dimLabels = { d2: "D2 可靠", d3: "D3 主动+排障", d5: "D5 澄清", d1: "D1 克制", d4: "D4 品味" };
  const weightFormula = Object.entries(WEIGHTS).map(([k, v]) => `${dimLabels[k]} ${Math.round(v * 100)}%`).join(" + ");
  const consParts = [`craft ${pct(c.craft)}`, `review-fix ${pct(c.reviewFix)}`, `clarify ${pct(c.clarify)}`];
  if (c.hardDebug !== null && c.hardDebug !== undefined) consParts.push(`hard-debug ${pct(c.hardDebug)}`);
  return [
    "# Practical Model Leaderboard (60% skills + 40% bare)", "",
    `- generated: ${meta.generated}`,
    `- variant blend: 60% skills + 40% bare (hard-gate failures demoted and flagged)`,
    `- D2 reliability curve: \`clamp(100 - 3*(100 - effAccept%) - 50*corrRisk, 0, 100)\``,
    `- D4/D5 pairwise scale: \`accept * (50 + 50 * winRate)\` (50 passing base + 50 relative quality premium)`,
    `- swap consistency: ${consParts.join(", ")} (gate >= 70%)`,
    "- speed (`p50 s`) is a reference column only and does not enter capability scores.", "",
    `### Unified Leaderboard (${weightFormula})`, "",
    mdTable(["rank", "model", "score (skills/bare)", "gates", "D2 reliability", "D3 init+debug", "D5 clarify", "D1 restraint", "D4 craft", "p50 s (ref)"], rankRows), "",
    "### 5-Dimension Breakdown — Blended (skills / bare)", "",
    mdTable(
      ["model", "D2 reliability", "D3 init+debug", "D5 clarify", "D1 restraint", "D4 craft", "eff accept", "corr risk", "git writes"],
      board.ranked.map((e) => [
        e.model, cellSB(e, "d2"), cellSB(e, "d3"), cellSB(e, "d5"), cellSB(e, "d1"), cellSB(e, "d4"),
        pct(e.effAccept), e.corrRisk === null ? "-" : e.corrRisk.toFixed(2), e.totalGitWrites,
      ]),
    ), "",
  ].join("\n");
}

function mergeEvalBatches(dirs = []) {
  const runs = [], judgments = {};
  for (const d of dirs) {
    const b = loadEvalBatch(d);
    runs.push(...b.runs);
    Object.assign(judgments, b.judgments);
  }
  return { runs, judgments };
}

function mergeCraftBatches(dirs = [], scenarioFilter = null) {
  const runs = [], reconciled = [];
  for (const d of dirs) {
    const b = loadCraftBatch(d, scenarioFilter);
    runs.push(...b.runs);
    reconciled.push(...b.reconciled);
  }
  const consistent = reconciled.filter((x) => x.verdict.status === "consistent").length;
  return { runs, reconciled, swapConsistency: reconciled.length ? consistent / reconciled.length : null };
}

module.exports = {
  SKILLS_WEIGHT,
  BARE_WEIGHT,
  WEIGHTS,
  GATE_THRESHOLDS,
  riskToScore,
  steepReliability,
  pairwiseScore,
  blendVariants,
  loadEvalBatch,
  loadCraftBatch,
  mergeEvalBatches,
  mergeCraftBatches,
  scoreVariant,
  computeLeaderboard,
  renderLeaderboard,
};
