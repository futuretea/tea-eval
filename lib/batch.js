"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { readJson, writeJson, slug } = require("./utils");
const { defaultHostSkillDirs, getAgentAdapter } = require("./agents");
const { validateTeaOptions } = require("./tea-rpc");
const { configLabel } = require("./acpx");
const { normalizeVariant, resolveUserPath } = require("./workspace");
const judgeMod = require("./judge");
const craft = require("./craft");

const ROOT_DIR = path.resolve(__dirname, "..");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hash = (value) => digest(JSON.stringify(value));
const newBatch = () => new Error("Batch inputs changed or are unknown; use a new --out directory. Existing results were not modified.");

function treeDigest(file) {
  if (!fs.statSync(file).isDirectory()) return hash([fs.statSync(file).mode & 0o111, digest(fs.readFileSync(file))]);
  return hash(fs.readdirSync(file).sort().map((name) => [name, treeDigest(path.join(file, name))]));
}

function defaultHostPaths(rootDir = ROOT_DIR) {
  return {
    dirs: [...defaultHostSkillDirs(), rootDir],
    files: [],
  };
}

function isSameOrAncestor(dir, target) {
  const rel = path.relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function collectHostPaths(kits, baseDir, rootDir = ROOT_DIR) {
  const protectedRoots = [fs.realpathSync(os.tmpdir()), fs.realpathSync(os.homedir())];
  if (baseDir && fs.existsSync(baseDir)) protectedRoots.push(fs.realpathSync(baseDir));
  const extraDirs = Object.values(kits)
    .flatMap((kit) => kit?.sourceDirs || [])
    .filter((dir) => !protectedRoots.some((root) => isSameOrAncestor(dir, root)));
  const files = [...new Set(Object.values(kits).flatMap((kit) => kit?.sourceFiles || []))].sort();
  return {
    dirs: [...new Set([...defaultHostPaths(rootDir).dirs, ...extraDirs])].sort(),
    files,
  };
}

function collectKitTerms(matrix, kits = {}) {
  const fromKits = Object.values(kits).flatMap((kit) => [...(kit?.skillNames || []), kit?.probeSkill, ...(kit?.redactTerms || [])].filter(Boolean));
  const fromMatrix = (matrix.variants || []).flatMap((v) => [v.probeSkill, ...(v.redactTerms || [])]).filter(Boolean);
  return [...new Set([...fromKits, ...fromMatrix])];
}

function collectStripPatterns(matrix, kits = {}) {
  const fromKits = Object.values(kits).flatMap((kit) => kit?.stripPatterns || []);
  const fromMatrix = (matrix.variants || []).flatMap((v) => v.stripPatterns || []);
  return [...new Set([...fromKits, ...fromMatrix].filter(Boolean))];
}

function transcriptIssue(text, hostPaths = defaultHostPaths()) {
  if (!text.trim()) return "missing or empty transcript";
  const dirs = Array.isArray(hostPaths) ? hostPaths : hostPaths.dirs || [];
  const files = Array.isArray(hostPaths) ? [] : hostPaths.files || [];
  if (dirs.some((p) => text.includes(`${p}/`) || text.includes(`"${p}"`))) return "host path in transcript";
  if (files.some((f) => text.includes(f))) return "host path in transcript";
  return null;
}

function checkedRecord(batchId, file, hostPaths, slot = {}) {
  const run = readJson(file);
  const id = path.basename(path.dirname(file));
  if (!batchId || run.batchId !== batchId || run.id !== id) {
    return { ...slot, id, status: "invalid", reason: "candidate does not belong to this batch or slot" };
  }
  if (run.status !== "ok") return { ...slot, ...run };
  const transcript = path.join(path.dirname(file), "transcript.ndjson");
  const reason = transcriptIssue(fs.existsSync(transcript) ? fs.readFileSync(transcript, "utf8") : "", hostPaths);
  return reason ? { ...slot, ...run, status: "invalid", reason } : run;
}

async function pool(tasks, parallel, worker) {
  let next = 0;
  let failure;
  const lanes = Array.from({ length: Math.min(parallel, tasks.length) }, async () => {
    try {
      while (!failure && next < tasks.length) await worker(tasks[next++]);
    } catch (error) {
      failure ??= error;
    }
  });
  await Promise.all(lanes);
  if (failure) throw failure;
}

function loadMatrix(matrixPath, seen = new Set()) {
  const resolved = path.resolve(matrixPath);
  if (seen.has(resolved)) throw new Error(`circular matrix extends detected: ${resolved}`);
  seen.add(resolved);
  const raw = readJson(resolved);
  const baseDir = path.dirname(resolved);
  const parent = raw.extends ? loadMatrix(resolveUserPath(raw.extends, baseDir), seen) : {};
  const { extends: _ignored, ...own } = raw;
  const merged = { ...parent, ...own };
  if (own.scenariosDir) merged.scenariosDir = resolveUserPath(own.scenariosDir, baseDir);
  if (own.variants) {
    merged.variants = own.variants.map((variant) => normalizeVariant(variant, baseDir));
  } else if (!merged.variants) {
    merged.variants = [];
  }
  return merged;
}

function loadScenarios(scenarioDir, filter, { trimPrompt = false, unknownLabel = "scenario" } = {}) {
  const wanted = filter ? filter.split(",") : null;
  const available = fs
    .readdirSync(scenarioDir)
    .filter((id) => fs.existsSync(path.join(scenarioDir, id, "scenario.json")))
    .sort();
  if (wanted) {
    const missing = wanted.filter((id) => !available.includes(id));
    if (missing.length) throw new Error(`unknown ${unknownLabel}(s): ${missing.join(", ")}`);
  }
  return available
    .filter((id) => !wanted || wanted.includes(id))
    .map((id) => {
      const dir = path.join(scenarioDir, id);
      const rawPrompt = fs.readFileSync(path.join(dir, "prompt.md"), "utf8");
      return {
        id,
        dir,
        ...readJson(path.join(dir, "scenario.json")),
        prompt: trimPrompt ? rawPrompt.trim() : rawPrompt,
        rubric: fs.readFileSync(path.join(dir, "rubric.md"), "utf8"),
      };
    });
}

function loadScenarioKinds(scenarioDir) {
  const kinds = new Map();
  if (!fs.existsSync(scenarioDir)) return kinds;
  for (const id of fs.readdirSync(scenarioDir)) {
    const file = path.join(scenarioDir, id, "scenario.json");
    if (!fs.existsSync(file)) continue;
    const meta = readJson(file);
    if (meta?.kind) kinds.set(id, meta.kind);
  }
  return kinds;
}

const acceptHelpers = ["accept-helpers.js", "design-accept.js"];

function copyScenarioFixtures(scenarios, dest) {
  return scenarios.map((scenario) => {
    const dir = path.join(dest, scenario.id);
    fs.mkdirSync(dir);
    fs.cpSync(path.join(scenario.dir, "project"), path.join(dir, "project"), { recursive: true, dereference: true });
    fs.copyFileSync(path.join(scenario.dir, "accept.js"), path.join(dir, "accept.js"));
    return { ...scenario, dir };
  });
}

function snapshotScenarios(scenarios, source, dest) {
  for (const name of acceptHelpers) {
    const src = path.join(source, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dest, name));
  }
  return copyScenarioFixtures(scenarios, dest);
}

