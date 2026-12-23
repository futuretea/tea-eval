// Single table-driven Agent Adapter registry driving acpx invocation,
// transcript filtering/subagent parsing, sandbox/kit layout, host leak paths,
// and blind-grading identity redaction.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { escapeRe } = require("./utils");

function grokTranscriptLine(line, authIds) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (event.method === "authenticate") {
    authIds.add(event.id);
    return null;
  }
  if (!event.method && authIds.delete(event.id)) return null;
  if (event.method?.startsWith("_x.ai/")) return null;
  if (event.result?._meta) {
    if (event.result._meta.usage) event.result.usage = event.result._meta.usage;
    delete event.result._meta;
  }
  return JSON.stringify(event);
}

function setupIsolatedHome(sandbox, { baseDir, env, cleanup, prepareNpmCache }) {
  const home = fs.mkdtempSync(path.join(baseDir, "home-"));
  const agentHome = path.join(home, sandbox.agentDir);
  fs.mkdirSync(agentHome, { recursive: true });
  for (const file of sandbox.authFiles || []) {
    const source = path.join(os.homedir(), sandbox.agentDir, file);
    if (fs.existsSync(source)) fs.symlinkSync(source, path.join(agentHome, file));
  }
  const npmCache = prepareNpmCache(baseDir);
  Object.assign(env, { HOME: home, npm_config_cache: npmCache });
  if (sandbox.envVar) env[sandbox.envVar] = agentHome;
  cleanup.push(home, npmCache);
  return { home, agentHome };
}

function setupGeminiDir({ baseDir, env, cleanup, prepareNpmCache }) {
  const geminiDir = fs.mkdtempSync(path.join(baseDir, "gemini-"));
  const npmCache = prepareNpmCache(baseDir);
  // agy reads OS keychain/account credentials via real HOME, while --gemini-dir
  // isolates global rules, skills, conversations, and runtime state.
  Object.assign(env, { HOME: os.homedir(), npm_config_cache: npmCache });
  cleanup.push(geminiDir, npmCache);
  return { geminiDir };
}

function resolveKitAgentDir(kit, agentName, legacyKey) {
  return kit?.agentDirs?.[agentName] || (legacyKey ? kit?.[legacyKey] : null) || null;
}

function installProjectClaudeKit(kit, { cwd }) {
  if (!kit) return;
  const agentsDir = resolveKitAgentDir(kit, "claude", "claudeAgents");
  if (kit.rulesText) fs.writeFileSync(path.join(cwd, "CLAUDE.md"), kit.rulesText);
  if (kit.skills || agentsDir) fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
  if (kit.skills) fs.cpSync(kit.skills, path.join(cwd, ".claude", "skills"), { recursive: true });
  if (agentsDir) fs.cpSync(agentsDir, path.join(cwd, ".claude", "agents"), { recursive: true });
}

function installCodexHomeKit(kit, { home, agentHome }) {
  if (!kit) return;
  const agentsDir = resolveKitAgentDir(kit, "codex", "codexAgents");
  if (kit.rulesText) fs.writeFileSync(path.join(agentHome, "AGENTS.md"), kit.rulesText);
  if (agentsDir) fs.cpSync(agentsDir, path.join(agentHome, "agents"), { recursive: true });
  if (kit.skills) {
    fs.mkdirSync(path.join(home, ".agents"), { recursive: true });
    fs.cpSync(kit.skills, path.join(home, ".agents", "skills"), { recursive: true });
  }
}

