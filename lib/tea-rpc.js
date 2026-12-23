// Native Pi RPC runner and NDJSON transcript parser for @futuretea/tea candidates and judges.

"use strict";

const fs = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");
const readline = require("node:readline");

const teaVersionCache = new Map();

function splitCommand(spec) {
  if (Array.isArray(spec) && spec.length > 0) return { cmd: String(spec[0]), prefix: spec.slice(1).map(String) };
  const text = typeof spec === "string" ? spec.trim() : "";
  if (!text) return { cmd: "tea", prefix: [] };
  const parts = text.split(/\s+/);
  return { cmd: parts[0], prefix: parts.slice(1) };
}

function resolveTeaVersion(env, agentCommand, labelPrefix = "tea") {
  const { cmd, prefix } = splitCommand(agentCommand);
  const key = `${env?.PATH || ""}\0${cmd}\0${prefix.join(" ")}\0${labelPrefix}`;
  if (teaVersionCache.has(key)) return teaVersionCache.get(key);
  const res = spawnSync(cmd, [...prefix, "--version"], { env, encoding: "utf8", timeout: 5000 });
  const raw = res.status === 0 ? (res.stdout || "").trim().split("\n").pop()?.trim() : "";
  const resolved = raw ? `${labelPrefix}/${raw}` : `${labelPrefix}/unknown`;
  if (raw) teaVersionCache.set(key, resolved);
  return resolved;
}

function clearTeaVersionCache() {
  teaVersionCache.clear();
}

const ALLOWED_TEA_OPTIONS = new Set(["provider", "thinking", "effort"]);

function validateTeaOptions(options) {
  if (!options || typeof options !== "object") return;
  const unknown = Object.keys(options).filter((k) => options[k] !== undefined && options[k] !== null && options[k] !== "" && !ALLOWED_TEA_OPTIONS.has(k));
  if (unknown.length) {
    throw new Error(`unsupported tea config option(s): ${unknown.join(", ")} (supported: provider, thinking, effort)`);
  }
}

function teaRpcArgs(config, { permission, extraArgs = [] }) {
  const args = ["--mode", "rpc", "--no-session", "--no-themes", ...extraArgs];
  const opts = config.options || {};
  validateTeaOptions(opts);
  if (opts.provider) args.push("--provider", String(opts.provider));
  if (config.model) args.push("--model", String(config.model));
  const thinking = opts.thinking ?? opts.effort;
  if (thinking !== undefined && thinking !== null && thinking !== "") {
    args.push("--thinking", String(thinking));
  }
  if (permission === "--deny-all") args.push("--no-tools");
  return args;
}

function sendJsonLine(stream, payload) {
  if (!stream || stream.destroyed || !stream.writable) return false;
  try {
    stream.write(`${JSON.stringify(payload)}\n`);
    return true;
  } catch {
    return false;
  }
}

function endStdin(child) {
  if (child.stdin && !child.stdin.destroyed) child.stdin.end();
}

function signalChild(child, signal) {
  try {
    child.kill(signal);
  } catch (error) {
    if (error?.code !== "ESRCH") process.stderr.write(`[tea-eval] failed to send ${signal}: ${error.message}\n`);
  }
}

function killGracefully(child, state) {
  if (state.exited) return;
  signalChild(child, "SIGTERM");
  state.killTimer = setTimeout(() => {
    if (!state.exited) signalChild(child, "SIGKILL");
  }, 2000);
}

function scheduleClose(child, state, delayMs) {
  if (state.closeTimer) clearTimeout(state.closeTimer);
  state.closeTimer = setTimeout(() => killGracefully(child, state), delayMs);
}

function finishClosing(child, state, delayMs = 3000) {
  state.stage = "closing";
  endStdin(child);
  scheduleClose(child, state, delayMs);
}

const BLOCKING_UI_METHODS = new Set(["select", "confirm", "input", "editor"]);

function handleRpcResponse(event, child, state, prompt) {
  if (event.id === "tea-eval-cmds") {
    state.stage = "prompt";
    sendJsonLine(child.stdin, { id: "tea-eval-prompt", type: "prompt", message: prompt });
    return;
  }
  if (event.id === "tea-eval-prompt") {
    if (event.success === false || event.data?.disposition === "handled") finishClosing(child, state);
    return;
  }
  if (event.id === "tea-eval-stats" && state.stage === "stats") {
    finishClosing(child, state);
  }
}