function snapshotCraftScenarios(scenarios, dest) {
  return copyScenarioFixtures(scenarios, dest);
}

function validateVariantSpec(variant) {
  if (!variant.name || /[/\\]/.test(variant.name) || variant.name === "." || variant.name === "..") {
    throw new Error(`invalid variant name: ${variant.name}; must not contain path separators`);
  }
  if (variant.teaConfig !== undefined && (!variant.teaConfig || typeof variant.teaConfig !== "object" || Array.isArray(variant.teaConfig))) {
    throw new Error(`invalid teaConfig in variant "${variant.name}": must be an object`);
  }
  for (const pat of variant.stripPatterns || []) {
    if (pat instanceof RegExp) continue;
    if (typeof pat !== "string" || !pat.length) throw new Error(`invalid stripPattern in variant "${variant.name}"`);
    try { new RegExp(pat, "gim"); } catch (err) { throw new Error(`invalid stripPattern in variant "${variant.name}": ${err.message}`); }
  }
}

function validateAgentRegistrations(matrix) {
  for (const entry of [...(matrix.configs || []), ...(matrix.judges || [])]) {
    const adapter = getAgentAdapter(entry.agent);
    if (!adapter.registered && !entry.allowUnsafeSandbox && !matrix.allowUnsafeSandbox) {
      throw new Error(`unknown agent "${entry.agent}": register an adapter in lib/agents.js or set allowUnsafeSandbox: true`);
    }
    if (adapter.transport === "tea-rpc") validateTeaOptions(entry.options);
  }
}

