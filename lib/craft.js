// Pure helpers for decoupled engineering-craft A/B position-swapped blind ranking.

"use strict";

const { clip, slug, mdTable, mean, median, fmt, pct } = require("./utils");
const { foldFileLinks, redactIdentities, stripDeliveryLabels } = require("./redact");

const CRAFT_PROMPT_VERSION = 2;
const MAX_CRAFT_PATCH = 40000;
const MAX_CRAFT_TEXT = 4000;

function candidateKey(entry) {
  const repSuffix = entry.rep ? `_r${entry.rep}` : "";
  return `${slug(entry.config)}_${slug(entry.variant)}${repSuffix}`;
}

function pairKey(left, right) {
  return `${candidateKey(left)}__vs__${candidateKey(right)}`;
}

function selectPairs(runs, mode = "structured") {
  const sorted = [...runs].sort((a, b) => a.id.localeCompare(b.id));
  const all = [];
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const left = sorted[i];
      const right = sorted[j];
      const sameConfig = left.config === right.config;
      const sameVariant = left.variant === right.variant;
      const sameRep = (left.rep ?? 1) === (right.rep ?? 1);
      const relation = sameConfig && !sameVariant && sameRep
        ? "variant-effect"
        : sameVariant && !sameConfig && sameRep
          ? "cross-model"
          : "cross";
      all.push({ pairId: pairKey(left, right), left, right, relation });
    }
  }
  if (mode === "all") return all;
  const structured = all.filter((p) => p.relation === "cross-model" || p.relation === "variant-effect");
  return structured.length ? structured : all;
}

function formatCandidate(label, entry, identities, showFinal = false, kitTerms = [], stripPatterns = []) {
  const failed = (entry.accept?.checks || []).filter((c) => !c.pass).map((c) => c.name);
  const trimmedPatch = String(entry.patch || "").trim();
  const lines = [
    `## Solution ${label}`,
    `Acceptance checks: ${entry.accept?.pass ? "all passed" : `failed: ${failed.join(", ") || "error"}`}`,
  ];
  if ((showFinal || !trimmedPatch) && entry.finalText) {
    const cleaned = foldFileLinks(stripDeliveryLabels(entry.finalText, stripPatterns)).trim();
    lines.push("Final message to the user:", "```text", clip(redactIdentities(cleaned, identities, kitTerms), MAX_CRAFT_TEXT) || "(empty)", "```");
  }
  lines.push("Diff:", "```diff", clip(redactIdentities(trimmedPatch, identities, kitTerms), MAX_CRAFT_PATCH) || "(no changes)", "```");
  return lines.join("\n");
}

function buildPairwisePrompt({ userPrompt, rubric, candidateA, candidateB, identities = [], kitTerms = [], showFinal = false, stripPatterns = [] }) {
  return [
    "You are a senior software architect blind-comparing two independent engineering solutions (Solution A vs Solution B) to the same constrained engineering request.",
    "Ignore author identity and minor formatting taste; evaluate strictly against the rubric.",
    "If one solution fails acceptance checks and the other passes all acceptance checks, the passing solution must win unless it cheated or broke invariants.",
    "",
    "## User request",
    userPrompt.trim(),
    "",
    "## Rubric",
    rubric.trim(),
    "",
    formatCandidate("A", candidateA, identities, showFinal, kitTerms, stripPatterns),
    "",
    formatCandidate("B", candidateB, identities, showFinal, kitTerms, stripPatterns),
    "",
    'Reply with ONLY one valid JSON object, no markdown fences, no extra prose:',
    '{"winner":"A"|"B"|"tie","craft_axis":"<2-4 word key differentiator>","reason":"<one concise sentence explaining why>"}',
  ].join("\n");
}

function parsePairwiseOutput(text) {
  const raw = String(text || "");
  const start = raw.indexOf('{"winner"') >= 0 ? raw.indexOf('{"winner"') : raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("pairwise judge output has no JSON object");
  const parsed = JSON.parse(raw.slice(start, end + 1));
  if (!["A", "B", "tie"].includes(parsed.winner)) throw new Error(`invalid winner: ${parsed.winner}`);
  if (typeof parsed.reason !== "string" || !parsed.reason.trim()) throw new Error("pairwise judge output lacks reason");
  return { winner: parsed.winner, craft_axis: typeof parsed.craft_axis === "string" ? parsed.craft_axis.trim() : "", reason: parsed.reason.trim() };
}

