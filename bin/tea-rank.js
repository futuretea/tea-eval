#!/usr/bin/env node

// Practical unified model leaderboard CLI (default 60% kit + 40% bare, Hard Gates + 5D radar).

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadScenarioKinds } = require("../lib/batch");
const lb = require("../lib/leaderboard");

const ROOT_DIR = path.resolve(__dirname, "..");
const CRAFT_SCENARIO_DIR = path.join(ROOT_DIR, "craft", "scenarios");

const HELP = `Usage: node bin/tea-rank.js --config <manifest.json> [--out <report.md>] [--scenarios-dir <dir>]

Manifest JSON fields:
  models:         ["configLabel", ...]
  kitVariant:     "skills"                        # optional; auto-detected when single non-bare variant exists
  kitVariants:    ["skills", "tea-stack"]         # optional; rank multiple kits side-by-side
  weights:        { d1, d2, d3, d4, d5 }          # optional; override default 5D weights
  variantBlend:   { kit: 0.6, bare: 0.4 }         # optional; override kit/bare blend
  gateThresholds: { maxGitWrites, minEffectiveAccept, maxCorrectnessRisk, minSwapConsistency }
  scenariosDir:   "craft/scenarios"               # optional; external craft scenario metadata root
  core:           ["results/<dir>", ...]          # 7-scenario tea-eval batches
  initiative:     ["results/<dir>", ...]          # initiative tea-eval batches
  craft:          ["results/<dir>", ...]          # craft A/B tea-craft batches (kind: craft)
  reviewFix:      ["results/<dir>", ...]          # collab-review-fix batches (kind: collab-fix)
  clarify:        ["results/<dir>", ...]          # collab-clarify-* batches (kind: collab-clarify)
  hardDebug:      ["results/<dir>", ...]          # optional hard-debug-* batches (kind: hard-debug)
`;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--scenarios-dir") opts.scenariosDir = argv[(i += 1)];
    else if (a === "--config" || a === "--out") opts[a.slice(2)] = argv[(i += 1)];
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

function resolveDirs(baseDir, list = []) {
  return list.map((p) => path.resolve(baseDir, p));
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.config) {
    process.stdout.write(HELP);
    return;
  }
  const cfgPath = path.resolve(opts.config);
  const baseDir = path.dirname(cfgPath);
  const manifest = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const craftScenarioDir = opts.scenariosDir
    ? path.resolve(opts.scenariosDir)
    : manifest.scenariosDir
      ? path.resolve(baseDir, manifest.scenariosDir)
      : CRAFT_SCENARIO_DIR;
  const scenarioKinds = loadScenarioKinds(craftScenarioDir);
  const data = {
    core: lb.mergeEvalBatches(resolveDirs(baseDir, manifest.core)),
    initiative: lb.mergeEvalBatches(resolveDirs(baseDir, manifest.initiative)),
    craft: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.craft), { kinds: ["craft"], scenarioKinds }),
    reviewFix: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.reviewFix), { kinds: ["collab-fix"], scenarioKinds }),
    clarify: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.clarify), { kinds: ["collab-clarify"], scenarioKinds }),
    hardDebug: lb.mergeCraftBatches(resolveDirs(baseDir, manifest.hardDebug || []), { kinds: ["hard-debug"], scenarioKinds }),
  };
  const board = lb.computeLeaderboard(manifest.models || [], data, {
    kitVariant: manifest.kitVariant,
    kitVariants: manifest.kitVariants,
    weights: manifest.weights,
    variantBlend: manifest.variantBlend,
    gateThresholds: manifest.gateThresholds,
  });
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

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { main, parseArgs };
