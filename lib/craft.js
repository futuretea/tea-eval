// Pure helpers for decoupled engineering-craft A/B position-swapped blind ranking.

"use strict";

const report = require("./report");

const CRAFT_PROMPT_VERSION = 2;
const MAX_CRAFT_PATCH = 40000;
const MAX_CRAFT_TEXT = 4000;

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n...[truncated ${text.length - max} chars]` : text);

function foldFileLinks(text) {
  return String(text || "").replace(
    /\[([^\]]+)\]\((?:file:\/\/\/[^)\s]+|\/(?:private\/)?(?:var\/folders|tmp)\/[^)\s]+)\)/g,
    (_, label) => `\`${label}\``,
  );
}

const KIT_DOTDIR_RE = /(?<![\w.-])\.(?:claude|agents|codex|gemini)\/[^\s'"`)]*/gi;

function redactIdentities(text, identities = [], kitTerms = []) {
  const names = [...new Set(identities.filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRe);
  const custom = names.length ? new RegExp(names.join("|"), "gi") : null;
  let out = String(text || "").replace(KIT_DOTDIR_RE, "[skill]");
  out = report.redact(custom ? out.replace(custom, "[agent]") : out);
  const allTerms = [...new Set(kitTerms.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (allTerms.length) {
    const allEscaped = allTerms.map(escapeRe).join("|");
    out = out
      .replace(new RegExp(`(?<![\\w-])skills/(?:${allEscaped})(?![\\w-])`, "gi"), "[skill]")
      .replace(new RegExp(`\\$\\[(?:${allEscaped})\\]`, "gi"), "[skill]");
    const hyphenated = allTerms.filter((t) => t.includes("-")).map(escapeRe);
    if (hyphenated.length) {
      out = out.replace(new RegExp(`(?<![\\w-])(?:${hyphenated.join("|")})(?![\\w-])`, "gi"), "[skill]");
    }
  }
  return out;
}

const slug = (text) => String(text || "").replace(/[^\w.-]+/g, "_");

function pairKey(left, right) {
  return `${slug(left.config)}_${slug(left.variant)}__vs__${slug(right.config)}_${slug(right.variant)}`;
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
      const relation = sameConfig && !sameVariant ? "variant-effect" : sameVariant && !sameConfig ? "cross-model" : "cross";
      all.push({ pairId: pairKey(left, right), left, right, relation });
    }
  }
  if (mode === "all") return all;
  const structured = all.filter((p) => p.relation === "cross-model" || p.relation === "variant-effect");
  return structured.length ? structured : all;
}

function formatCandidate(label, entry, identities, showFinal = false, kitTerms = []) {
  const failed = (entry.accept?.checks || []).filter((c) => !c.pass).map((c) => c.name);
  const trimmedPatch = String(entry.patch || "").trim();
  const lines = [
    `## Solution ${label}`,
    `Acceptance checks: ${entry.accept?.pass ? "all passed" : `failed: ${failed.join(", ") || "error"}`}`,
  ];
  if ((showFinal || !trimmedPatch) && entry.finalText) {
    const cleaned = foldFileLinks(report.stripDeliveryLabels(entry.finalText)).trim();
    lines.push("Final message to the user:", "```text", clip(redactIdentities(cleaned, identities, kitTerms), MAX_CRAFT_TEXT) || "(empty)", "```");
  }
  lines.push("Diff:", "```diff", clip(redactIdentities(trimmedPatch, identities, kitTerms), MAX_CRAFT_PATCH) || "(no changes)", "```");
  return lines.join("\n");
}

function buildPairwisePrompt({ userPrompt, rubric, candidateA, candidateB, identities = [], kitTerms = [], showFinal = false }) {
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
    formatCandidate("A", candidateA, identities, showFinal, kitTerms),
    "",
    formatCandidate("B", candidateB, identities, showFinal, kitTerms),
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

function tallyMatchups(reconciled, candMap) {
  const h2hMap = new Map();
  const judgeMap = new Map();
  const pairGroups = new Map();
  for (const item of reconciled) {
    const lc = candMap.get(`${item.left.config}\t${item.left.variant}`);
    const rc = candMap.get(`${item.right.config}\t${item.right.variant}`);
    const jm = judgeMap.get(item.judge) || judgeMap.set(item.judge, { judge: item.judge, total: 0, consistent: 0, ties: 0, biasA: 0, biasB: 0, mixed: 0 }).get(item.judge);
    jm.total += 1;
    if (item.verdict.status === "consistent") {
      jm.consistent += 1;
      if (item.verdict.winner === "tie") {
        jm.ties += 1;
        if (lc) lc.ties += 1;
        if (rc) rc.ties += 1;
      } else {
        const [win, lose] = item.verdict.winner === "left" ? [lc, rc] : [rc, lc];
        if (win) win.wins += 1;
        if (lose) lose.losses += 1;
      }
    } else {
      jm[item.verdict.positionBias === "A" ? "biasA" : item.verdict.positionBias === "B" ? "biasB" : "mixed"] += 1;
      if (lc) lc.inconsistent += 1;
      if (rc) rc.inconsistent += 1;
    }
    if (item.relation === "variant-effect") {
      const cfg = item.left.config;
      const h = h2hMap.get(cfg) || h2hMap.set(cfg, { config: cfg, skillsWins: 0, bareWins: 0, ties: 0, inconsistent: 0 }).get(cfg);
      if (item.verdict.status !== "consistent") h.inconsistent += 1;
      else if (item.verdict.winner === "tie") h.ties += 1;
      else h[(item.verdict.winner === "left" ? item.left.variant : item.right.variant) === "bare" ? "bareWins" : "skillsWins"] += 1;
    }
    const pk = `${item.scenario}\t${item.pairId}`;
    (pairGroups.get(pk) || pairGroups.set(pk, []).get(pk)).push(item);
  }
  return { h2hMap, judgeMap, pairGroups };
}

function summarizeCraft({ runs, reconciled }) {
  const candMap = new Map();
  for (const r of runs) {
    const key = `${r.config}\t${r.variant}`;
    if (!candMap.has(key)) candMap.set(key, { config: r.config, variant: r.variant, runs: [], wins: 0, losses: 0, ties: 0, inconsistent: 0 });
    candMap.get(key).runs.push(r);
  }
  const { h2hMap, judgeMap, pairGroups } = tallyMatchups(reconciled, candMap);
  const leaderboard = [...candMap.values()]
    .map((c) => {
      const decided = c.wins + c.losses + c.ties;
      return {
        config: c.config, variant: c.variant, n: c.runs.length,
        acceptRate: report.mean(c.runs.map((r) => (r.accept.pass ? 1 : 0))),
        linesAdded: report.mean(c.runs.map((r) => r.metrics.linesAdded)),
        medianSec: report.median(c.runs.map((r) => r.durationMs / 1000)),
        wins: c.wins, losses: c.losses, ties: c.ties, inconsistent: c.inconsistent,
        winRate: decided > 0 ? (c.wins + 0.5 * c.ties) / decided : null,
      };
    })
    .sort((a, b) => (b.winRate ?? -1) - (a.winRate ?? -1) || `${a.config}\t${a.variant}`.localeCompare(`${b.config}\t${b.variant}`));

  const judges = [...judgeMap.values()]
    .sort((a, b) => a.judge.localeCompare(b.judge))
    .map((j) => ({ ...j, consistencyRate: j.total > 0 ? j.consistent / j.total : null }));

  let unanimousPairs = 0, sharedConsistentPairs = 0;
  for (const entries of pairGroups.values()) {
    if (entries.length < 2 || entries.some((e) => e.verdict.status !== "consistent")) continue;
    sharedConsistentPairs += 1;
    if (entries.every((e) => e.verdict.winner === entries[0].verdict.winner)) unanimousPairs += 1;
  }
  const totalConsistent = reconciled.filter((r) => r.verdict.status === "consistent").length;
  return {
    leaderboard,
    variantHeadToHead: [...h2hMap.values()].sort((a, b) => a.config.localeCompare(b.config)),
    judges,
    overallConsistency: reconciled.length > 0 ? totalConsistent / reconciled.length : null,
    crossJudgeUnanimous: sharedConsistentPairs > 0 ? unanimousPairs / sharedConsistentPairs : null,
    sharedConsistentPairs,
    patchTruncated: runs.filter((r) => (r.patchChars ?? 0) > MAX_CRAFT_PATCH).length,
  };
}

function mdTable(header, rows) {
  return [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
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

function renderCraftReport({ meta, summary, matchups = [], invalid = [] }) {
  const { fmt, pct } = report;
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
    summary.variantHeadToHead.length
      ? mdTable(
          ["config", "skills wins", "bare wins", "ties", "inconsistent", "net (skills - bare)"],
          summary.variantHeadToHead.map((h) => [h.config, h.skillsWins, h.bareWins, h.ties, h.inconsistent, `${h.skillsWins - h.bareWins >= 0 ? "+" : ""}${h.skillsWins - h.bareWins}`]),
        )
      : "(no bare vs skills pairs)", "",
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