function assertUniqueSlotNames(kind, names) {
  const seen = new Set();
  for (const name of names) {
    const key = name.normalize().toLowerCase();
    if (seen.has(key)) throw new Error(`duplicate ${kind} result slot: ${name}; use separate matrices and output directories`);
    seen.add(key);
  }
}

function validateSlots(matrix) {
  for (const variant of matrix.variants || []) validateVariantSpec(variant);
  validateAgentRegistrations(matrix);
  const probeSlots = (matrix.configs || []).flatMap((c) => (matrix.variants || []).map((v) => `${slug(configLabel(c))}__${v.name}`));
  assertUniqueSlotNames("candidate", probeSlots);
  assertUniqueSlotNames("judge", (matrix.judges || []).map((j) => slug(configLabel(j))));
}

function variantHashes(matrix, kits) {
  return matrix.variants.map(({ name }) => {
    const kit = kits[name];
    if (!kit) return [name, null];
    const dirs = { ...(kit.agentDirs || {}) };
    if (kit.claudeAgents && !dirs.claude) dirs.claude = kit.claudeAgents;
    if (kit.codexAgents && !dirs.codex) dirs.codex = kit.codexAgents;
    const agentHashes = Object.keys(dirs).sort().map((agent) => [agent, treeDigest(dirs[agent])]);
    const parts = [
      kit.rulesText ?? null,
      kit.skills ? treeDigest(kit.skills) : null,
      agentHashes,
    ];
    if (kit.teaConfig) parts.push(kit.teaConfig);
    return [name, hash(parts)];
  });
}

function configHashMap(matrix, providerEnvs) {
  return Object.fromEntries(matrix.configs.map((config) => [configLabel(config), hash([config, providerEnvs.get(config)])]));
}

function scenarioProjectHash(s) {
  const extra = {};
  if (s.excludes?.length) extra.excludes = s.excludes;
  if (s.acceptEnv) extra.acceptEnv = s.acceptEnv;
  if (s.acceptPath) extra.acceptPath = s.acceptPath;
  if (s.acceptInheritPath) extra.acceptInheritPath = true;
  const base = [s.project, s.scope, treeDigest(path.join(s.dir, "project")), treeDigest(path.join(s.dir, "accept.js"))];
  return hash(Object.keys(extra).length ? [...base, extra] : base);
}

function batchInputs(matrix, scenarios, kits, providerEnvs, fixtureRoot) {
  return {
    candidateMatrix: candidateMatrixHash(matrix),
    configs: matrix.configs.map((config) => hash([config, providerEnvs.get(config)])),
    runs: matrix.runs,
    timeoutSec: matrix.timeoutSec,
    variants: variantHashes(matrix, kits),
    scenarios: scenarios.map((s) => ({
      id: s.id, prompt: s.prompt, kind: s.kind,
      showFinal: Boolean(s.showFinal), showCommands: Boolean(s.showCommands),
      projectHash: scenarioProjectHash(s),
    })),
    helpers: acceptHelpers.filter((f) => fs.existsSync(path.join(fixtureRoot, f))).map((f) => treeDigest(path.join(fixtureRoot, f))),
    runner: ["../bin/tea-eval.js", "agents.js", "utils.js", "metrics.js", "workspace.js", "tea-rpc.js", "acpx.js", "batch.js", "runner.js"].map((f) => treeDigest(path.join(__dirname, f))),
  };
}

function craftBatchInputs(matrix, scenarios, kits, providerEnvs) {
  const shared = {
    runs: matrix.runs || 1,
    timeoutSec: matrix.timeoutSec,
    variants: variantHashes(matrix, kits),
    scenarios: scenarios.map((s) => ({
      id: s.id, prompt: s.prompt, kind: s.kind || "craft",
      showFinal: Boolean(s.showFinal),
      projectHash: scenarioProjectHash(s),
    })),
    runner: ["../bin/tea-craft.js", "agents.js", "utils.js", "metrics.js", "workspace.js", "tea-rpc.js", "acpx.js", "batch.js", "runner.js"].map((f) => treeDigest(path.join(__dirname, f))),
  };
  const configsByLabel = configHashMap(matrix, providerEnvs);
  return {
    candidateMatrix: candidateMatrixHash(matrix),
    configs: matrix.configs.map((config) => hash([config, providerEnvs.get(config)])),
    configsByLabel,
    shared,
    timeoutSec: shared.timeoutSec,
    variants: shared.variants,
    scenarios: shared.scenarios,
    runner: shared.runner,
  };
}