function setupTeaSandbox(ctx) {
  const dirs = setupIsolatedHome(teaSandbox, ctx);
  Object.assign(ctx.env, {
    TEA_CONFIG: path.join(dirs.agentHome, "tea.config.json"),
    PI_CODING_AGENT_DIR: dirs.agentHome,
    TEA_NO_AUTO_UPDATE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    PI_OFFLINE: "1",
  });
  return dirs;
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function mergeTeaConfigOverrides(cfg, overrides) {
  if (!isPlainObject(overrides)) return;
  for (const key of ["bundledExtensions", "guardrails"]) {
    if (isPlainObject(overrides[key])) Object.assign(cfg[key], overrides[key]);
  }
  if (isPlainObject(overrides.subagents)) {
    const profiles = { ...cfg.subagents?.profiles, ...overrides.subagents.profiles };
    cfg.subagents = { ...cfg.subagents, ...overrides.subagents, profiles };
  }
  if (isPlainObject(overrides.mounts)) {
    if (Array.isArray(overrides.mounts.skillTiers)) cfg.mounts.skillTiers = overrides.mounts.skillTiers;
    if (isPlainObject(overrides.mounts.skillBudget)) cfg.mounts.skillBudget = overrides.mounts.skillBudget;
  }
  if (isPlainObject(overrides.piSettings)) cfg.piSettings = overrides.piSettings;
  if (Array.isArray(overrides.gates)) cfg.gates = overrides.gates;
}

function installTeaKit(kit, { agentHome }) {
  // Always write an explicit tea.config.json so bare and external-skill runs never
  // inherit tea's default bundled packs (such as bundled tea-stack, tea-guard, etc.).
  const cfg = {
    autoUpdate: { enabled: false },
    promptSuggestion: { enabled: false },
    bundledExtensions: {
      plan: false,
      goal: false,
      teaConfig: false,
      teaStack: false,
      teaMcp: false,
      teaGuard: false,
      teaWorkflow: false,
    },
    mounts: {
      rules: [],
      skills: [],
      agents: [],
      packs: [],
      ignoreUserAgentsSkills: true,
    },
    guardrails: {
      readonly: false,
      gitWriteAuth: false,
      secretDrop: true,
    },
  };
  if (kit) {
    const kitDir = path.join(agentHome, "kit");
    const agentsDir = resolveKitAgentDir(kit, "tea", "claudeAgents");
    if (kit.rulesText || kit.skills || agentsDir) fs.mkdirSync(kitDir, { recursive: true });
    if (kit.rulesText) {
      const rulesFile = path.join(kitDir, "AGENTS.md");
      fs.writeFileSync(rulesFile, kit.rulesText);
      cfg.mounts.rules.push(rulesFile);
    }
    if (kit.skills) {
      const skillsDest = path.join(kitDir, "skills");
      fs.cpSync(kit.skills, skillsDest, { recursive: true });
      cfg.mounts.skills.push(skillsDest);
    }
    if (agentsDir) {
      const agentsDest = path.join(kitDir, "agents");
      fs.cpSync(agentsDir, agentsDest, { recursive: true });
      cfg.mounts.agents.push(agentsDest);
      if (fs.existsSync(path.join(agentsDest, "code-reviewer.md"))) {
        cfg.subagents = { defaultCapability: "readonly", profiles: { "code-reviewer": { capability: "readonly-shell" } } };
      }
    }
    mergeTeaConfigOverrides(cfg, kit.teaConfig);
  }
  fs.writeFileSync(path.join(agentHome, "tea.config.json"), `${JSON.stringify(cfg, null, 2)}\n`);
}

function hasNonEmptyJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw.length <= 2) return false;
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
}

function setupPiSandbox(ctx) {
  const dirs = setupIsolatedHome(piSandbox, ctx);
  for (const file of piSandbox.authFiles) {
    const dest = path.join(dirs.agentHome, file);
    if (hasNonEmptyJson(dest)) continue;
    const fallback = path.join(os.homedir(), ".tea", file);
    if (hasNonEmptyJson(fallback)) {
      fs.rmSync(dest, { force: true });
      fs.symlinkSync(fallback, dest);
    }
  }
  Object.assign(ctx.env, {
    PI_SKIP_VERSION_CHECK: "1",
    PI_OFFLINE: "1",
  });
  return dirs;
}

function installPiKit(kit, { agentHome }) {
  fs.writeFileSync(path.join(agentHome, "settings.json"), `${JSON.stringify({ skills: ["!**/.agents/skills/**"] }, null, 2)}\n`);
  if (!kit) return;
  if (kit.rulesText) fs.writeFileSync(path.join(agentHome, "AGENTS.md"), kit.rulesText);
  if (kit.skills) fs.cpSync(kit.skills, path.join(agentHome, "skills"), { recursive: true });
}

function installGeminiConfigKit(kit, { geminiDir }) {
  if (!kit) return;
  const configDir = path.join(geminiDir, "config");
  const agentsDir = resolveKitAgentDir(kit, "agy", null);
  fs.mkdirSync(configDir, { recursive: true });
  if (kit.rulesText) fs.writeFileSync(path.join(configDir, "AGENTS.md"), kit.rulesText);
  if (kit.skills) fs.cpSync(kit.skills, path.join(configDir, "skills"), { recursive: true });
  if (agentsDir) fs.cpSync(agentsDir, path.join(configDir, "agents"), { recursive: true });
}

const claudeSandbox = Object.freeze({
  mode: "isolated_home",
  agentDir: ".claude",
  envVar: "CLAUDE_CONFIG_DIR",
  authFiles: [".credentials.json"],
  kitLayout: "project_claude",
});

