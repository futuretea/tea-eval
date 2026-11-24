const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { configLabel } = require("./acpx");
const report = require("./report");

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hash = (value) => digest(JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
const slug = (text) => text.replace(/[^\w.-]+/g, "_");
const newBatch = () => new Error("Batch inputs changed or are unknown; use a new --out directory. Existing results were not modified.");

function treeDigest(file) {
  if (!fs.statSync(file).isDirectory()) return hash([fs.statSync(file).mode & 0o111, digest(fs.readFileSync(file))]);
  return hash(fs.readdirSync(file).sort().map((name) => [name, treeDigest(path.join(file, name))]));
}

const acceptHelpers = ["accept-helpers.js", "design-accept.js"];

function snapshotScenarios(scenarios, source, dest) {
  for (const name of acceptHelpers) fs.copyFileSync(path.join(source, name), path.join(dest, name));
  return scenarios.map((scenario) => {
    const dir = path.join(dest, scenario.id);
    fs.mkdirSync(dir);
    fs.cpSync(path.join(scenario.dir, "project"), path.join(dir, "project"), { recursive: true, dereference: true });
    fs.copyFileSync(path.join(scenario.dir, "accept.js"), path.join(dir, "accept.js"));
    return { ...scenario, dir };
  });
}

function validateSlots(matrix) {
  for (const variant of matrix.variants || []) {
    if (!variant.name || /[/\\]/.test(variant.name) || variant.name === "." || variant.name === "..") {
      throw new Error(`invalid variant name: ${variant.name}; must not contain path separators`);
    }
  }
  const probeSlots = matrix.configs.flatMap((c) => matrix.variants.map((v) => `${slug(configLabel(c))}__${v.name}`));
  for (const [kind, names] of [["candidate", probeSlots], ["judge", matrix.judges.map((j) => slug(configLabel(j)))]]) {
    const seen = new Set();
    for (const name of names) {
      const key = name.normalize().toLowerCase();
      if (seen.has(key)) throw new Error(`duplicate ${kind} result slot: ${name}; use separate matrices and output directories`);
      seen.add(key);
    }
  }
}

function batchInputs(matrix, scenarios, kits, providerEnvs, fixtureRoot) {
  return {
    candidateMatrix: candidateMatrixHash(matrix),
    configs: matrix.configs.map((config) => hash([config, providerEnvs.get(config)])),
    runs: matrix.runs,
    timeoutSec: matrix.timeoutSec,
    variants: matrix.variants.map(({ name }) => {
      const kit = kits[name];
      return [
        name,
        kit &&
          hash([
            kit.rulesText ?? null,
            kit.skills ? treeDigest(kit.skills) : null,
            kit.claudeAgents ? treeDigest(kit.claudeAgents) : null,
            kit.codexAgents ? treeDigest(kit.codexAgents) : null,
          ]),
      ];
    }),
    scenarios: scenarios.map((s) => ({
      id: s.id,
      prompt: s.prompt,
      kind: s.kind,
      projectHash: hash([s.project, s.scope, treeDigest(path.join(s.dir, "project")), treeDigest(path.join(s.dir, "accept.js"))]),
    })),
    helpers: acceptHelpers.map((f) => treeDigest(path.join(fixtureRoot, f))),
    runner: ["../bin/tea-eval.js", "workspace.js", "acpx.js", "batch.js"].map((f) => treeDigest(path.join(__dirname, f))),
  };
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
  const prompt = report.buildJudgePrompt({
    userPrompt: scenario.prompt,
    rubric: scenario.rubric,
    entries,
    kind: scenario.kind,
    identities: scenario.identities,
    kitTerms: scenario.kitTerms,
  });
  return { prompt, inputHash: hash([runs[0].batchId, judge, providerEnv, mapping, prompt, entries]) };
}

function currentJudgment(outDir, scenario, runs, judge, providerEnv) {
  const file = path.join(outDir, "judge", `${scenario.id}__${slug(configLabel(judge))}.json`);
  const saved = fs.existsSync(file) && readJson(file);
  if (!saved || saved.judge !== configLabel(judge) || saved.promptVersion !== report.JUDGE_PROMPT_VERSION) return null;
  const ids = Object.values(saved.mapping || {}).sort();
  if (!isDeepStrictEqual(ids, runs.map((r) => r.id).sort()) || report.scoreError(saved.scores, Object.keys(saved.mapping))) return null;
  return saved.inputHash === judgePacket(outDir, scenario, runs, judge, providerEnv, saved.mapping).inputHash ? saved : null;
}

module.exports = {
  readJson,
  writeJson,
  slug,
  validateSlots,
  snapshotScenarios,
  batchInputs,
  candidateMatrixHash,
  existingBatch,
  currentJudgment,
  judgePacket,
  newBatch,
};