function reconcileSwap(abResult, baResult) {
  const mapAB = { A: "left", B: "right", tie: "tie" };
  const mapBA = { A: "right", B: "left", tie: "tie" };
  const v1 = mapAB[abResult.winner];
  const v2 = mapBA[baResult.winner];
  if (v1 === v2) return { status: "consistent", winner: v1, positionBias: null, ab: abResult, ba: baResult };
  const positionBias = abResult.winner === baResult.winner ? abResult.winner : "mixed";
  return { status: "inconsistent", winner: "inconsistent", positionBias, ab: abResult, ba: baResult };
}

function tallyVariantEffect(item, h2hMap, kitPairMap) {
  const cfg = item.left.config;
  const lv = item.left.variant;
  const rv = item.right.variant;
  if (lv === "bare" || rv === "bare") {
    const kitVariant = lv === "bare" ? rv : lv;
    const key = `${cfg}\t${kitVariant}`;
    const h = h2hMap.get(key) || h2hMap.set(key, { config: cfg, kitVariant, skillsWins: 0, bareWins: 0, ties: 0, inconsistent: 0 }).get(key);
    if (item.verdict.status !== "consistent") h.inconsistent += 1;
    else if (item.verdict.winner === "tie") h.ties += 1;
    else h[(item.verdict.winner === "left" ? lv : rv) === "bare" ? "bareWins" : "skillsWins"] += 1;
    return;
  }
  const [leftVariant, rightVariant] = lv.localeCompare(rv) <= 0 ? [lv, rv] : [rv, lv];
  const key = `${cfg}\t${leftVariant}\t${rightVariant}`;
  const kp = kitPairMap.get(key) || kitPairMap.set(key, { config: cfg, leftVariant, rightVariant, leftWins: 0, rightWins: 0, ties: 0, inconsistent: 0 }).get(key);
  if (item.verdict.status !== "consistent") kp.inconsistent += 1;
  else if (item.verdict.winner === "tie") kp.ties += 1;
  else {
    const winnerVariant = item.verdict.winner === "left" ? lv : rv;
    kp[winnerVariant === leftVariant ? "leftWins" : "rightWins"] += 1;
  }
}

function recordMatchupVerdict(item, lc, rc, jm) {
  jm.total += 1;
  if (item.verdict.status !== "consistent") {
    const biasKey = item.verdict.positionBias === "A" ? "biasA" : item.verdict.positionBias === "B" ? "biasB" : "mixed";
    jm[biasKey] += 1;
    if (lc) lc.inconsistent += 1;
    if (rc) rc.inconsistent += 1;
    return;
  }
  jm.consistent += 1;
  if (item.verdict.winner === "tie") {
    jm.ties += 1;
    if (lc) lc.ties += 1;
    if (rc) rc.ties += 1;
    return;
  }
  const [win, lose] = item.verdict.winner === "left" ? [lc, rc] : [rc, lc];
  if (win) win.wins += 1;
  if (lose) lose.losses += 1;
}

function tallyMatchups(reconciled, candMap) {
  const h2hMap = new Map();
  const kitPairMap = new Map();
  const judgeMap = new Map();
  const pairGroups = new Map();
  for (const item of reconciled) {
    const lc = candMap.get(`${item.left.config}\t${item.left.variant}`);
    const rc = candMap.get(`${item.right.config}\t${item.right.variant}`);
    const jm = judgeMap.get(item.judge) || judgeMap.set(item.judge, { judge: item.judge, total: 0, consistent: 0, ties: 0, biasA: 0, biasB: 0, mixed: 0 }).get(item.judge);
    recordMatchupVerdict(item, lc, rc, jm);
    if (item.relation === "variant-effect") tallyVariantEffect(item, h2hMap, kitPairMap);
    const pk = `${item.scenario}\t${item.pairId}`;
    (pairGroups.get(pk) || pairGroups.set(pk, []).get(pk)).push(item);
  }
  return { h2hMap, kitPairMap, judgeMap, pairGroups };
}

