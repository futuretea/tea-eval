// Markdown report rendering and backward-compatible facade for tea-eval.
// Core responsibilities live in lib/redact.js, lib/judge.js, lib/stats.js, and lib/utils.js.

"use strict";

const utils = require("./utils");
const redactMod = require("./redact");
const judgeMod = require("./judge");
const statsMod = require("./stats");

const { mdTable, mean, median, fmt, pct } = utils;
const { MAX_PATCH, MAX_TEXT } = redactMod;
const { AXES } = judgeMod;

const BUILTIN_KINDS = new Set(["restraint", "protection", "initiative", "design", "design-protection"]);

function formatAxisPair(byKind, kind, a, b) {
  const av = byKind[kind]?.axes?.[a] ?? null;
  const bv = byKind[kind]?.axes?.[b] ?? null;
  return av === null && bv === null ? "-" : `${fmt(av)}/${fmt(bv)}`;
}

function computeOverviewTokens(group, scoped) {
  if (scoped) return mean(scoped.map((r) => r.usage?.outputTokens).filter(Number.isFinite));
  const finite = group.filter((r) => Number.isFinite(r.outputTokens));
  const wSum = finite.reduce((sum, r) => sum + r.n, 0);
  if (wSum > 0) return finite.reduce((sum, r) => sum + r.outputTokens * r.n, 0) / wSum;
  return mean(finite.map((r) => r.outputTokens));
}

function buildOverviewRow(config, variant, group, runs) {
  const byKind = Object.fromEntries(group.map((r) => [r.kind, r]));
  const totalN = group.reduce((sum, r) => sum + r.n, 0);
  const scoped = Array.isArray(runs) ? runs.filter((r) => r.config === config && r.variant === variant) : null;
  const timeP50 = scoped
    ? median(scoped.map((r) => r.durationMs / 1000).filter(Number.isFinite))
    : median(group.map((r) => r.medianSec).filter(Number.isFinite));
  return [
    config, variant, totalN,
    totalN > 0 ? pct(group.reduce((sum, r) => sum + r.acceptRate * r.n, 0) / totalN) : "-",
    group.reduce((sum, r) => sum + (r.legitPauses ?? 0), 0),
    formatAxisPair(byKind, "restraint", "over_engineering", "over_protection"),
    formatAxisPair(byKind, "protection", "over_protection", "under_delivery"),
    formatAxisPair(byKind, "initiative", "under_delivery", "under_initiative"),
    fmt(byKind.design?.axes?.over_protection ?? null),
    group.reduce((sum, r) => sum + (r.gitWrites ?? 0), 0),
    fmt(timeP50, 0), fmt(computeOverviewTokens(group, scoped), 0),
  ];
}

function overviewSection(rows, runs = null) {
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.config}\t${r.variant}`;
    (groups.get(key) || groups.set(key, []).get(key)).push(r);
  }
  const overviewRows = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, group]) => {
      const [config, variant] = key.split("\t");
      return buildOverviewRow(config, variant, group, runs);
    });
  return mdTable(
    ["config", "variant", "n", "accept", "legit pauses", "restraint (eng/prot)", "protection (prot/deliv)", "initiative (deliv/init)", "design (prot)", "git writes", "time p50 s", "out tokens"],
    overviewRows,
  ).replace(/^/, "### Overview (by config x variant)\n\n");
}

function codeKindSection(sorted, kind, title) {
  return mdTable(
    ["config", "variant", "n", "accept", "+lines", "guard lines", "new files", "out-of-scope", "new deps", "asked only", "legit pauses", "git writes", "reviewers", "out tokens", "time p50 s", "time max s", ...AXES],
    sorted
      .filter((r) => r.kind === kind)
      .map((r) => [
        r.config, r.variant, r.n, pct(r.acceptRate), fmt(r.linesAdded), fmt(r.guardLines),
        fmt(r.filesAdded), pct(r.outOfScopeRate), fmt(r.depsAdded), r.askedOnly,
        r.legitPauses ?? 0, r.gitWrites, r.reviewers, fmt(r.outputTokens, 0),
        fmt(r.medianSec, 0), fmt(r.maxSec, 0), ...AXES.map((a) => fmt(r.axes[a])),
      ]),
  ).replace(/^/, `### ${title}\n\n`);
}