const codexSandbox = Object.freeze({
  mode: "isolated_home",
  agentDir: ".codex",
  envVar: "CODEX_HOME",
  authFiles: ["auth.json", "models_cache.json"],
  kitLayout: "codex_home",
});

const grokSandbox = Object.freeze({
  mode: "isolated_home",
  agentDir: ".grok",
  envVar: null,
  authFiles: ["auth.json"],
  kitLayout: "project_claude",
});

const agySandbox = Object.freeze({
  mode: "gemini_dir",
  kitLayout: "gemini_config",
});

const teaSandbox = Object.freeze({
  mode: "isolated_home",
  agentDir: ".tea",
  envVar: "TEA_HOME",
  authFiles: ["auth.json", "models.json", "models-store.json"],
  kitLayout: "tea_home",
});

const piSandbox = Object.freeze({
  mode: "isolated_home",
  agentDir: path.join(".pi", "agent"),
  envVar: "PI_CODING_AGENT_DIR",
  authFiles: ["auth.json", "models.json", "models-store.json"],
  kitLayout: "pi_home",
});

const AGENT_ADAPTERS = Object.freeze({
  claude: Object.freeze({
    registered: true,
    acpxExtraArgs: [],
    defaultAgentCommand: null,
    effortOptionKeys: ["effort"],
    buildAgentArgs: (agentCmd) => agentCmd,
    createTranscriptFilter: () => null,
    extractSubagent: (update) =>
      update.rawInput?.subagent_type
        ? `${update.rawInput.subagent_type}: ${update.rawInput.description || ""}`.trim()
        : null,
    sandbox: claudeSandbox,
    setupSandbox: (ctx) => setupIsolatedHome(claudeSandbox, ctx),
    installKit: installProjectClaudeKit,
    projectExcludes: ["CLAUDE.md", ".claude/"],
    ruleFiles: ["CLAUDE.md"],
    hostSkillSubdirs: [[".claude", "skills"]],
    kitDotDirs: [".claude"],
    redactTokens: ["claude", "anthropic", "opus", "sonnet", "haiku"],
  }),
  codex: Object.freeze({
    registered: true,
    acpxExtraArgs: [],
    defaultAgentCommand: null,
    effortOptionKeys: ["reasoning_effort"],
    buildAgentArgs: (agentCmd) => agentCmd,
    createTranscriptFilter: () => null,
    extractSubagent: (update) => /^Start subagent (.+)/.exec(update.title || "")?.[1] || null,
    sandbox: codexSandbox,
    setupSandbox: (ctx) => setupIsolatedHome(codexSandbox, ctx),
    installKit: installCodexHomeKit,
    projectExcludes: [],
    ruleFiles: ["AGENTS.md"],
    hostSkillSubdirs: [[".agents", "skills"]],
    kitDotDirs: [".agents", ".codex"],
    redactTokens: ["codex", "openai", "gpt[-\\w.]*"],
  }),
  "grok-build": Object.freeze({
    registered: true,
    acpxExtraArgs: ["--no-fs", "--no-terminal"],
    defaultAgentCommand: null,
    effortOptionKeys: [],
    buildAgentArgs: (agentCmd) => agentCmd,
    createTranscriptFilter: () => {
      const authIds = new Set();
      return (line) => grokTranscriptLine(line, authIds);
    },
    extractSubagent: () => null,
    sandbox: grokSandbox,
    setupSandbox: (ctx) => setupIsolatedHome(grokSandbox, ctx),
    installKit: installProjectClaudeKit,
    projectExcludes: ["CLAUDE.md", ".claude/"],
    ruleFiles: ["CLAUDE.md"],
    hostSkillSubdirs: [],
    kitDotDirs: [],
    redactTokens: ["grok[-\\w.]*", "xai", "x\\.ai"],
  }),
  agy: Object.freeze({
    registered: true,
    acpxExtraArgs: [],
    defaultAgentCommand: "agy acp",
    effortOptionKeys: ["thought_level"],
    buildAgentArgs: (agentCmd, extra) =>
      agentCmd && extra?.geminiDir ? `${agentCmd} --gemini-dir ${extra.geminiDir}` : agentCmd,
    createTranscriptFilter: () => null,
    extractSubagent: (update) =>
      update.name === "invoke_subagent"
        ? [update.rawInput?.TypeName, update.rawInput?.Role].filter(Boolean).join(": ") || null
        : null,
    sandbox: agySandbox,
    setupSandbox: setupGeminiDir,
    installKit: installGeminiConfigKit,
    projectExcludes: [],
    ruleFiles: ["AGENTS.md"],
    hostSkillSubdirs: [[".gemini", "config"]],
    kitDotDirs: [".gemini"],
    redactTokens: ["gemini[-\\w.]*", "antigravity", "agy"],
  }),
  tea: Object.freeze({
    registered: true,
    transport: "tea-rpc",
    acpxExtraArgs: [],
    defaultAgentCommand: null,
    effortOptionKeys: ["thinking", "effort"],
    buildAgentArgs: (agentCmd) => agentCmd,
    createTranscriptFilter: () => null,
    extractSubagent: () => null,
    sandbox: teaSandbox,
    setupSandbox: setupTeaSandbox,
    installKit: installTeaKit,
    projectExcludes: [],
    ruleFiles: ["AGENTS.md"],
    hostSkillSubdirs: [[".tea", "skills"]],
    kitDotDirs: [".tea", ".pi"],
    redactTokens: ["pi-coding-agent"],
  }),
  pi: Object.freeze({
    registered: true,
    transport: "tea-rpc",
    acpxExtraArgs: [],
    defaultAgentCommand: "pi",
    effortOptionKeys: ["thinking", "effort"],
    buildAgentArgs: (agentCmd) => agentCmd,
    createTranscriptFilter: () => null,
    extractSubagent: () => null,
    sandbox: piSandbox,
    setupSandbox: setupPiSandbox,
    installKit: installPiKit,
    projectExcludes: [],
    ruleFiles: ["AGENTS.md"],
    hostSkillSubdirs: [[".pi", "agent", "skills"]],
    kitDotDirs: [".pi"],
    redactTokens: ["pi-coding-agent"],
  }),
});