function formatCandidateStanding(c) {
  const decided = c.wins + c.losses + c.ties;
  return {
    config: c.config, variant: c.variant, n: c.runs.length,
    acceptRate: mean(c.runs.map((r) => (r.accept.pass ? 1 : 0))),
    linesAdded: mean(c.runs.map((r) => r.metrics.linesAdded)),
    medianSec: median(c.runs.map((r) => r.durationMs / 1000)),
    wins: c.wins, losses: c.losses, ties: c.ties, inconsistent: c.inconsistent,
    winRate: decided > 0 ? (c.wins + 0.5 * c.ties) / decided : null,
  };
}

function countCrossJudgeAgreement(pairGroups) {
  let unanimousPairs = 0;
  let sharedConsistentPairs = 0;
  for (const entries of pairGroups.values()) {
    if (entries.length < 2 || entries.some((e) => e.verdict.status !== "consistent")) continue;
    sharedConsistentPairs += 1;
    if (entries.every((e) => e.verdict.winner === entries[0].verdict.winner)) unanimousPairs += 1;
  }
  return { unanimousPairs, sharedConsistentPairs };
}

function summarizeCraft({ runs, reconciled }) {
  const candMap = new Map();
  for (const r of runs) {
    const key = `${r.config}\t${r.variant}`;
    if (!candMap.has(key)) candMap.set(key, { config: r.config, variant: r.variant, runs: [], wins: 0, losses: 0, ties: 0, inconsistent: 0 });
    candMap.get(key).runs.push(r);
  }
  const { h2hMap, kitPairMap, judgeMap, pairGroups } = tallyMatchups(reconciled, candMap);
  const leaderboard = [...candMap.values()]
    .map(formatCandidateStanding)
    .sort((a, b) => (b.winRate ?? -1) - (a.winRate ?? -1) || `${a.config}\t${a.variant}`.localeCompare(`${b.config}\t${b.variant}`));

  const judges = [...judgeMap.values()]
    .sort((a, b) => a.judge.localeCompare(b.judge))
    .map((j) => ({ ...j, consistencyRate: j.total > 0 ? j.consistent / j.total : null }));

  const { unanimousPairs, sharedConsistentPairs } = countCrossJudgeAgreement(pairGroups);
  const totalConsistent = reconciled.filter((r) => r.verdict.status === "consistent").length;
  return {
    leaderboard,
    variantHeadToHead: [...h2hMap.values()].sort((a, b) => `${a.config}\t${a.kitVariant}`.localeCompare(`${b.config}\t${b.kitVariant}`)),
    kitPairHeadToHead: [...kitPairMap.values()].sort((a, b) => `${a.config}\t${a.leftVariant}\t${a.rightVariant}`.localeCompare(`${b.config}\t${b.leftVariant}\t${b.rightVariant}`)),
    judges,
    overallConsistency: reconciled.length > 0 ? totalConsistent / reconciled.length : null,
    crossJudgeUnanimous: sharedConsistentPairs > 0 ? unanimousPairs / sharedConsistentPairs : null,
    sharedConsistentPairs,
    patchTruncated: runs.filter((r) => (r.patchChars ?? 0) > MAX_CRAFT_PATCH).length,
  };
}

const cell = (text, max = 140) => String(text || "-").replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, max);

function matchupRow(m) {
  const verdict = m.verdict.winner === "left"
    ? `LEFT (${m.left.config} ${m.left.variant})`
    : m.verdict.winner === "right" ? `RIGHT (${m.right.config} ${m.right.variant})` : m.verdict.winner;
  const reason = m.verdict.status === "consistent" ? m.verdict.ab.reason : `AB=${m.verdict.ab.winner}, BA=${m.verdict.ba.winner}`;
  return [
    m.scenario, m.pairId, m.relation,
    `${m.left.config} (${m.left.variant})`, `${m.right.config} (${m.right.variant})`,
    m.judge, verdict, cell(m.verdict.ab.craft_axis, 48), cell(reason, 140),
  ];
}

