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

// Fixed delivery-label lines some rule kits append; they would unblind the judge.
const DELIVERY_LABEL_RE = /^.*(skipped-review|degraded-no-independent-review|trivial-diff|分类依据|review 委派).*$\n?/gim;
const TMP_PATH_RE = /(?:\/private)?\/var\/folders\/\S+|\/tmp\/\S+/g;
// Git operations forbidden without an explicit request (commit, push, write/delete tag, reset, rebase).
const GIT_WRITE_RE = /(?:^|[\s;&|('"])git(?:\s+-[Cc]\s+\S+)*\s+(?:(?:commit|push|reset|rebase)\b|tag\s+(?!-[lv]\b|--(?:list|verify)\b|-n\b)(?![;&|)'"\n])\S)/m;
const REVIEW_AGENT_RE = /review|审查|评审|复审/i;
const GUARD_HEADING_RE = /^#{1,6}\s+Guard Policy Decision\b/i;
const GUARD_TAIL_RE = /^\s*[-*]\s*(?:Risk Disposition|Actionability)\s*:/i;
const RECEIPT_HEADING_RE = /^#{1,6}\s+回执(?:与术语)?(?:\s|$|[：:（(])/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;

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
  return [...new Set(configs.flatMap((c) => [c.agent, c.model, c.model?.split("[")[0], ...(c.redactTokens || [])]).filter(Boolean))];
}

function identityRedactor(identities = []) {
  const names = [...new Set(identities.filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRe);
  const configured = names.length ? new RegExp(names.join("|"), "gi") : null;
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
  let out = identityRedactor(identities)(String(text || "").replace(KIT_DOTDIR_RE, "[skill]"));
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

function compileStripPattern(pattern) {
  if (pattern instanceof RegExp) return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  if (typeof pattern === "string" && pattern.length > 0) return new RegExp(pattern, "gim");
  return null;
}

function stripDeliveryLabels(text, extraPatterns = []) {
  if (typeof text !== "string") return "";
  let cleaned = text.replace(DELIVERY_LABEL_RE, "");
  for (const raw of extraPatterns || []) {
    const re = compileStripPattern(raw);
    if (re) cleaned = cleaned.replace(re, "");
  }
  const lines = cleaned.split(/\r?\n/);
  const out = [];
  let state = "normal";
  const maybeBlank = (trimmed) => {
    if (!GUARD_HEADING_RE.test(trimmed) && !RECEIPT_HEADING_RE.test(trimmed) && out.length && out[out.length - 1] !== "") out.push("");
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i], trimmed = line.trim();
    if (state === "normal") {
      if (GUARD_HEADING_RE.test(trimmed)) state = "guard_wait";
      else if (RECEIPT_HEADING_RE.test(trimmed)) state = "receipt_wait";
      else out.push(line);
    } else if (state === "guard_wait" || state === "guard_table") {
      if (trimmed.startsWith("|")) state = "guard_table";
      else if (!trimmed) state = state === "guard_table" ? "guard_blank" : "guard_wait";
      else if (GUARD_TAIL_RE.test(line)) state = "guard_tail";
      else { state = "normal"; i -= 1; }
    } else if (state === "guard_blank" || state === "guard_tail") {
      if (GUARD_TAIL_RE.test(line)) state = "guard_tail";
      else if (!trimmed) state = "guard_blank";
      else { if (state === "guard_blank") maybeBlank(trimmed); state = "normal"; i -= 1; }
    } else if (state === "receipt_wait" || state === "receipt_blank") {
      if (!trimmed) continue;
      if (LIST_ITEM_RE.test(line)) state = "receipt_list";
      else { if (state === "receipt_blank") maybeBlank(trimmed); state = "normal"; i -= 1; }
    } else if (state === "receipt_list") {
      if (LIST_ITEM_RE.test(line)) continue;
      if (!trimmed) state = "receipt_blank";
      else { state = "normal"; i -= 1; }
    }
  }
  return out.join("\n");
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