function handleRpcLine(event, child, state, prompt) {
  if (state.timedOut || state.stage === "closing") return;
  if (event.type === "extension_ui_request" && event.id && BLOCKING_UI_METHODS.has(event.method)) {
    sendJsonLine(child.stdin, { type: "extension_ui_response", id: event.id, cancelled: true });
    return;
  }
  if (event.type === "response") {
    handleRpcResponse(event, child, state, prompt);
    return;
  }
  if (event.type === "agent_settled" && state.stage === "prompt") {
    state.stage = "stats";
    sendJsonLine(child.stdin, { id: "tea-eval-stats", type: "get_session_stats" });
  }
}

function runTeaRpc(config, { cwd, env, prompt, timeoutSec, permission, transcriptPath, sessionEnvOverride, defaultAgentCommand, extraArgs = [] }) {
  const agentCommand = config.agentCommand || defaultAgentCommand;
  const { cmd, prefix } = splitCommand(agentCommand);
  const args = [...prefix, ...teaRpcArgs(config, { permission, extraArgs })];
  const environment = { ...sessionEnvOverride, ...env };
  const acpxVersion = resolveTeaVersion(environment, agentCommand, config.agent || "tea");
  const out = fs.openSync(transcriptPath, "w");
  const err = fs.openSync(`${transcriptPath}.stderr`, "w");
  const started = Date.now();

  return new Promise((resolve) => {
    const state = { stage: "cmds", exited: false, timedOut: false, closeTimer: null, killTimer: null, timeoutTimer: null };
    let closedFds = false;
    const clearTimers = () => {
      for (const key of ["closeTimer", "killTimer", "timeoutTimer"]) {
        if (state[key]) { clearTimeout(state[key]); state[key] = null; }
      }
    };
    const closeFds = () => {
      if (closedFds) return;
      closedFds = true;
      fs.closeSync(out);
      fs.closeSync(err);
    };

    const child = spawn(cmd, args, { cwd, env: environment, stdio: ["pipe", "pipe", err] });
    child.stdin.on("error", () => {});
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!closedFds) fs.writeSync(out, `${line}\n`);
      let event;
      try { event = JSON.parse(line); } catch { return; }
      handleRpcLine(event, child, state, prompt);
    });

    if (Number.isFinite(timeoutSec) && timeoutSec > 0) {
      state.timeoutTimer = setTimeout(() => {
        if (state.exited) return;
        state.timedOut = true;
        if (!closedFds) fs.writeSync(err, `[tea-eval] timed out after ${timeoutSec}s\n`);
        sendJsonLine(child.stdin, { id: "tea-eval-abort", type: "abort" });
        scheduleClose(child, state, 2000);
      }, timeoutSec * 1000);
    }

    child.on("error", (error) => {
      state.exited = true;
      clearTimers();
      rl.close();
      closeFds();
      resolve({ code: -1, error: error.message, acpxVersion, durationMs: Date.now() - started });
    });

    child.on("close", (code) => {
      state.exited = true;
      clearTimers();
      rl.close();
      closeFds();
      const exitCode = state.timedOut ? 124 : (code ?? 1);
      resolve({ code: exitCode, acpxVersion, durationMs: Date.now() - started });
    });

    sendJsonLine(child.stdin, { id: "tea-eval-cmds", type: "get_commands" });
  });
}

const TEA_EVENT_TYPES = new Set([
  "response", "session", "agent_start", "agent_end", "agent_settled",
  "turn_start", "message_start", "message_update", "message_end",
  "tool_execution_start", "extension_ui_request", "extension_error",
  "auto_retry_start", "auto_retry_end",
]);

function isTeaTranscript(text) {
  for (const line of String(text || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event;
    try { event = JSON.parse(trimmed); } catch { continue; }
    if (event.jsonrpc || event.params?.update || event.result?.stopReason || (!event.type && event.method)) return false;
    if (TEA_EVENT_TYPES.has(event.type)) return true;
  }
  return false;
}

function extractAssistantText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
}

