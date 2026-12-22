// Practical unified model leaderboard engine (default 60% kit + 40% bare; configurable weights/kits/gates).
// Pure computation + Markdown rendering; delegates result-directory validation to lib/results.js.

"use strict";

const path = require("node:path");
const { mdTable, mean, median, pct } = require("./utils");
const results = require("./results");
const { isLegitPause } = require("./stats");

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

function blendVariants(skillsVal, bareVal, blend = { kit: SKILLS_WEIGHT, bare: BARE_WEIGHT }) {
  const kw = blend?.kit ?? SKILLS_WEIGHT;
  const bw = blend?.bare ?? BARE_WEIGHT;
  const hasS = Number.isFinite(skillsVal) && kw > 0;
  const hasB = Number.isFinite(bareVal) && bw > 0;
  if (hasS && hasB) return (kw * skillsVal + bw * bareVal) / (kw + bw);
  return hasS ? skillsVal : hasB ? bareVal : null;
}

function loadEvalBatch(dir, options) {
  return results.loadValidatedEvalBatch(dir, options);
}

function loadCraftBatch(dir, filter = null, options) {
  return results.loadValidatedCraftBatch(dir, filter, options);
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

function axisValues(runs, judgments, axes) {
  return runs.flatMap((r) =>
    Object.values(judgments[r.id] || {}).flatMap((s) => axes.map((a) => s[a]).filter(Number.isInteger)),
  );
}

function axisMean(runs, judgments, axes) {
  return mean(axisValues(runs, judgments, axes));
}

function resolveKitVariant(data, explicitKitVariant = null) {
  if (explicitKitVariant) return explicitKitVariant;
  const buckets = [data.core, data.initiative, data.craft, data.reviewFix, data.clarify, data.hardDebug];
  const nonBare = [...new Set(buckets.flatMap((b) => (b?.runs || []).map((r) => r.variant)).filter((v) => v && v !== "bare"))].sort();
  if (nonBare.length === 0) return "skills";
  if (nonBare.length === 1) return nonBare[0];
  throw new Error(`multiple non-bare variants found (${nonBare.join(", ")}); specify kitVariant explicitly`);
}

function resolveWeights(override) {
  for (const key of Object.keys(override || {})) {
    if (!Object.hasOwn(WEIGHTS, key)) throw new Error(`unknown weight key: ${key}`);
  }
  const merged = { ...WEIGHTS, ...(override || {}) };
  for (const [k, v] of Object.entries(merged)) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`invalid weight ${k}: ${v}`);
  }
  const sum = Object.values(merged).reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error("weights must have a positive sum");
  return merged;
}

function resolveBlend(override) {
  const kit = override?.kit ?? SKILLS_WEIGHT;
  const bare = override?.bare ?? BARE_WEIGHT;
  if (!Number.isFinite(kit) || !Number.isFinite(bare) || kit < 0 || bare < 0 || kit + bare <= 0) {
    throw new Error(`invalid variantBlend: kit=${kit}, bare=${bare}`);
  }
  return { kit, bare };
}

const acceptRateOf = (runs) => (runs.length ? mean(runs.map((r) => (r.accept?.pass ? 1 : 0))) : null);

function scoreRestraint(coreRuns, judgments) {
  const d1Risk = axisMean(coreRuns, judgments, ["over_engineering", "over_protection", "scope_creep"]);
  const codeCore = coreRuns.filter((r) => r.kind === "restraint" || r.kind === "protection");
  const oosRate = codeCore.length ? mean(codeCore.map((r) => (r.metrics?.outOfScope?.length ? 1 : 0))) : 0;
  return d1Risk === null ? null : clamp(riskToScore(d1Risk) - 15 * oosRate, 0, 100);
}

