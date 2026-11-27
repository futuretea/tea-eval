// acpx invocation and ACP NDJSON transcript parsing for bin/tea-eval.js.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const readline = require("node:readline");
const { getAgentAdapter } = require("./agents");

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

// Claude candidates isolate user-level settings files, but a provider switch of
// Claude Code lives in that file's env block. Configs with claudeSettingsEnv
// inject it at process level without weakening settings isolation: `true` reads
// the live ~/.claude/settings.json, a path reads a saved copy, so a candidate
// and a judge on different providers need no switching.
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
  const effort = config.options?.reasoning_effort ?? config.options?.effort ?? config.options?.thought_level;
  return `${config.agent}/${config.model}${effort ? `@${effort}` : ""}`;
}

function acpxArgs(config, { cwd, timeoutSec, permission, geminiDir }) {
  const adapter = getAgentAdapter(config.agent);
  const args = ["--cwd", cwd, "--timeout", String(timeoutSec), permission, "--format", "json", "--json-strict", ...adapter.acpxExtraArgs];
  if (config.model) args.push("--model", config.model);
  // agentCommand pins an adapter build newer than the one acpx bundles; the
  // agent name still drives labels and workspace isolation.
  let agentCmd = config.agentCommand || adapter.defaultAgentCommand;
  if (agentCmd && adapter.geminiDirFlag && geminiDir) agentCmd = `${agentCmd} --gemini-dir ${geminiDir}`;
  if (agentCmd) args.push("--agent", agentCmd, "exec");
  else args.push(config.agent, "exec");
  for (const [key, value] of Object.entries(config.options || {})) {
    args.push("--config-option", `${key}=${value}`);
  }
  args.push("--file", "-");
  return args;
}

// Run one one-shot acpx session; stdout (NDJSON) goes to transcriptPath.
function runAcpx(config, { cwd, env, geminiDir, prompt, timeoutSec, permission, transcriptPath, sessionEnvOverride }) {
  const adapter = getAgentAdapter(config.agent);
  const args = acpxArgs(config, { cwd, timeoutSec, permission, geminiDir });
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
    const filterGrok = adapter.filterGrokTranscript;
    const child = spawn("acpx", args, { env: environment, stdio: ["pipe", filterGrok ? "pipe" : out, err] });
    if (filterGrok) {
      const authIds = new Set();
      const lines = readline.createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        const filtered = grokTranscriptLine(line, authIds);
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

function parseTranscript(text) {
  const messages = new Map();
  const commands = new Set();
  const executed = new Map();
  const subagents = new Map();
  const fileReads = new Set();
  const errors = [];
  let toolCalls = 0;
  let stopReason = null;
  let usage = null;
  let unnamedTurn = 0;
  let sawUnnamedText = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.method === "fs/read_text_file") fileReads.add(event.id);
    if (!event.method && (event.result || event.error)) {
      const missingFile = fileReads.delete(event.id) && event.error?.code === -32002;
      if (event.error && !missingFile) errors.push(event.error.message || JSON.stringify(event.error));
    }
    if (event.result?.stopReason) {
      stopReason = event.result.stopReason;
      usage = event.result.usage || null;
    }
    const update = event.params?.update;
    if (!update) continue;
    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
      const id = update.messageId || `unnamed:${unnamedTurn}`;
      if (!update.messageId) sawUnnamedText = true;
      messages.set(id, (messages.get(id) || "") + update.content.text);
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      if (update.sessionUpdate === "tool_call") {
        toolCalls += 1;
        // Adapters that omit messageId (e.g. agy acp) stream narration and final summary under no ID;
        // advance a synthetic turn across non-interactive tool calls so finalText matches only the final reply.
        if (sawUnnamedText && update.name !== "ask_question") {
          unnamedTurn += 1;
          sawUnnamedText = false;
        }
      }
      const id = update.toolCallId;
      // Claude adapters pass the sub-agent type in rawInput; codex titles the call "Start subagent <name>";
      // agy uses invoke_subagent with TypeName and Role in rawInput.
      const agentType = update.rawInput?.subagent_type;
      const codexAgent = /^Start subagent (.+)/.exec(update.title || "")?.[1];
      const agyAgent =
        update.name === "invoke_subagent"
          ? [update.rawInput?.TypeName, update.rawInput?.Role].filter(Boolean).join(": ") || null
          : null;
      if (agentType || codexAgent || agyAgent) {
        subagents.set(id, agentType ? `${agentType}: ${update.rawInput.description || ""}`.trim() : codexAgent || agyAgent);
      }
      // Claude adapters open an execute call titled "Terminal" with empty input and send
      // the real command in a later tool_call_update with the same toolCallId.
      if (update.kind !== "execute" && !executed.has(id)) continue;
      const raw = update.rawInput?.command ?? update.rawInput?.CommandLine;
      const command = (update.title && update.title !== "Terminal" ? update.title : null) || (Array.isArray(raw) ? raw.join(" ") : raw);
      if (command) executed.set(id, String(command));
      else if (!executed.has(id)) executed.set(id, null);
    } else if (update.sessionUpdate === "available_commands_update") {
      for (const command of update.availableCommands || []) commands.add(command.name);
    }
  }
  const texts = [...messages.values()];
  return {
    finalText: texts.at(-1) || "",
    allText: texts.join("\n"),
    toolCalls,
    executed: [...executed.values()].filter(Boolean),
    subagents: [...subagents.values()],
    commands: [...commands],
    stopReason,
    usage,
    errors,
  };
}

// Some adapters (codex) end the turn normally and put a provider error in the final
// message, e.g. after exhausting retries on HTTP 429 or when the model is at capacity.
// A turn with no tool calls whose final text is such an error never touched the
// project. After tool calls only adapter-specific wording counts, because a candidate's
// own summary may mention 429 (retry scenarios); such a turn was cut short by the
// provider and must not count as a run either.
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
