// acpx invocation and ACP NDJSON transcript parsing for tea-eval / tea-craft.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const readline = require("node:readline");
const { getAgentAdapter, EFFORT_OPTION_KEYS, extractSubagent, grokTranscriptLine } = require("./agents");
const { runTeaRpc, isTeaTranscript, parseTeaTranscript } = require("./tea-rpc");

const acpxVersionCache = new Map();

function resolveAcpxVersion(env) {
  const key = env?.PATH || "";
  if (acpxVersionCache.has(key)) return acpxVersionCache.get(key);
  const version = spawnSync("acpx", ["--version"], { env, encoding: "utf8", timeout: 5000 });
  const resolved = version.status === 0 ? version.stdout.trim() : "";
  if (!resolved) return "unknown";
  acpxVersionCache.set(key, resolved);
  return resolved;
}

function clearAcpxVersionCache() {
  acpxVersionCache.clear();
}

// Claude candidates isolate user-level settings files, but a provider switch of
// Claude Code lives in that file's env block. Configs with claudeSettingsEnv
// inject it at process level without weakening settings isolation.
function claudeSettingsEnv(file = path.join(os.homedir(), ".claude", "settings.json")) {
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`claudeSettingsEnv: cannot read ${file}: ${error.message}`);
  }
  const env = settings.env;
  if (!env || typeof env !== "object" || Object.keys(env).length === 0) {
    throw new Error(`claudeSettingsEnv: no env block in ${file}`);
  }
  return env;
}

function sessionEnv(config, env) {
  if (!config.claudeSettingsEnv) return env;
  const file = typeof config.claudeSettingsEnv === "string" ? config.claudeSettingsEnv.replace(/^~(?=\/)/, os.homedir()) : undefined;
  return { ...claudeSettingsEnv(file), ...env };
}

function launchEnv(config) {
  const inherited = /^(PATH|SHELL|TMPDIR|TMP|TEMP|LANG|LC_\w+|TZ|USER|LOGNAME|SYSTEMROOT|COMSPEC|PATHEXT|(?:HTTP|HTTPS|ALL|NO)_PROXY|SSL_CERT_(?:FILE|DIR)|NODE_EXTRA_CA_CERTS|(?:ANTHROPIC|OPENAI|CLAUDE_CODE|CODEX|XAI|GROK|AWS|GOOGLE|CLOUD_ML|AZURE_OPENAI)_\w+)$/i;
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => inherited.test(key)));
  const effective = { ...host, ...sessionEnv(config, {}) };
  return Object.fromEntries(Object.keys(effective).sort().map((key) => [key, effective[key]]));
}

function configLabel(config) {
  const opts = config.options || {};
  const adapter = getAgentAdapter(config.agent);
  const effortKeys = [...new Set([...adapter.effortOptionKeys, ...EFFORT_OPTION_KEYS])];
  const effortKey = effortKeys.find((k) => opts[k] !== undefined && opts[k] !== null && opts[k] !== "");
  const parts = [];
  if (effortKey) parts.push(String(opts[effortKey]));
  for (const key of Object.keys(opts).sort()) {
    if (key === effortKey || opts[key] === undefined || opts[key] === null || opts[key] === "") continue;
    parts.push(`${key}=${opts[key]}`);
  }
  return `${config.agent}/${config.model}${parts.length ? `@${parts.join("+")}` : ""}`;
}

function acpxArgs(config, { cwd, timeoutSec, permission, ...extra }) {
  const adapter = getAgentAdapter(config.agent);
  const args = ["--cwd", cwd, "--timeout", String(timeoutSec), permission, "--format", "json", "--json-strict", ...adapter.acpxExtraArgs];
  if (config.model) args.push("--model", config.model);
  // agentCommand pins an adapter build newer than the one acpx bundles; the
  // agent name still drives labels and workspace isolation.
  let agentCmd = adapter.buildAgentArgs(config.agentCommand || adapter.defaultAgentCommand, extra);
  if (agentCmd) args.push("--agent", agentCmd, "exec");
  else args.push(config.agent, "exec");
  for (const [key, value] of Object.entries(config.options || {})) {
    args.push("--config-option", `${key}=${value}`);
  }
  args.push("--file", "-");
  return args;
}

