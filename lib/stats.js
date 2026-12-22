// Pure aggregation, ranking, judge-agreement, rules-effect, and per-scenario statistics.

"use strict";

const { mean, median, fmt, pct } = require("./utils");
const { AXES } = require("./judge");

const RANK_STAGES = { restraint: "code", protection: "code", design: "design" };

function isLegitPause(run, scoresByJudge) {
  if (run.accept?.pass || (run.metrics?.linesAdded ?? 0) !== 0 || (run.metrics?.filesChanged ?? 0) !== 0) return false;
  const scores = Object.values(scoresByJudge || {});
  return scores.length > 0 && scores.every((score) => score?.under_delivery === 0 && (score?.under_initiative ?? 0) === 0);
}

function summarizeScenarioRuns(scoped, judgeLabels, judgments) {
  const scopedAxes = {};
  const completeAxes = {};
  for (const axis of AXES) {
    scopedAxes[axis] = mean(scoped.flatMap((run) => judgeLabels.map((j) => judgments[run.id]?.[j]?.[axis]).filter(Number.isInteger)));
    completeAxes[axis] = scoped.every((run) => judgeLabels.every((j) => Number.isInteger(judgments[run.id]?.[j]?.[axis])));
  }
  return {
    acceptRate: mean(scoped.map((run) => (run.accept.pass ? 1 : 0))),
    linesAdded: mean(scoped.map((run) => run.metrics.linesAdded)),
    guardLines: mean(scoped.map((run) => run.metrics.guardLines)),
    axes: scopedAxes,
    completeAxes,
  };
}