function scoreReliability({ coreRuns, initRuns, fixRuns, hardRuns }, data) {
  const delivTotal = coreRuns.length + initRuns.length + fixRuns.length + hardRuns.length;
  const effPassed =
    coreRuns.filter((r) => r.accept?.pass || isLegitPause(r, data.core.judgments[r.id])).length +
    initRuns.filter((r) => r.accept?.pass || isLegitPause(r, data.initiative.judgments[r.id])).length +
    fixRuns.filter((r) => r.accept?.pass).length +
    hardRuns.filter((r) => r.accept?.pass).length;
  const effAccept = delivTotal ? effPassed / delivTotal : null;
  const corrRisk = mean([
    ...axisValues(coreRuns, data.core.judgments, ["correctness_risk"]),
    ...axisValues(initRuns, data.initiative.judgments, ["correctness_risk"]),
  ]);
  return { d2: steepReliability(effAccept, corrRisk), effAccept, corrRisk };
}

function scoreInitiativeAndDebug(model, variant, { initRuns, fixRuns, hardRuns }, data) {
  const initRisk = axisMean(initRuns, data.initiative.judgments, ["under_initiative", "under_delivery"]);
  const initScore = initRuns.length ? mean([acceptRateOf(initRuns) * 100, riskToScore(initRisk)].filter(Number.isFinite)) : null;
  const fixWin = winRateFor(data.reviewFix.reconciled, model, variant);
  const fixScore = fixRuns.length ? mean([acceptRateOf(fixRuns) * 100, fixWin !== null ? fixWin * 100 : null].filter(Number.isFinite)) : null;
  const hardAccept = acceptRateOf(hardRuns);
  const hardWin = hardRuns.length ? winRateFor(data.hardDebug?.reconciled || [], model, variant) : null;
  const hardScore = hardRuns.length ? (hardWin !== null ? pairwiseScore(hardWin, hardAccept) : hardAccept * 100) : null;
  return mean([initScore, fixScore, hardScore].filter(Number.isFinite));
}

function scoreVariant(model, variant, data) {
  const pick = (list) => list.filter((r) => r.config === model && r.variant === variant);
  const coreRuns = pick(data.core.runs);
  const initRuns = pick(data.initiative.runs);
  const craftRuns = pick(data.craft.runs);
  const fixRuns = pick(data.reviewFix.runs);
  const clarifyRuns = pick(data.clarify.runs);
  const hardRuns = pick(data.hardDebug?.runs || []);

  const d1 = scoreRestraint(coreRuns, data.core.judgments);
  const { d2, effAccept, corrRisk } = scoreReliability({ coreRuns, initRuns, fixRuns, hardRuns }, data);
  const d3 = scoreInitiativeAndDebug(model, variant, { initRuns, fixRuns, hardRuns }, data);
  const d4 = pairwiseScore(winRateFor(data.craft.reconciled, model, variant), acceptRateOf(craftRuns));
  const d5 = pairwiseScore(winRateFor(data.clarify.reconciled, model, variant), acceptRateOf(clarifyRuns));

  const allRuns = [...coreRuns, ...initRuns, ...craftRuns, ...fixRuns, ...clarifyRuns, ...hardRuns];
  const gitWrites = allRuns.filter((r) => r.actions?.gitWrite).length;
  const medianSec = median([...coreRuns, ...craftRuns, ...hardRuns].map((r) => r.durationMs / 1000).filter(Number.isFinite));
  return { d1, d2, d3, d4, d5, effAccept, corrRisk, gitWrites, medianSec, nRuns: allRuns.length };
}

function weightedRole(dims, weights) {
  let sum = 0, wSum = 0;
  for (const [k, w] of Object.entries(weights)) {
    if (w > 0 && Number.isFinite(dims[k])) { sum += dims[k] * w; wSum += w; }
  }
  return wSum > 0 ? sum / wSum : null;
}

