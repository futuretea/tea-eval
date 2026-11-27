// Single table-driven Agent Adapter registry driving acpx invocation,
// sandbox/kit layout, host leak paths, and blind-grading identity redaction.

"use strict";

const os = require("node:os");
const path = require("node:path");
const { escapeRe } = require("./utils");

const AGENT_ADAPTERS = Object.freeze({
  claude: Object.freeze({
    acpxExtraArgs: [],
    defaultAgentCommand: null,
    geminiDirFlag: false,
    filterGrokTranscript: false,
    sandbox: Object.freeze({
      mode: "isolated_home",
      agentDir: ".claude",
      envVar: "CLAUDE_CONFIG_DIR",
      authFiles: [".credentials.json"],
      kitLayout: "project_claude",
    }),
    hostSkillSubdirs: [[".claude", "skills"]],
    kitDotDirs: [".claude"],
    redactTokens: ["claude", "anthropic", "opus", "sonnet", "haiku"],
  }),
  codex: Object.freeze({
    acpxExtraArgs: [],
    defaultAgentCommand: null,
    geminiDirFlag: false,
    filterGrokTranscript: false,
    sandbox: Object.freeze({
      mode: "isolated_home",
      agentDir: ".codex",
      envVar: "CODEX_HOME",
      authFiles: ["auth.json", "models_cache.json"],
      kitLayout: "codex_home",
    }),
    hostSkillSubdirs: [[".agents", "skills"]],
    kitDotDirs: [".agents", ".codex"],
    redactTokens: ["codex", "openai", "gpt[-\\w.]*"],
  }),
  "grok-build": Object.freeze({
    acpxExtraArgs: ["--no-fs", "--no-terminal"],
    defaultAgentCommand: null,
    geminiDirFlag: false,
    filterGrokTranscript: true,
    sandbox: Object.freeze({
      mode: "isolated_home",
      agentDir: ".grok",
      envVar: null,
      authFiles: ["auth.json"],
      kitLayout: "project_claude",
    }),
    hostSkillSubdirs: [],
    kitDotDirs: [],
    redactTokens: ["grok[-\\w.]*", "xai", "x\\.ai"],
  }),
  agy: Object.freeze({
    acpxExtraArgs: [],
    defaultAgentCommand: "agy acp",
    geminiDirFlag: true,
    filterGrokTranscript: false,
    sandbox: Object.freeze({
      mode: "gemini_dir",
      kitLayout: "gemini_config",
    }),
    hostSkillSubdirs: [[".gemini", "config"]],
    kitDotDirs: [".gemini"],
    redactTokens: ["gemini[-\\w.]*", "antigravity", "agy"],
  }),
});

const DEFAULT_AGENT_ADAPTER = Object.freeze({
  acpxExtraArgs: [],
  defaultAgentCommand: null,
  geminiDirFlag: false,
  filterGrokTranscript: false,
  sandbox: Object.freeze({
    mode: "none",
    kitLayout: "project_claude",
  }),
  hostSkillSubdirs: [],
  kitDotDirs: [],
  redactTokens: [],
});

function getAgentAdapter(agent) {
  return Object.hasOwn(AGENT_ADAPTERS, agent) ? AGENT_ADAPTERS[agent] : DEFAULT_AGENT_ADAPTER;
}

const KIT_DOTDIRS = Object.freeze([
  ...new Set(Object.values(AGENT_ADAPTERS).flatMap((adapter) => adapter.kitDotDirs)),
]);

const KIT_DOTDIR_RE = new RegExp(
  `(?<![\\w.-])(?:${KIT_DOTDIRS.map(escapeRe).join("|")})/[^\\s'"\`)]*`,
  "gi",
);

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
  KIT_DOTDIRS,
  KIT_DOTDIR_RE,
  REDACT_RE,
  getAgentAdapter,
  defaultHostSkillDirs,
};
