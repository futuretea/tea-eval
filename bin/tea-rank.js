#!/usr/bin/env node

// Practical unified model leaderboard CLI (60% skills + 40% bare, Hard Gates + 5D radar).

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const lb = require("../lib/leaderboard");

const HELP = `Usage: node bin/tea-rank.js --config <manifest.json> [--out <report.md>]

Manifest JSON fields:
  models:     ["configLabel", ...]
  core:       ["results/<dir>", ...]          # 7-scenario tea-eval batches
  initiative: ["results/<dir>", ...]          # initiative tea-eval batches
  craft:      ["results/<dir>", ...]          # craft A/B tea-craft batches
  reviewFix:  ["results/<dir>", ...]          # collab-review-fix batches
  clarify:    ["results/<dir>", ...]          # collab-clarify-* batches
  hardDebug:  ["results/<dir>", ...]          # optional hard-debug-* batches
`;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--config" || a === "--out") opts[a.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

function resolveDirs(baseDir, list = []) {
  return list.map((p) => path.resolve(baseDir, p));
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.config) {
    process.stdout.write(HELP);
    return;
  }
  const cfgPath = path.resolve(opts.config);
  const baseDir = path.dirname(cfgPath);
  const manifest = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const data = {
    core: lb.mergeEvalBatches(resolveDirs(baseDir, manifest.core)),
    initiative: lb.mergeEvalBatches(resolveDirs(baseDir, manifest.initiative)),
    craft: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.craft), ["craft-rule-pipeline", "craft-async-scheduler"]),
    reviewFix: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.reviewFix), ["collab-review-fix"]),
    clarify: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.clarify), ["collab-clarify-framing", "collab-clarify-migration", "collab-clarify-architecture"]),
    hardDebug: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.hardDebug || []), ["hard-debug-ledger-race", "hard-debug-workflow-dag"]),
  };
  const board = lb.computeLeaderboard(manifest.models || [], data);
  const md = lb.renderLeaderboard({ meta: { generated: new Date().toISOString() }, board });
  if (opts.out) {
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, md);
    process.stdout.write(`${outPath}\n`);
  } else {
    process.stdout.write(md);
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`error: ${err.message}\n`);
  process.exitCode = 1;
}