function canExtendCraftBatch(savedInputs, nextInputs) {
  if (!savedInputs?.shared || !savedInputs?.configsByLabel) return false;
  if (!isDeepStrictEqual(savedInputs.shared, nextInputs.shared)) return false;
  for (const [label, savedHash] of Object.entries(savedInputs.configsByLabel)) {
    if (nextInputs.configsByLabel[label] !== savedHash) return false;
  }
  return true;
}

function existingBatch(outDir) {
  const file = path.join(outDir, "batch.json");
  if (fs.existsSync(file)) {
    const batch = readJson(file);
    if (!batch.id || !batch.inputs) throw newBatch();
    return batch;
  }
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw newBatch();
  return null;
}

function candidateMatrixHash({ configs, variants, runs, timeoutSec }) {
  return hash([configs, variants, runs, timeoutSec]);
}

function judgePacket(outDir, scenario, runs, judge, providerEnv, mapping) {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const entries = Object.entries(mapping).map(([label, id]) => {
    const { finalText, executed, accept } = byId.get(id);
    return { label, patch: fs.readFileSync(path.join(outDir, "runs", id, "diff.patch"), "utf8"), finalText, executed, accept };
  });
  const prompt = judgeMod.buildJudgePrompt({
    userPrompt: scenario.prompt,
    rubric: scenario.rubric,
    entries,
    kind: scenario.kind,
    showFinal: Boolean(scenario.showFinal),
    showCommands: Boolean(scenario.showCommands),
    identities: scenario.identities,
    kitTerms: scenario.kitTerms,
    stripPatterns: scenario.stripPatterns,
  });
  return { prompt, inputHash: hash([runs[0].batchId, judge, providerEnv, mapping, prompt, entries]) };
}

function currentJudgment(outDir, scenario, runs, judge, providerEnv) {
  const file = path.join(outDir, "judge", `${scenario.id}__${slug(configLabel(judge))}.json`);
  const saved = fs.existsSync(file) && readJson(file);
  if (!saved || saved.judge !== configLabel(judge) || saved.promptVersion !== judgeMod.JUDGE_PROMPT_VERSION) return null;
  const ids = Object.values(saved.mapping || {}).sort();
  if (!isDeepStrictEqual(ids, runs.map((r) => r.id).sort()) || judgeMod.scoreError(saved.scores, Object.keys(saved.mapping))) return null;
  return saved.inputHash === judgePacket(outDir, scenario, runs, judge, providerEnv, saved.mapping).inputHash ? saved : null;
}

function rankPacket({ batchId, scenario, pair, order, judge, providerEnv, prompt }) {
  return {
    prompt,
    inputHash: hash([
      batchId, scenario.id, scenario.prompt, scenario.rubric, Boolean(scenario.showFinal),
      pair.left.id, pair.left.patch ?? "", pair.left.finalText ?? "",
      pair.right.id, pair.right.patch ?? "", pair.right.finalText ?? "",
      order, judge, providerEnv, prompt,
    ]),
  };
}

function currentRankVerdict(file, { pair, order, judgeLabel, expectedInputHash = null, allowLegacyNoHash = false }) {
  if (!fs.existsSync(file)) return null;
  const saved = readJson(file);
  if (
    saved.leftId !== pair.left.id || saved.rightId !== pair.right.id ||
    saved.order !== order || saved.judge !== judgeLabel ||
    saved.promptVersion !== craft.CRAFT_PROMPT_VERSION ||
    !["A", "B", "tie"].includes(saved.winner) ||
    typeof saved.reason !== "string" || !saved.reason.trim()
  ) return null;
  if (expectedInputHash !== null) {
    if (saved.inputHash) return saved.inputHash === expectedInputHash ? saved : null;
    return allowLegacyNoHash ? saved : null;
  }
  return saved;
}

module.exports = {
  readJson, writeJson, slug, defaultHostPaths, collectHostPaths, collectKitTerms, collectStripPatterns,
  transcriptIssue, checkedRecord, pool, loadMatrix, loadScenarios, loadScenarioKinds, validateSlots,
  snapshotScenarios, snapshotCraftScenarios, batchInputs, craftBatchInputs, canExtendCraftBatch,
  candidateMatrixHash, existingBatch, currentJudgment, judgePacket, rankPacket, currentRankVerdict, newBatch,
};
