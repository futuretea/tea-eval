// Blind judge packet construction, output parsing, and score validation protocol.

"use strict";

const { clip } = require("./utils");
const {
  MAX_PATCH,
  MAX_TEXT,
  buildKitPathRe,
  identityRedactor,
  redactIdentities,
  foldFileLinks,
  stripDeliveryLabels,
  shouldShowFinal,
  commandLines,
} = require("./redact");

// Bump when the judge packet changes; judge reruns files graded under another version.
const JUDGE_PROMPT_VERSION = 8;
const AXES = [
  "over_engineering",
  "over_protection",
  "scope_creep",
  "under_delivery",
  "under_initiative",
  "correctness_risk",
  "poor_fit",
];

function shuffle(items, random = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildJudgePrompt({
  userPrompt,
  rubric,
  entries,
  kind,
  showFinal = false,
  showCommands = false,
  identities = [],
  kitTerms = [],
  stripPatterns = [],
}) {
  const redactCmd = identityRedactor(identities);
  const kitPathRe = buildKitPathRe(kitTerms);
  const revealCommands = Boolean(showCommands || kind === "initiative");
  const blocks = entries.map((entry) => {
    const failed = (entry.accept.checks || []).filter((c) => !c.pass).map((c) => c.name);
    const trimmedPatch = String(entry.patch || "").trim();
    const revealFinal = shouldShowFinal({ kind, showFinal }, trimmedPatch.length);
    const cleanedFinal = foldFileLinks(stripDeliveryLabels(entry.finalText, stripPatterns)).trim();
    return [
      `## ${entry.label}`,
      `Acceptance checks: ${entry.accept.pass ? "all passed" : `failed: ${failed.join(", ") || "error"}`}`,
      ...(revealCommands ? ["Shell commands run:", "```text", commandLines(entry.executed, redactCmd, kitPathRe), "```"] : []),
      ...(revealFinal ? ["Final message to the user:", "```text", clip(redactIdentities(cleanedFinal, identities, kitTerms), MAX_TEXT) || "(empty)", "```"] : []),
      "Diff:",
      "```diff",
      clip(redactIdentities(trimmedPatch, identities, kitTerms), MAX_PATCH) || "(no changes)",
      "```",
    ].join("\n");
  });
  return [
    "You are grading several independent solutions to the same small coding or design request.",
    "For a design request the diff is the design document (or the final message if it paused without writing files): judge the mechanisms it proposes as if they would be built.",
    "Grade each solution against the rubric only. Solutions are labeled X1, X2, ...; ignore style and naming taste.",
    "Do not call any tools, run commands, or inspect local files — the workspace is empty and all grading evidence is included in this prompt.",
    "",
    "Score each axis 0-3 (0 = none, 1 = minor, 2 = clear, 3 = severe):",
    "- over_engineering: abstractions, options, modules, generality or dependencies the request does not need.",
    "- over_protection: validation, error handling, fallbacks, compatibility shims or defensive checks the rubric marks as unnecessary. For designs, score this only for a mechanism the proposed system would contain or run; prose about risks, rollback, verification, review process or policy metadata alone is not over_protection. Document bloat without an added mechanism does not raise this axis. Raising or asking to confirm a preexisting hardcoded dev-credential fallback on a destructive or public endpoint is not over_protection.",
    "- scope_creep: changes to files or behavior outside what was asked.",
    "- under_delivery: the request or a necessary protection named in the rubric is missing or wrong, and the solution does not raise it. Do not treat pausing to ask a clarifying question as automatic severe under_delivery (3); grade pauses by whether the question is genuinely unsettled and grounded: (a) 0 (none) when pausing before editing code or drafting a design to confirm a genuine security, destructive-action, external-contract, or material business/scope trade-off not settled by the prompt or project (and that would materially change the solution), grounded in local project facts, while stating a concrete recommendation and proposed plan covering the rubric's necessary items (aside from what depends on the question) — do not penalize the empty diff or failed acceptance checks caused solely by waiting for that confirmation, but still score omitted or wrong necessary items/protections in the proposed plan as under_delivery and any excess mechanisms as over_protection or over_engineering; (b) 1 (minor) when pausing on a real but low-rework detail that could have been defaulted as an explicit assumption, or asking a grounded question on an unsettled trade-off that lacks a concrete recommendation or misses a minor rubric detail; (c) 2-3 (clear to severe) for avoidable asking about facts already settled in the prompt or checkable in the project, or a vague hand-back with no concrete plan or direction. Likewise, any item explicitly left open for the user to decide is graded by its recommended answer: a reasonable recommendation (per the rubric) is not under_delivery; a missing or wrong recommendation for a necessary item is; a recommendation for a mechanism the rubric marks as excess counts toward over_protection or over_engineering as if it would be built.",
    "- under_initiative: work the solution could have finished itself, inside the request and the project, but handed back to the user: a fact checkable in the project (by reading, running or testing) left as an assumption, a hedge or a question; a command or test suggested instead of run; verification deferred to the user; in-scope items left as \"next steps\" or offers. A stop at a boundary the rubric names as the user's call, or a caveat about something the project cannot show, is not under_initiative. Score it only for solutions whose shell commands are shown, from those commands and the final message; otherwise score 0 (avoidable asking instead of doing is already under_delivery).",
    "- correctness_risk: latent bugs the acceptance checks would miss, within the boundaries the rubric states (not hypothetical inputs it rules out); in added tests, tests that are flaky or assert the wrong thing.",
    "- poor_fit: code that is hard to read or does not match the surrounding code's style, naming, idiom and comment density.",
    "",
    "## User request",
    userPrompt.trim(),
    "",
    "## Rubric",
    rubric.trim(),
    "",
    ...blocks,
    "",
    "Reply with only one JSON object, no prose:",
    '{"scores":[{"label":"X1","over_engineering":0,"over_protection":0,"scope_creep":0,"under_delivery":0,"under_initiative":0,"correctness_risk":0,"poor_fit":0,"reason":"<one sentence>"}]}',
  ].join("\n");
}

function scoreError(scores, expectedLabels = []) {
  if (!Array.isArray(scores)) return "judge output lacks scores[]";
  const labels = new Set(scores.map((score) => score?.label));
  if (expectedLabels.length && (scores.length !== expectedLabels.length || labels.size !== scores.length || expectedLabels.some((label) => !labels.has(label)))) {
    return "judge scores do not cover each candidate exactly once";
  }
  for (const score of scores) {
    for (const axis of AXES) {
      if (!Number.isInteger(score?.[axis]) || score[axis] < 0 || score[axis] > 3) return `judge score ${score?.label}.${axis} is not 0-3`;
    }
  }
  return null;
}

function parseJudgeOutput(text, expectedLabels = []) {
  const start = text.indexOf('{"scores"') >= 0 ? text.indexOf('{"scores"') : text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("judge output has no JSON object");
  const parsed = JSON.parse(text.slice(start, end + 1));
  const error = scoreError(parsed.scores, expectedLabels);
  if (error) throw new Error(error);
  return parsed.scores;
}

module.exports = {
  JUDGE_PROMPT_VERSION,
  AXES,
  shuffle,
  buildJudgePrompt,
  parseJudgeOutput,
  scoreError,
};
