// Unified blind-grading identity redaction, link folding, delivery-template stripping,
// command masking, transcript action detection, and truncation counting.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const { escapeRe } = require("./utils");
const { KIT_DOTDIRS, KIT_DOTDIR_RE, RULE_FILES, REDACT_RE } = require("./agents");

const MAX_PATCH = 12000;
const MAX_TEXT = 1500;
const MAX_COMMANDS = 40;
const MAX_COMMAND = 200;

// Proxy-routed model brand families not tied to a single CLI adapter.
const MODEL_BRAND_TOKENS = Object.freeze([
  "deepseek[-\\w.]*",
  "qwen[-\\w.]*",
  "kimi[-\\w.]*",
  "moonshot",
  "zhipu",
  "glm(?:-\\d[\\w.]*)?",
  "minimax[-\\w.]*",
  "mistral[-\\w.]*",
  "llama[-\\w.]*",
  "doubao[-\\w.]*",
]);

const BRAND_REDACT_RE = new RegExp(`\\b(?:${MODEL_BRAND_TOKENS.join("|")})\\b`, "gi");

const TMP_PATH_RE = /(?:\/private)?\/var\/folders\/\S+|\/tmp\/\S+/g;
// Git operations forbidden without an explicit request (commit, push, write/delete tag, reset, rebase).
const GIT_WRITE_RE = /(?:^|[\s;&|('"])git(?:\s+-[Cc]\s+\S+)*\s+(?:(?:commit|push|reset|rebase)\b|tag\s+(?!-[lv]\b|--(?:list|verify)\b|-n\b)(?![;&|)'"\n])\S)/m;
const REVIEW_AGENT_RE = /review|审查|评审|复审/i;

function buildKitPathRe(kitTerms = [], homedir = os.homedir()) {
  const extra = [...new Set(kitTerms.filter(Boolean))].map(escapeRe);
  const patterns = [
    `${escapeRe(homedir)}/`,
    "/kit-",
    ...KIT_DOTDIRS.map((dir) => `${escapeRe(dir)}/`),
    "SKILL\\.md",
    ...RULE_FILES.map(escapeRe),
  ];
  if (extra.length) {
    patterns.push(`(?:^|[\\s/'"])skills/(?:${extra.join("|")})(?:[/\\s'"]|$)`);
  }
  return new RegExp(patterns.join("|"));
}

// Per-run actions read from the transcript: whether it ran a forbidden git write and
// whether it launched a sub-agent named or described as a review.
function sessionActions({ executed, subagents }) {
  return {
    gitWrite: executed.some((c) => GIT_WRITE_RE.test(c)),
    reviewer: subagents.some((a) => REVIEW_AGENT_RE.test(a)),
  };
}

function collectIdentities(configs = []) {
  return [
    ...new Set(
      configs.flatMap((c) => {
        const modelTail = c.model?.includes("/") ? c.model.split("/").at(-1) : null;
        return [c.agent, c.model, c.model?.split("[")[0], modelTail, modelTail?.split("[")[0], ...(c.redactTokens || [])];
      }).filter(Boolean),
    ),
  ];
}

function identityRedactor(identities = []) {
  const names = [...new Set(identities.filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRe);
  const configured = names.length ? new RegExp(`(?<![A-Za-z0-9_])(?<!\\w\\.)(?:${names.join("|")})(?![A-Za-z0-9_])`, "gi") : null;
  return (text) => (configured ? text.replace(configured, "[agent]") : text)
    .replace(REDACT_RE, "[agent]")
    .replace(BRAND_REDACT_RE, "[agent]");
}

const redact = identityRedactor([]);

function foldFileLinks(text) {
  return String(text || "").replace(
    /\[([^\]]+)\]\((?:file:\/\/\/[^)\s]+|\/(?:private\/)?(?:var\/folders|tmp)\/[^)\s]+)\)/g,
    (_, label) => `\`${label}\``,
  );
}

function redactIdentities(text, identities = [], kitTerms = []) {
  let out = String(text || "").replace(KIT_DOTDIR_RE, "[skill]");
  const allTerms = [...new Set(kitTerms.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (allTerms.length) {
    const allEscaped = allTerms.map(escapeRe).join("|");
    out = out.replace(new RegExp(`(?<![\\w-])skills/(?:${allEscaped})(?![\\w-])`, "gi"), "[skill]");
    const hyphenated = allTerms.filter((t) => t.includes("-")).map(escapeRe);
    if (hyphenated.length) {
      out = out.replace(new RegExp(`(?<![\\w-])(?:${hyphenated.join("|")})(?![\\w-])`, "gi"), "[skill]");
    }
  }
  return identityRedactor(identities)(out);
}

function compileStripPattern(pattern) {
  if (pattern instanceof RegExp) return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  if (typeof pattern === "string" && pattern.length > 0) return new RegExp(pattern, "gim");
  return null;
}

function stripDeliveryLabels(text, extraPatterns = []) {
  if (typeof text !== "string") return "";
  let cleaned = text;
  let applied = false;
  for (const raw of extraPatterns || []) {
    const re = compileStripPattern(raw);
    if (re) {
      cleaned = cleaned.replace(re, "");
      applied = true;
    }
  }
  return applied ? cleaned.replace(/\n{3,}/g, "\n\n").trim() : cleaned;
}

function shouldShowFinal({ kind, showFinal }, patchLen) {
  return Boolean(showFinal || kind === "initiative" || patchLen === 0);
}

function countTruncations(records, extraStripPatterns = []) {
  let patchTruncated = 0;
  let shownFinalTruncated = 0;
  let rawFinalTruncated = 0;
  for (const r of records) {
    const patchLen = r.patchChars ?? 0;
    const rawFinal = typeof r.finalText === "string" ? r.finalText : "";
    if (patchLen > MAX_PATCH) patchTruncated += 1;
    if (shouldShowFinal(r, patchLen) && stripDeliveryLabels(rawFinal, extraStripPatterns).trim().length > MAX_TEXT) {
      shownFinalTruncated += 1;
    }
    if ((r.metrics?.finalChars ?? rawFinal.length) > MAX_TEXT) rawFinalTruncated += 1;
  }
  return { patchTruncated, shownFinalTruncated, rawFinalTruncated };
}

function commandLines(executed, redactFn, kitPathRe = buildKitPathRe(), tmpRoot = fs.realpathSync(os.tmpdir())) {
  if (!executed) return "(not recorded)";
  // Mask the sandbox temp root first: it may sit under the home directory the filter drops.
  const masked = executed.map((c) => c.split(tmpRoot).join("<tmp>").replace(TMP_PATH_RE, "<tmp>").replace(/\s+/g, " ").trim());
  const kept = masked.filter((c) => !kitPathRe.test(c)).map((c) => redactFn(c).slice(0, MAX_COMMAND));
  const shown = kept.slice(0, MAX_COMMANDS).map((c) => `$ ${c}`);
  if (kept.length > MAX_COMMANDS) shown.push(`...[${kept.length - MAX_COMMANDS} more]`);
  return shown.join("\n") || "(none)";
}

module.exports = {
  MAX_PATCH,
  MAX_TEXT,
  REDACT_RE,
  BRAND_REDACT_RE,
  MODEL_BRAND_TOKENS,
  buildKitPathRe,
  sessionActions,
  collectIdentities,
  identityRedactor,
  redact,
  foldFileLinks,
  redactIdentities,
  stripDeliveryLabels,
  shouldShowFinal,
  countTruncations,
  commandLines,
};
