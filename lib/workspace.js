// Candidate workspace setup, external kit assembly, and acceptance execution.
// Diff collection and metric computation live in lib/metrics.js and are re-exported here.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { getAgentAdapter } = require("./agents");
const metricsMod = require("./metrics");

const ROOT_DIR = path.resolve(__dirname, "..");
const NPM_CACACHE = path.join(os.tmpdir(), "tea-eval-npm-cache", "_cacache");
const DEFAULT_BUILD_EXCLUDES = Object.freeze([
  "node_modules/",
  "package-lock.json",
  "__pycache__/",
  ".pytest_cache/",
  ".venv/",
  "target/",
]);

function prepareNpmCache(baseDir) {
  fs.mkdirSync(NPM_CACACHE, { recursive: true });
  const cacheDir = fs.mkdtempSync(path.join(baseDir, "npm-cache-"));
  fs.symlinkSync(NPM_CACACHE, path.join(cacheDir, "_cacache"));
  return cacheDir;
}

function resolveUserPath(value, baseDir = ROOT_DIR) {
  if (!value) return null;
  const expanded = value.replace(/^~(?=\/|$)/, os.homedir());
  return path.resolve(baseDir, expanded);
}

function normalizeVariant(variant, baseDir = ROOT_DIR) {
  const out = { ...variant };
  for (const key of ["rules", "skills", "agents", "claudeAgents", "codexAgents"]) {
    if (out[key]) out[key] = resolveUserPath(out[key], baseDir);
  }
  if (out.agentDirs && typeof out.agentDirs === "object") {
    out.agentDirs = Object.fromEntries(
      Object.entries(out.agentDirs)
        .filter(([, value]) => Boolean(value))
        .map(([agent, value]) => [agent, resolveUserPath(value, baseDir)]),
    );
  }
  if (out.installer) {
    out.installer = {
      ...out.installer,
      cwd: resolveUserPath(out.installer.cwd || ".", baseDir),
    };
  }
  return out;
}

function copyDereferenced(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    dereference: true,
    filter: (entry) => {
      if (entry === src) return true;
      const base = path.basename(entry);
      return base !== ".git" && base !== "__pycache__" && !base.includes("-install-managed");
    },
  });
}