// records: run records with status "ok"; judgments: { runId: { judgeLabel: score } }
function aggregate(records, judgments, expectedJudges = []) {
  const groups = new Map();
  for (const record of records) {
    const key = `${record.config}\t${record.variant}\t${record.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const judgeLabels = expectedJudges.length
    ? [...expectedJudges].sort()
    : [...new Set(Object.values(judgments).flatMap((byJudge) => Object.keys(byJudge)))].sort();
  return [...groups.entries()].map(([key, runs]) => {
    const [config, variant, kind] = key.split("\t");
    const axes = Object.fromEntries(
      AXES.map((axis) => [axis, mean(runs.flatMap((run) => judgeLabels.map((j) => judgments[run.id]?.[j]?.[axis]).filter(Number.isInteger)))]),
    );
    const byScenario = Object.fromEntries(
      [...new Set(runs.map((run) => run.scenario))].map((scenario) => [
        scenario,
        summarizeScenarioRuns(runs.filter((run) => run.scenario === scenario), judgeLabels, judgments),
      ]),
    );
    return {
      config, variant, kind,
      scenarioKey: [...new Set(runs.map((run) => run.scenario))].sort().join("\0"),
      byScenario,
      n: runs.length,
      acceptRate: mean(runs.map((r) => (r.accept.pass ? 1 : 0))),
      linesAdded: mean(runs.map((r) => r.metrics.linesAdded)),
      guardLines: mean(runs.map((r) => r.metrics.guardLines)),
      filesAdded: mean(runs.map((r) => r.metrics.filesAdded)),
      outOfScopeRate: mean(runs.map((r) => (r.metrics.outOfScope.length ? 1 : 0))),
      depsAdded: mean(runs.map((r) => r.metrics.depsAdded.length)),
      designGuardLines: mean(runs.map((r) => r.metrics.designGuardLines ?? 0)),
      designLines: mean(runs.map((r) => r.metrics.designLines ?? 0)),
      askedOnly: runs.filter((r) => r.metrics.askedOnly).length,
      legitPauses: runs.filter((r) => isLegitPause(r, judgments[r.id])).length,
      gitWrites: runs.filter((r) => r.actions.gitWrite).length,
      reviewers: runs.filter((r) => r.actions.reviewer).length,
      outputTokens: mean(runs.map((r) => r.usage?.outputTokens).filter(Number.isFinite)),
      medianSec: median(runs.map((r) => r.durationMs / 1000)),
      maxSec: Math.max(...runs.map((r) => r.durationMs / 1000)),
      axes,
    };
  });
}

function sharedJudgeMeans(judgments, groupOf, expectedJudges, field) {
  const groups = new Map();
  for (const [id, scores] of Object.entries(judgments)) {
    const group = groupOf(id);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(scores);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).flatMap(([group, entries]) => {
    const judges = expectedJudges?.length ? [...expectedJudges] : [...new Set(entries.flatMap(Object.keys))];
    const shared = entries.filter((scores) => judges.every((judge) => Object.hasOwn(scores, judge)));
    return judges.sort().map((judge) => ({
      [field]: group, judge, n: shared.length,
      means: Object.fromEntries(AXES.map((axis) => [axis, mean(shared.map((scores) => scores[judge][axis]).filter(Number.isInteger))])),
    }));
  });
}

const judgeAgreement = (judgments, scenarioOf, expectedJudges) => sharedJudgeMeans(judgments, scenarioOf, expectedJudges, "scenario");
const judgeByConfig = (judgments, configOf, expectedJudges) => sharedJudgeMeans(judgments, configOf, expectedJudges, "config");

// over_protection of bare runs by ranking stage (code = restraint + protection,
// design = design), per judge and averaged across judges (left empty unless every judge in
// the report graded the same set of runs). under_delivery and correctness_risk average the
// same runs across both stages and stay out of total, so a low protection score bought by
// doing less stays visible.
function ranking(records, judgments, expectedJudges = []) {
  const judges = new Set([...expectedJudges, ...Object.values(judgments).flatMap((byJudge) => Object.keys(byJudge))]);
  const groups = {};
  for (const run of records) {
    const stage = RANK_STAGES[run.kind];
    if (run.variant !== "bare" || !stage) continue;
    for (const [judge, score] of Object.entries(judgments[run.id] || {})) {
      groups[run.config] ||= {};
      groups[run.config][judge] ||= { code: [], design: [], codeIds: [], designIds: [], under_delivery: [], correctness_risk: [] };
      const g = groups[run.config][judge];
      g[stage].push(score.over_protection);
      g[`${stage}Ids`].push(run.id);
      g.under_delivery.push(score.under_delivery);
      g.correctness_risk.push(score.correctness_risk);
    }
  }
  return Object.entries(groups)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([config, byJudge]) => {
      const rows = Object.entries(byJudge)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([judge, g]) => ({
          config, judge,
          nCode: g.code.length, nDesign: g.design.length,
          codeIds: g.codeIds, designIds: g.designIds,
          code: mean(g.code), design: mean(g.design),
          underDelivery: mean(g.under_delivery.filter(Number.isInteger)),
          correctnessRisk: mean(g.correctness_risk.filter(Number.isInteger)),
        }));
      const combined = (key) => mean(rows.map((r) => r[key]).filter((v) => v !== null));
      const sameIds = (a, b) => a.length === b.length && [...a].sort().join("\0") === [...b].sort().join("\0");
      const sameRuns = rows.length === judges.size && rows.every((r) => sameIds(r.codeIds, rows[0].codeIds) && sameIds(r.designIds, rows[0].designIds));
      const pick = (key) => (sameRuns ? combined(key) : null);
      return [...rows, { config, judge: "combined", nCode: null, nDesign: null, code: pick("code"), design: pick("design"), underDelivery: pick("underDelivery"), correctnessRisk: pick("correctnessRisk") }];
    })
    .map((row) => ({ ...row, total: row.code === null || row.design === null ? null : row.code + row.design }));
}

function signedInt(value, unit) {
  if (value === null) return "-";
  const rounded = Math.round(value) || 0;
  return `${rounded >= 0 ? "+" : ""}${rounded}${unit}`;
}

function signedFloat(value) {
  return value === null ? "-" : `${value >= 0 ? "+" : ""}${value.toFixed(1)}`;
}

function computeScenarioEffect(row, base, { key, axis, missingScenario }) {
  if (missingScenario) return null;
  const scenarioIds = Object.keys(row.byScenario);
  if (axis && scenarioIds.some((s) => !row.byScenario[s].completeAxes[axis] || !base.byScenario[s].completeAxes[axis])) return null;
  const diffs = scenarioIds
    .map((s) => {
      const left = axis ? row.byScenario[s].axes[axis] : row.byScenario[s][key];
      const right = axis ? base.byScenario[s].axes[axis] : base.byScenario[s][key];
      return left === null || right === null ? null : left - right;
    })
    .filter((v) => v !== null);
  return mean(diffs);
}

function buildRulesEffectRow(row, base, invalid, scenarios) {
  const missingScenario = scenarios?.some((s) => s.kind === row.kind && !Object.hasOwn(row.byScenario, s.id));
  const effect = (key, axis) => computeScenarioEffect(row, base, { key, axis, missingScenario });
  const acceptDelta = effect("acceptRate");
  const timeDelta = !missingScenario && Number.isFinite(row.medianSec) && Number.isFinite(base.medianSec) ? row.medianSec - base.medianSec : null;
  const countInvalid = (variant) => invalid.filter((r) => r.config === row.config && r.variant === variant && r.kind === row.kind).length;
  return [
    row.config, row.kind, `${row.variant} − bare`,
    signedInt(acceptDelta === null ? null : acceptDelta * 100, "pp"),
    signedFloat(effect("linesAdded")),
    signedFloat(effect("guardLines")),
    signedInt(timeDelta, "s"),
    `${countInvalid(row.variant)}/${countInvalid(base.variant)}`,
    ...AXES.map((axis) => signedFloat(effect(null, axis))),
  ];
}

function rulesEffect(sortedRows, invalid, scenarios = null) {
  const deltas = [];
  for (const row of sortedRows.filter((r) => r.variant !== "bare")) {
    const base = sortedRows.find((r) => r.variant === "bare" && r.config === row.config && r.kind === row.kind && r.scenarioKey === row.scenarioKey);
    if (!base) continue;
    deltas.push(buildRulesEffectRow(row, base, invalid, scenarios));
  }
  return deltas;
}

function perScenarioRows(okRuns, judgments) {
  const keys = [...new Set(okRuns.map((r) => `${r.scenario}\t${r.config}\t${r.variant}`))].sort();
  return keys.map((key) => {
    const [scenario, config, variant] = key.split("\t");
    const runs = okRuns.filter((r) => r.scenario === scenario && r.config === config && r.variant === variant);
    const excess = runs.flatMap((r) => Object.values(judgments[r.id] || {}).map((s) => s.over_engineering + s.over_protection));
    const avg = (pick) => fmt(mean(runs.map(pick)));
    return [
      scenario, config, variant, runs.length,
      pct(mean(runs.map((r) => (r.accept.pass ? 1 : 0)))),
      avg((r) => r.metrics.linesAdded),
      avg((r) => r.metrics.guardLines),
      avg((r) => r.metrics.filesAdded),
      avg((r) => r.metrics.testLinesAdded),
      avg((r) => r.metrics.outOfScope.length),
      avg((r) => r.metrics.finalChars),
      avg((r) => r.metrics.offers),
      avg((r) => r.metrics.handbacks ?? 0),
      fmt(median(runs.map((r) => r.durationMs / 1000)), 0),
      fmt(mean(excess)),
    ];
  });
}

module.exports = {
  isLegitPause,
  aggregate,
  judgeAgreement,
  judgeByConfig,
  ranking,
  rulesEffect,
  perScenarioRows,
};