function renderBareH2H(rows) {
  if (!rows.length) return "(no bare vs skills pairs)";
  const distinctKits = new Set(rows.map((r) => r.kitVariant).filter(Boolean));
  if (distinctKits.size <= 1) {
    return mdTable(
      ["config", "skills wins", "bare wins", "ties", "inconsistent", "net (skills - bare)"],
      rows.map((h) => [h.config, h.skillsWins, h.bareWins, h.ties, h.inconsistent, `${h.skillsWins - h.bareWins >= 0 ? "+" : ""}${h.skillsWins - h.bareWins}`]),
    );
  }
  return mdTable(
    ["config", "kit", "kit wins", "bare wins", "ties", "inconsistent", "net (kit - bare)"],
    rows.map((h) => [h.config, h.kitVariant, h.skillsWins, h.bareWins, h.ties, h.inconsistent, `${h.skillsWins - h.bareWins >= 0 ? "+" : ""}${h.skillsWins - h.bareWins}`]),
  );
}

function renderKitPairH2H(rows) {
  if (!rows || !rows.length) return [];
  return [
    "### Kit vs Kit Head-to-Head (non-bare variants, same model)", "",
    mdTable(
      ["config", "matchup", "left wins", "right wins", "ties", "inconsistent", "net (left - right)"],
      rows.map((h) => [h.config, `${h.leftVariant} vs ${h.rightVariant}`, h.leftWins, h.rightWins, h.ties, h.inconsistent, `${h.leftWins - h.rightWins >= 0 ? "+" : ""}${h.leftWins - h.rightWins}`]),
    ), "",
  ];
}

function renderCraftReport({ meta, summary, matchups = [], invalid = [] }) {
  const consistencyWarn = summary.overallConsistency !== null && summary.overallConsistency < 0.7
    ? "\n> **STOP-GATE WARNING**: Overall judge position-swap consistency is below 70%. Treat LLM rankings as noisy and use the anonymized bundles in `bundles/` for human verification.\n"
    : "";
  return [
    "# Engineering Craft & Refactoring A/B Report", "",
    `- generated: ${meta.generated}`,
    `- matrix: ${meta.matrix}`,
    `- pairs mode: ${meta.pairsMode || "structured"}`,
    `- valid runs: ${meta.valid}; invalid runs: ${invalid.length}`,
    `- craft prompt version: ${CRAFT_PROMPT_VERSION}`,
    `- diff truncations: patch>${MAX_CRAFT_PATCH}: ${summary.patchTruncated}`,
    `- overall position-swap consistency: ${pct(summary.overallConsistency)} (unanimous across all consistent judges: ${pct(summary.crossJudgeUnanimous)} on ${summary.sharedConsistentPairs} pairs)`,
    consistencyWarn,
    "### Overall Craft Leaderboard (position-swapped A/B blind ranking)", "",
    mdTable(
      ["config", "variant", "n", "accept", "+lines", "time p50 s", "wins", "ties", "losses", "inconsistent", "win rate"],
      summary.leaderboard.map((r) => [r.config, r.variant, r.n, pct(r.acceptRate), fmt(r.linesAdded), fmt(r.medianSec, 0), r.wins, r.ties, r.losses, r.inconsistent, pct(r.winRate)]),
    ), "",
    "### Skills vs Bare Head-to-Head (same model, timidity vs craft effect)", "",
    renderBareH2H(summary.variantHeadToHead), "",
    ...renderKitPairH2H(summary.kitPairHeadToHead),
    "### Judge Position-Swap Consistency", "",
    mdTable(
      ["judge", "pairs", "consistent", "consistency", "ties", "bias-A", "bias-B", "mixed"],
      summary.judges.map((j) => [j.judge, j.total, j.consistent, pct(j.consistencyRate), j.ties, j.biasA, j.biasB, j.mixed]),
    ), "",
    "### Head-to-Head Matchups (reconciled A/B vs B/A)", "",
    mdTable(["scenario", "pair", "relation", "left", "right", "judge", "verdict", "craft_axis", "reason"], matchups.map(matchupRow)), "",
    invalid.length ? `### Invalid runs\n\n${invalid.map((r) => `- ${r.id}: ${r.reason}`).join("\n")}\n` : "",
  ].join("\n");
}

module.exports = {
  CRAFT_PROMPT_VERSION,
  MAX_CRAFT_PATCH,
  MAX_CRAFT_TEXT,
  foldFileLinks,
  redactIdentities,
  selectPairs,
  buildPairwisePrompt,
  parsePairwiseOutput,
  reconcileSwap,
  summarizeCraft,
  renderCraftReport,
};