// Run one one-shot acpx session (or native tea RPC session); stdout (NDJSON) goes to transcriptPath.
function runAcpx(config, { cwd, env, prompt, timeoutSec, permission, transcriptPath, sessionEnvOverride, ...extra }) {
  const adapter = getAgentAdapter(config.agent);
  if (adapter.transport === "tea-rpc") {
    return runTeaRpc(config, {
      cwd, env, prompt, timeoutSec, permission, transcriptPath, sessionEnvOverride,
      defaultAgentCommand: adapter.defaultAgentCommand, extraArgs: adapter.acpxExtraArgs, ...extra,
    });
  }
  const args = acpxArgs(config, { cwd, timeoutSec, permission, ...extra });
  const environment = { ...sessionEnvOverride, ...env };
  const acpxVersion = resolveAcpxVersion(environment);
  const out = fs.openSync(transcriptPath, "w");
  const err = fs.openSync(`${transcriptPath}.stderr`, "w");
  const started = Date.now();
  return new Promise((resolve) => {
    let closed = false;
    const closeFds = () => {
      if (closed) return;
      closed = true;
      fs.closeSync(out);
      fs.closeSync(err);
    };
    const filterLine = adapter.createTranscriptFilter();
    const child = spawn("acpx", args, { env: environment, stdio: ["pipe", filterLine ? "pipe" : out, err] });
    if (filterLine) {
      const lines = readline.createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        const filtered = filterLine(line);
        if (filtered) fs.writeSync(out, `${filtered}\n`);
      });
    }
    child.on("error", (error) => {
      closeFds();
      resolve({ code: -1, error: error.message, acpxVersion, durationMs: Date.now() - started });
    });
    child.on("close", (code) => {
      closeFds();
      resolve({ code, acpxVersion, durationMs: Date.now() - started });
    });
    child.stdin.end(prompt);
  });
}

function applyMessageChunk(update, state) {
  const id = update.messageId || `unnamed:${state.unnamedTurn}`;
  if (!update.messageId) state.sawUnnamedText = true;
  state.messages.set(id, (state.messages.get(id) || "") + update.content.text);
}

function extractExecutedCommand(update) {
  const raw = update.rawInput?.command ?? update.rawInput?.CommandLine;
  const title = update.title && update.title !== "Terminal" ? update.title : null;
  return title || (Array.isArray(raw) ? raw.join(" ") : raw);
}

function applyToolCallUpdate(update, state) {
  if (update.sessionUpdate === "tool_call") {
    state.toolCalls += 1;
    if (state.sawUnnamedText && update.name !== "ask_question") {
      state.unnamedTurn += 1;
      state.sawUnnamedText = false;
    }
  }
  const id = update.toolCallId;
  const subagent = extractSubagent(update);
  if (subagent) state.subagents.set(id, subagent);
  if (update.kind !== "execute" && !state.executed.has(id)) return;
  const command = extractExecutedCommand(update);
  if (command) state.executed.set(id, String(command));
  else if (!state.executed.has(id)) state.executed.set(id, null);
}

function applyTranscriptUpdate(update, state) {
  if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
    applyMessageChunk(update, state);
  } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
    applyToolCallUpdate(update, state);
  } else if (update.sessionUpdate === "available_commands_update") {
    for (const command of update.availableCommands || []) state.commands.add(command.name);
  }
}

function handleRpcResult(event, fileReads, errors) {
  if (event.method === "fs/read_text_file") fileReads.add(event.id);
  if (!event.method && (event.result || event.error)) {
    const missingFile = fileReads.delete(event.id) && event.error?.code === -32002;
    if (event.error && !missingFile) errors.push(event.error.message || JSON.stringify(event.error));
  }
}

function parseTranscript(text) {
  if (isTeaTranscript(text)) return parseTeaTranscript(text);
  const state = {
    messages: new Map(),
    commands: new Set(),
    executed: new Map(),
    subagents: new Map(),
    toolCalls: 0,
    unnamedTurn: 0,
    sawUnnamedText: false,
  };
  const fileReads = new Set();
  const errors = [];
  let stopReason = null;
  let usage = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    handleRpcResult(event, fileReads, errors);
    if (event.result?.stopReason) {
      stopReason = event.result.stopReason;
      usage = event.result.usage || null;
    }
    if (event.params?.update) applyTranscriptUpdate(event.params.update, state);
  }
  const texts = [...state.messages.values()];
  return {
    finalText: texts.at(-1) || "",
    allText: texts.join("\n"),
    toolCalls: state.toolCalls,
    executed: [...state.executed.values()].filter(Boolean),
    subagents: [...state.subagents.values()],
    commands: [...state.commands],
    stopReason,
    usage,
    errors,
  };
}

const PROVIDER_FAILURE_RE = /exceeded retry limit|429 Too Many Requests|reached your [\w-]+ usage limit|model is at capacity/i;
const PROVIDER_ABORT_RE = /exceeded retry limit, last status|Selected model is at capacity|reached your [\w-]+ usage limit/i;

function providerFailure(parsed) {
  const re = parsed.toolCalls > 0 ? PROVIDER_ABORT_RE : PROVIDER_FAILURE_RE;
  if (!re.test(parsed.finalText)) return null;
  return `provider error: ${parsed.finalText.trim().split("\n").filter(Boolean).pop()}`;
}

module.exports = {
  configLabel,
  acpxArgs,
  runAcpx,
  resolveAcpxVersion,
  clearAcpxVersionCache,
  parseTranscript,
  providerFailure,
  claudeSettingsEnv,
  sessionEnv,
  launchEnv,
  grokTranscriptLine,
};