const DEFAULT_AGENT_ADAPTER = Object.freeze({
  registered: false,
  acpxExtraArgs: [],
  defaultAgentCommand: null,
  effortOptionKeys: [],
  buildAgentArgs: (agentCmd) => agentCmd,
  createTranscriptFilter: () => null,
  extractSubagent: () => null,
  sandbox: Object.freeze({
    mode: "none",
    kitLayout: "project_claude",
  }),
  setupSandbox: () => ({}),
  installKit: installProjectClaudeKit,
  projectExcludes: ["CLAUDE.md", ".claude/"],
  ruleFiles: [],
  hostSkillSubdirs: [],
  kitDotDirs: [],
  redactTokens: [],
});

function getAgentAdapter(agent) {
  return Object.hasOwn(AGENT_ADAPTERS, agent) ? AGENT_ADAPTERS[agent] : DEFAULT_AGENT_ADAPTER;
}

function extractSubagent(update) {
  for (const adapter of Object.values(AGENT_ADAPTERS)) {
    const found = adapter.extractSubagent(update);
    if (found) return found;
  }
  return null;
}

const EFFORT_OPTION_KEYS = Object.freeze([
  ...new Set(["reasoning_effort", "effort", "thought_level", ...Object.values(AGENT_ADAPTERS).flatMap((a) => a.effortOptionKeys)]),
]);

const KIT_DOTDIRS = Object.freeze([
  ...new Set(Object.values(AGENT_ADAPTERS).flatMap((adapter) => adapter.kitDotDirs)),
]);

const KIT_DOTDIR_RE = new RegExp(
  `(?<![\\w.-])(?:${KIT_DOTDIRS.map(escapeRe).join("|")})/[^\\s'"\`)]*`,
  "gi",
);

const RULE_FILES = Object.freeze([
  ...new Set(Object.values(AGENT_ADAPTERS).flatMap((adapter) => adapter.ruleFiles)),
]);

const REDACT_TOKENS = Object.freeze([
  ...new Set(Object.values(AGENT_ADAPTERS).flatMap((adapter) => adapter.redactTokens)),
]);

const REDACT_RE = new RegExp(`\\b(?:${REDACT_TOKENS.join("|")})\\b`, "gi");

function defaultHostSkillDirs(homedir = os.homedir()) {
  return Object.values(AGENT_ADAPTERS).flatMap((adapter) =>
    adapter.hostSkillSubdirs.map((segments) => path.join(homedir, ...segments)),
  );
}

module.exports = {
  AGENT_ADAPTERS,
  DEFAULT_AGENT_ADAPTER,
  EFFORT_OPTION_KEYS,
  KIT_DOTDIRS,
  KIT_DOTDIR_RE,
  RULE_FILES,
  REDACT_RE,
  getAgentAdapter,
  defaultHostSkillDirs,
  extractSubagent,
  grokTranscriptLine,
};
