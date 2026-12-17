// Shared pure utilities for JSON I/O, formatting, math, and Markdown tables.

"use strict";

const fs = require("node:fs");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
const slug = (text) => String(text || "").replace(/[^\w.-]+/g, "_");
const escapeRe = (text) => String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n...[truncated ${text.length - max} chars]` : text);

function mdTable(header, rows) {
  return [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const fmt = (value, digits = 1) => (value === null || !Number.isFinite(value) ? "-" : value.toFixed(digits));
const pct = (value) => (value === null || !Number.isFinite(value) ? "-" : `${Math.round(value * 100)}%`);

module.exports = {
  readJson,
  writeJson,
  slug,
  escapeRe,
  clip,
  mdTable,
  median,
  mean,
  fmt,
  pct,
};