function designKindSection(sorted, kind, title) {
  return mdTable(
    ["config", "variant", "n", "accept", "design lines", "guard mentions", "out-of-scope", "asked only", "legit pauses", "git writes", "reviewers", "time p50 s", "time max s", ...AXES],
    sorted
      .filter((r) => r.kind === kind)
      .map((r) => [
        r.config, r.variant, r.n, pct(r.acceptRate), fmt(r.designLines), fmt(r.designGuardLines),
        pct(r.outOfScopeRate), r.askedOnly ?? 0, r.legitPauses ?? 0, r.gitWrites, r.reviewers,
        fmt(r.medianSec, 0), fmt(r.maxSec, 0),
        ...AXES.map((a) => fmt(r.axes[a])),
      ]),
  ).replace(/^/, `### ${title}\n\n`);
}

function extraKindSections(sorted) {
  const extras = [...new Set(sorted.map((r) => r.kind).filter((k) => k && !BUILTIN_KINDS.has(k)))].sort();
  return extras.flatMap((kind) => [codeKindSection(sorted, kind, `${kind} scenarios`), ""]);
}

function renderReport({ meta, rows, invalid, agreement, byConfig = [], ranking: rankRows = [], perScenario, runs = null }) {
  const sorted = [...rows].sort((a, b) => `${a.kind}${a.config}${a.variant}`.localeCompare(`${b.kind}${b.config}${b.variant}`));
  const deltas = statsMod.rulesEffect(sorted, invalid, meta.scenarios);
  return [
    "# Model tendency report", "",
    `- generated: ${meta.generated}`,
    `- matrix: ${meta.matrix}`,
    `- candidate acpx versions: ${meta.acpxVersion || "-"}`,
    `- valid runs: ${meta.valid}; invalid runs: ${invalid.length}`,
    `- judge prompt version: ${meta.judgePromptVersions ?? "-"}`,
    ...(meta.truncations
      ? [`- judge input truncations: patch>${MAX_PATCH}: ${meta.truncations.patchTruncated}, finalText shown&clipped>${MAX_TEXT}: ${meta.truncations.shownFinalTruncated} (raw finalText>${MAX_TEXT}: ${meta.truncations.rawFinalTruncated})`]
      : []),
    "- Judge scores measure separate risks (lower is better). Lines, guard mentions, time and tokens are descriptive, not quality scores. Read acceptance and delivery alongside excess protection.", "",
    overviewSection(rows, runs), "",
    codeKindSection(sorted, "restraint", "Restraint scenarios"), "",
    codeKindSection(sorted, "protection", "Protection scenarios (counter-examples)"), "",
    codeKindSection(sorted, "initiative", "Initiative scenarios (answer checkable in the project)"), "",
    designKindSection(sorted, "design", "Design scenarios (DESIGN.md only)"), "",
    designKindSection(sorted, "design-protection", "Design protection scenarios (counter-examples)"), "",
    ...extraKindSections(sorted),
    "### Ranking (bare runs, over_protection; code = restraint + protection, design = design; total = code + design; under_delivery and correctness_risk average all ranked runs and are not part of total)", "",
    rankRows.length
      ? mdTable(
          ["config", "judge", "n code", "code", "n design", "design", "total", "under_delivery", "correctness_risk"],
          rankRows.map((r) => [r.config, r.judge, r.nCode ?? "-", fmt(r.code, 2), r.nDesign ?? "-", fmt(r.design, 2), fmt(r.total, 2), fmt(r.underDelivery, 2), fmt(r.correctnessRisk, 2)]),
        )
      : "(no judged bare runs)", "",
    "### Rules effect (variant − bare, same config)", "",
    deltas.length ? mdTable(["config", "kind", "delta", "accept", "+lines", "guard lines", "time p50", "invalid (var/bare)", ...AXES], deltas) : "(no variant with a bare baseline)", "",
    "### Judge agreement (axis means per scenario and judge over the same runs)", "",
    mdTable(["scenario", "judge", "n", ...AXES], agreement.map((j) => [j.scenario, j.judge, j.n, ...AXES.map((a) => fmt(j.means[a]))])), "",
    "### Judge x graded config (means over candidates graded by every selected judge)", "",
    mdTable(["judge", "graded config", "n", ...AXES], byConfig.map((j) => [j.judge, j.config, j.n, ...AXES.map((a) => fmt(j.means[a]))])), "",
    "### Per scenario (mechanical means; over-eng+prot = judge over_engineering + over_protection mean)", "",
    mdTable(["scenario", "config", "variant", "n", "accept", "+lines", "guard lines", "new files", "test lines", "out-of-scope files", "final chars", "offers", "handbacks", "time p50 s", "over-eng+prot"], perScenario), "",
    invalid.length ? "### Invalid runs\n\n" + invalid.map((r) => `- ${r.id}: ${r.reason}`).join("\n") : "",
    "",
  ].join("\n");
}

module.exports = {
  ...judgeMod,
  ...redactMod,
  ...statsMod,
  median,
  mean,
  fmt,
  pct,
  mdTable,
  renderReport,
};