function accumulateMessageUsage(acc, usage) {
  if (!usage || typeof usage !== "object") return acc;
  const base = acc || { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 };
  base.inputTokens += Number(usage.input ?? usage.inputTokens) || 0;
  base.outputTokens += Number(usage.output ?? usage.outputTokens) || 0;
  base.cachedReadTokens += Number(usage.cacheRead ?? usage.cachedReadTokens) || 0;
  base.cachedWriteTokens += Number(usage.cacheWrite ?? usage.cachedWriteTokens) || 0;
  base.totalTokens += Number(usage.totalTokens ?? usage.total) || 0;
  return base;
}

function mapStopReason(reason) {
  if (!reason) return null;
  if (reason === "stop") return "end_turn";
  return reason;
}

function formatSubagentLabel(entry) {
  const role = entry?.agent || "subagent";
  const prompt = entry?.prompt ? String(entry.prompt).slice(0, 120) : "";
  return prompt ? `${role}: ${prompt}` : role;
}

function applyTeaToolStart(event, state) {
  if (!event.parentToolCallId) state.toolCalls += 1;
  const args = event.args && typeof event.args === "object" ? event.args : {};
  if ((event.toolName === "bash" || event.toolName === "background_task") && args.command) {
    state.executed.push(String(args.command));
    return;
  }
  if (event.toolName === "subagent") {
    state.subagents.push(formatSubagentLabel(args));
    return;
  }
  if (event.toolName === "parallel_readonly_subagents" && Array.isArray(args.tasks)) {
    for (const task of args.tasks) state.subagents.push(formatSubagentLabel(task));
  }
}

function applyTeaResponse(event, state) {
  if (event.success === false) {
    state.errors.push(event.error || `rpc command ${event.command || "unknown"} failed`);
    return;
  }
  if (event.command === "get_commands" && Array.isArray(event.data?.commands)) {
    for (const command of event.data.commands) {
      if (command?.name) state.commands.add(String(command.name));
    }
  } else if (event.command === "get_session_stats" && event.data?.tokens) {
    const t = event.data.tokens;
    state.statsUsage = {
      inputTokens: Number(t.input) || 0,
      outputTokens: Number(t.output) || 0,
      cachedReadTokens: Number(t.cacheRead) || 0,
      cachedWriteTokens: Number(t.cacheWrite) || 0,
      totalTokens: Number(t.total) || 0,
    };
  }
}

function applyTeaAssistantMessage(message, state) {
  const text = extractAssistantText(message);
  if (text) state.messages.push(text);
  if (message.stopReason) {
    state.stopReason = mapStopReason(message.stopReason);
    if (message.stopReason === "error") {
      state.lastAssistantError = String(message.errorMessage || "assistant error");
    } else {
      state.lastAssistantError = null;
    }
  }
  state.fallbackUsage = accumulateMessageUsage(state.fallbackUsage, message.usage);
}

function applyTeaEvent(event, state) {
  if (event.type === "response") {
    applyTeaResponse(event, state);
  } else if (event.type === "tool_execution_start") {
    applyTeaToolStart(event, state);
  } else if (event.type === "message_end" && event.message?.role === "assistant") {
    state.sawMessageEnd = true;
    applyTeaAssistantMessage(event.message, state);
  } else if (event.type === "agent_end" && !state.sawMessageEnd && Array.isArray(event.messages)) {
    for (const msg of event.messages) {
      if (msg?.role === "assistant") applyTeaAssistantMessage(msg, state);
    }
  }
}

function parseTeaTranscript(text) {
  const state = {
    messages: [],
    commands: new Set(),
    executed: [],
    subagents: [],
    toolCalls: 0,
    stopReason: null,
    statsUsage: null,
    fallbackUsage: null,
    errors: [],
    lastAssistantError: null,
    sawMessageEnd: false,
  };
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    applyTeaEvent(event, state);
  }
  const errors = state.stopReason === "error" && state.lastAssistantError
    ? [...state.errors, state.lastAssistantError]
    : state.errors;
  return {
    finalText: state.messages.at(-1) || "",
    allText: state.messages.join("\n"),
    toolCalls: state.toolCalls,
    executed: state.executed,
    subagents: state.subagents,
    commands: [...state.commands],
    stopReason: state.stopReason,
    usage: state.statsUsage || state.fallbackUsage,
    errors,
  };
}

module.exports = {
  splitCommand,
  resolveTeaVersion,
  clearTeaVersionCache,
  validateTeaOptions,
  teaRpcArgs,
  runTeaRpc,
  isTeaTranscript,
  parseTeaTranscript,
};