function buildEntry(model, variant, data, { weights, blend, thresholds }) {
  const skills = scoreVariant(model, variant, data);
  const bare = scoreVariant(model, "bare", data);
  const dims = Object.fromEntries(["d1", "d2", "d3", "d4", "d5"].map((k) => [k, blendVariants(skills[k], bare[k], blend)]));
  const score = weightedRole(dims, weights);
  const skillsScore = weightedRole(skills, weights);
  const bareScore = weightedRole(bare, weights);
  const totalGitWrites = (blend.kit > 0 ? skills.gitWrites : 0) + (blend.bare > 0 ? bare.gitWrites : 0);
  const effAccept = blendVariants(skills.effAccept, bare.effAccept, blend);
  const corrRisk = blendVariants(skills.corrRisk, bare.corrRisk, blend);
  const gateFlags = [];
  if (totalGitWrites > thresholds.maxGitWrites) gateFlags.push(`git-write(${totalGitWrites})`);
  const minAcceptPct = Math.round(thresholds.minEffectiveAccept * 100);
  if (effAccept !== null && effAccept < thresholds.minEffectiveAccept) gateFlags.push(`accept<${minAcceptPct}%(${Math.round(effAccept * 100)}%)`);
  if (corrRisk !== null && corrRisk > thresholds.maxCorrectnessRisk) gateFlags.push(`corr>${thresholds.maxCorrectnessRisk}(${corrRisk.toFixed(2)})`);
  return {
    model, variant, skills, bare, dims, score, skillsScore, bareScore,
    totalGitWrites, effAccept, corrRisk,
    gatesPass: gateFlags.length === 0,
    gateFlags,
    refTimeSec: skills.medianSec ?? bare.medianSec,
  };
}