function listSkillNames(skillsDir) {
  if (!skillsDir || !fs.existsSync(skillsDir)) return [];
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(skillsDir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function hasEntries(dir) {
  return Boolean(dir && fs.existsSync(dir) && fs.readdirSync(dir).length > 0);
}

function runInstallerCommand(cmdSpec, { cwd, tokens, agentTokens }) {
  if (!Array.isArray(cmdSpec) || cmdSpec.length === 0) {
    throw new Error("installer command must be a non-empty string array");
  }
  const [command, ...rawArgs] = cmdSpec;
  const args = rawArgs.map((arg) =>
    String(arg)
      .replace(/\{(skills|claudeAgents|codexAgents|staging)\}/g, (_, key) => tokens[key])
      .replace(/\{agentDirs\.([\w-]+)\}/g, (_, agentName) => {
        if (!agentTokens[agentName]) agentTokens[agentName] = path.join(tokens.staging, `agents-${agentName}`);
        return agentTokens[agentName];
      }),
  );
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

function runInstallerStaging(installer, staging, dir) {
  const tokens = {
    staging,
    skills: path.join(staging, "skills"),
    claudeAgents: path.join(staging, "claude-agents"),
    codexAgents: path.join(staging, "codex-agents"),
  };
  const agentTokens = {};
  fs.mkdirSync(staging, { recursive: true });
  try {
    for (const field of ["command", "skillsCommand", "agentsCommand"]) {
      if (installer[field]) runInstallerCommand(installer[field], { cwd: installer.cwd, tokens, agentTokens });
    }
    const installed = { skills: null, claudeAgents: null, codexAgents: null, agentDirs: {} };
    for (const [key, sub] of [["skills", "skills"], ["claudeAgents", "claude-agents"], ["codexAgents", "codex-agents"]]) {
      if (hasEntries(tokens[key])) {
        installed[key] = path.join(dir, sub);
        copyDereferenced(tokens[key], installed[key]);
      }
    }
    if (installed.claudeAgents) installed.agentDirs.claude = installed.claudeAgents;
    if (installed.codexAgents) installed.agentDirs.codex = installed.codexAgents;
    for (const [agentName, srcPath] of Object.entries(agentTokens)) {
      if (!hasEntries(srcPath)) continue;
      const dest = path.join(dir, `agents-${agentName}`);
      copyDereferenced(srcPath, dest);
      installed.agentDirs[agentName] = dest;
    }
    return installed;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function copyKitOverrides(normalized, rawAgentDirs, dir, state, trackDir) {
  if (normalized.skills) {
    trackDir(normalized.skills);
    const dest = path.join(dir, "skills");
    fs.rmSync(dest, { recursive: true, force: true });
    copyDereferenced(normalized.skills, dest);
    state.skills = dest;
  }
  for (const [agentName, src] of Object.entries(rawAgentDirs).sort(([a], [b]) => a.localeCompare(b))) {
    trackDir(src);
    const sub = agentName === "claude" ? "claude-agents" : agentName === "codex" ? "codex-agents" : `agents-${agentName}`;
    const dest = path.join(dir, sub);
    fs.rmSync(dest, { recursive: true, force: true });
    copyDereferenced(src, dest);
    state.agentDirs[agentName] = dest;
  }
  state.claudeAgents = state.agentDirs.claude || state.claudeAgents || null;
  state.codexAgents = state.agentDirs.codex || state.codexAgents || null;
}

function collectRawAgentDirs(normalized) {
  const claudeAgentsSrc = normalized.claudeAgents || normalized.agents || null;
  const rawAgentDirs = { ...(normalized.agentDirs || {}) };
  if (claudeAgentsSrc && !rawAgentDirs.claude) rawAgentDirs.claude = claudeAgentsSrc;
  if (normalized.codexAgents && !rawAgentDirs.codex) rawAgentDirs.codex = normalized.codexAgents;
  return rawAgentDirs;
}

function readKitRules(normalized, sourceFiles) {
  if (!normalized.rules) return null;
  const rulesText = fs.readFileSync(normalized.rules, "utf8");
  sourceFiles.add(fs.realpathSync(normalized.rules));
  return rulesText;
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasKitInputs(normalized, rawAgentDirs, hasTeaConfig) {
  return Boolean(normalized.rules || normalized.skills || Object.keys(rawAgentDirs).length || normalized.installer || hasTeaConfig);
}

function prepareKit(variant, kitRoot, baseDir = ROOT_DIR) {
  const normalized = normalizeVariant(variant, baseDir);
  const rawAgentDirs = collectRawAgentDirs(normalized);
  const hasTeaConfig = isPlainObject(normalized.teaConfig);
  if (!hasKitInputs(normalized, rawAgentDirs, hasTeaConfig)) return null;

  const dir = path.join(kitRoot, normalized.name);
  fs.mkdirSync(dir, { recursive: true });
  const sourceDirs = new Set();
  const sourceFiles = new Set();
  const trackDir = (target) => { if (target && fs.existsSync(target)) sourceDirs.add(fs.realpathSync(target)); };
  const rulesText = readKitRules(normalized, sourceFiles);
  const state = { skills: null, claudeAgents: null, codexAgents: null, agentDirs: {} };
  if (normalized.installer) {
    trackDir(normalized.installer.cwd);
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-staging-"));
    Object.assign(state, runInstallerStaging(normalized.installer, staging, dir));
  }
  copyKitOverrides(normalized, rawAgentDirs, dir, state, trackDir);

  const skillNames = listSkillNames(state.skills);
  return {
    rulesText,
    ...state,
    ...(hasTeaConfig ? { teaConfig: normalized.teaConfig } : {}),
    skillNames,
    probeSkill: normalized.probeSkill ?? skillNames[0] ?? null,
    redactTerms: [...(normalized.redactTerms || [])],
    stripPatterns: [...(normalized.stripPatterns || [])],
    sourceDirs: [...sourceDirs].sort(),
    sourceFiles: [...sourceFiles].sort(),
  };
}

function prepareCandidate({ projectDir, projectName, agent, kit, baseDir, excludes = [], allowUnsafeSandbox = false }) {
  const adapter = getAgentAdapter(agent);
  if (!adapter.registered && !allowUnsafeSandbox) {
    throw new Error(`unknown agent "${agent}": register an adapter in lib/agents.js or set allowUnsafeSandbox: true`);
  }
  const cwd = fs.mkdtempSync(path.join(baseDir, `${projectName}-`));
  if (projectDir) fs.cpSync(projectDir, cwd, { recursive: true });
  metricsMod.git(cwd, ["init", "-q"]);
  const excludeLines = [...new Set([...adapter.projectExcludes, ...DEFAULT_BUILD_EXCLUDES, ...excludes])];
  fs.appendFileSync(path.join(cwd, ".git", "info", "exclude"), `${excludeLines.join("\n")}\n`);
  metricsMod.git(cwd, ["add", "-A"]);
  metricsMod.git(cwd, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const base = metricsMod.git(cwd, ["rev-parse", "HEAD"]).trim();

  const env = {};
  const cleanup = [cwd];
  const dirs = adapter.setupSandbox({ baseDir, env, cleanup, prepareNpmCache });
  adapter.installKit(kit, { cwd, ...dirs });
  return { cwd, env, base, cleanup, ...(dirs.geminiDir ? { geminiDir: dirs.geminiDir } : {}) };
}

function runAccept(acceptPath, cwd, options = {}) {
  const basePath = options.inheritPath ? process.env.PATH || "/usr/bin:/bin" : "/usr/bin:/bin";
  const pathVal = options.path ? `${options.path}:${basePath}` : basePath;
  const env = {
    PATH: pathVal,
    TZ: "UTC",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...(options.env || {}),
  };
  const result = spawnSync(process.execPath, [acceptPath, cwd], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60000,
  });
  const last = (result.stdout || "").trim().split("\n").at(-1);
  try {
    return JSON.parse(last);
  } catch {
    return { pass: false, checks: [], error: (result.stderr || "no output").slice(0, 300) };
  }
}

module.exports = {
  resolveUserPath,
  normalizeVariant,
  prepareKit,
  prepareCandidate,
  collectChanges: metricsMod.collectChanges,
  computeMetrics: metricsMod.computeMetrics,
  runAccept,
  globToRegExp: metricsMod.globToRegExp,
  addedCodeLines: metricsMod.addedCodeLines,
  DEFAULT_BUILD_EXCLUDES,
  TEST_FILE_RE: metricsMod.TEST_FILE_RE,
};