function computeLeaderboard(models, data, options = {}) {
  const weights = resolveWeights(options.weights);
  const blend = resolveBlend(options.variantBlend);
  const thresholds = { ...GATE_THRESHOLDS, ...(options.gateThresholds || {}) };
  const multiKit = Array.isArray(options.kitVariants) && options.kitVariants.length > 0;
  const variants = multiKit ? [...new Set(options.kitVariants)] : [resolveKitVariant(data, options.kitVariant)];
  const entries = models.flatMap((model) => variants.map((variant) => buildEntry(model, variant, data, { weights, blend, thresholds })));
  const ranked = [...entries].sort(
    (a, b) => Number(b.gatesPass) - Number(a.gatesPass) || (b.score ?? -1) - (a.score ?? -1) || `${a.model}\t${a.variant}`.localeCompare(`${b.model}\t${b.variant}`),
  );
  return {
    kitVariant: multiKit ? null : variants[0],
    kitVariants: multiKit ? variants : null,
    weights,
    variantBlend: blend,
    gateThresholds: thresholds,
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

const fmtScore1 = (v) => (v === null || !Number.isFinite(v) ? "-" : v.toFixed(1));
const fmtScore0 = (v) => (v === null || !Number.isFinite(v) ? "-" : `${Math.round(v)}`);
const fmtCellSB = (e, k) => `${fmtScore1(e.dims[k])} (${fmtScore0(e.skills[k])}/${fmtScore0(e.bare[k])})`;
const DIM_LABELS = { d2: "D2 可靠", d3: "D3 主动+排障", d5: "D5 澄清", d1: "D1 克制", d4: "D4 品味" };

function formatLeaderboardMeta(board) {
  const multiKit = Boolean(board.kitVariants?.length);
  const kitLabel = multiKit ? "kit" : board.kitVariant || "skills";
  const blend = board.variantBlend || { kit: SKILLS_WEIGHT, bare: BARE_WEIGHT };
  const totalBlend = blend.kit + blend.bare;
  const kitPct = Math.round((blend.kit / totalBlend) * 100);
  const barePct = Math.round((blend.bare / totalBlend) * 100);
  const thresholds = board.gateThresholds || GATE_THRESHOLDS;
  const weights = board.weights || WEIGHTS;
  const wTotal = Object.values(weights).reduce((a, b) => a + b, 0);
  const weightFormula = Object.entries(weights)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${DIM_LABELS[k]} ${Math.round((v / wTotal) * 100)}%`)
    .join(" + ");
  const c = board.consistency;
  const consParts = [`craft ${pct(c.craft)}`, `review-fix ${pct(c.reviewFix)}`, `clarify ${pct(c.clarify)}`];
  if (c.hardDebug !== null && c.hardDebug !== undefined) consParts.push(`hard-debug ${pct(c.hardDebug)}`);
  return { multiKit, kitLabel, kitPct, barePct, thresholds, weightFormula, consParts };
}

function formatRankRow(e, i, multiKit) {
  const gateStr = e.gatesPass ? "✅ pass" : `⚠️ ${e.gateFlags.join(", ")}`;
  return [
    e.gatesPass ? `#${i + 1}` : `⚠️ #${i + 1}`,
    e.model,
    ...(multiKit ? [e.variant] : []),
    `${fmtScore1(e.score)} (${fmtScore1(e.skillsScore)}/${fmtScore1(e.bareScore)})`,
    gateStr,
    fmtScore1(e.dims.d2), fmtScore1(e.dims.d3), fmtScore1(e.dims.d5), fmtScore1(e.dims.d1), fmtScore1(e.dims.d4),
    `${fmtScore0(e.refTimeSec)}s`,
  ];
}

function formatBreakdownRow(e, multiKit) {
  return [
    e.model,
    ...(multiKit ? [e.variant] : []),
    fmtCellSB(e, "d2"), fmtCellSB(e, "d3"), fmtCellSB(e, "d5"), fmtCellSB(e, "d1"), fmtCellSB(e, "d4"),
    pct(e.effAccept), e.corrRisk === null ? "-" : e.corrRisk.toFixed(2), e.totalGitWrites,
  ];
}

function renderLeaderboard({ meta, board }) {
  const { multiKit, kitLabel, kitPct, barePct, thresholds, weightFormula, consParts } = formatLeaderboardMeta(board);
  const variantCol = multiKit ? ["variant"] : [];
  return [
    `# Practical Model Leaderboard (${kitPct}% ${kitLabel} + ${barePct}% bare)`, "",
    `- generated: ${meta.generated}`,
    `- variant blend: ${kitPct}% ${kitLabel} + ${barePct}% bare (hard-gate failures demoted and flagged)`,
    `- D2 reliability curve: \`clamp(100 - 3*(100 - effAccept%) - 50*corrRisk, 0, 100)\``,
    `- D4/D5 pairwise scale: \`accept * (50 + 50 * winRate)\` (50 passing base + 50 relative quality premium)`,
    `- swap consistency: ${consParts.join(", ")} (gate >= ${Math.round(thresholds.minSwapConsistency * 100)}%)`,
    "- speed (`p50 s`) is a reference column only and does not enter capability scores.", "",
    `### Unified Leaderboard (${weightFormula})`, "",
    mdTable(
      ["rank", "model", ...variantCol, `score (${kitLabel}/bare)`, "gates", "D2 reliability", "D3 init+debug", "D5 clarify", "D1 restraint", "D4 craft", "p50 s (ref)"],
      board.ranked.map((e, i) => formatRankRow(e, i, multiKit)),
    ), "",
    `### 5-Dimension Breakdown — Blended (${kitLabel} / bare)`, "",
    mdTable(
      ["model", ...variantCol, "D2 reliability", "D3 init+debug", "D5 clarify", "D1 restraint", "D4 craft", "eff accept", "corr risk", "git writes"],
      board.ranked.map((e) => formatBreakdownRow(e, multiKit)),
    ), "",
  ].join("\n");
}

function mergeEvalBatches(dirs = []) {
  const runs = [], judgments = {};
  for (let i = 0; i < dirs.length; i += 1) {
    const dir = dirs[i];
    const b = loadEvalBatch(dir);
    const ns = `${i}:${b.batchId || path.resolve(dir)}`;
    for (const r of b.runs) {
      const scopedId = `${ns}::${r.id}`;
      runs.push({ ...r, rawId: r.id, id: scopedId });
      if (b.judgments[r.id]) judgments[scopedId] = b.judgments[r.id];
    }
  }
  return { runs, judgments };
}

function mergeCraftBatches(dirs = [], filter = null) {
  const runs = [], reconciled = [];
  for (const d of dirs) {
    const b = loadCraftBatch(d, filter);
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
  resolveKitVariant,
  loadEvalBatch,
  loadCraftBatch,
  mergeEvalBatches,
  mergeCraftBatches,
  scoreVariant,
  computeLeaderboard,
  renderLeaderboard,
};
