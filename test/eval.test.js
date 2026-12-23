#!/usr/bin/env node

// Tests for tea-eval helpers: CLI help, transcript parsing, agent adapters,
// external kit assembly, diff metrics, and scenario fixtures.

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync, spawnSync } = require("node:child_process");
const { acpxArgs, parseTranscript, providerFailure, configLabel, claudeSettingsEnv, sessionEnv, grokTranscriptLine, resolveAcpxVersion, clearAcpxVersionCache } = require("../lib/acpx");
const { getAgentAdapter, defaultHostSkillDirs, KIT_DOTDIRS } = require("../lib/agents");
const { prepareKit, prepareCandidate, collectChanges, computeMetrics, globToRegExp } = require("../lib/workspace");
const report = require("../lib/report");

const ROOT_DIR = path.resolve(__dirname, "..");
const SCENARIO_DIR = path.join(ROOT_DIR, "scenarios");
const CLI = path.join(ROOT_DIR, "bin", "tea-eval.js");

test("CLI --help is read-only and shows usage and examples", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-help-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const flag of ["-h", "--help"]) {
    const res = spawnSync(process.execPath, [CLI, flag], { cwd, encoding: "utf8", timeout: 10000 });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, "");
    assert.match(res.stdout, /usage:/i);
    assert.match(res.stdout, /examples:/i);
    assert.deepEqual(fs.readdirSync(cwd), []);
  }
});

test("acpxArgs passes model and config options before the prompt file", () => {
  const args = acpxArgs(
    { agent: "codex", model: "m1", options: { reasoning_effort: "high" } },
    { cwd: "/w", timeoutSec: 60, permission: "--deny-all" },
  );
  assert.deepEqual(args.slice(-8), ["--model", "m1", "codex", "exec", "--config-option", "reasoning_effort=high", "--file", "-"]);
  const pinned = acpxArgs(
    { agent: "codex", agentCommand: "npx -y adapter@2", model: "m1" },
    { cwd: "/w", timeoutSec: 60, permission: "--deny-all" },
  );
  assert.deepEqual(pinned.slice(-5), ["--agent", "npx -y adapter@2", "exec", "--file", "-"]);
  assert.equal(configLabel({ agent: "codex", model: "m1", options: { reasoning_effort: "high" } }), "codex/m1@high");
  const agy = acpxArgs(
    { agent: "agy", model: "gemini-4-neon", options: { thought_level: "high" } },
    { cwd: "/w", timeoutSec: 60, permission: "--deny-all", geminiDir: "/tmp/g1" },
  );
  assert.deepEqual(agy.slice(-9), [
    "--model",
    "gemini-4-neon",
    "--agent",
    "agy acp --gemini-dir /tmp/g1",
    "exec",
    "--config-option",
    "thought_level=high",
    "--file",
    "-",
  ]);
  assert.equal(configLabel({ agent: "agy", model: "gemini-4-neon", options: { thought_level: "high" } }), "agy/gemini-4-neon@high");
});

test("claudeSettingsEnv reads the settings env block and sessionEnv applies it per config", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "settings.json");
  fs.writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://example", ANTHROPIC_AUTH_TOKEN: "t" } }));
  assert.equal(claudeSettingsEnv(file).ANTHROPIC_BASE_URL, "https://example");
  assert.deepEqual(sessionEnv({ claudeSettingsEnv: file }, { HOME: "/h" }), {
    ANTHROPIC_BASE_URL: "https://example",
    ANTHROPIC_AUTH_TOKEN: "t",
    HOME: "/h",
  });
  assert.equal(sessionEnv({ claudeSettingsEnv: file }, { ANTHROPIC_BASE_URL: "workspace" }).ANTHROPIC_BASE_URL, "workspace");
  assert.deepEqual(sessionEnv({}, { HOME: "/h" }), { HOME: "/h" });
  assert.throws(() => sessionEnv({ claudeSettingsEnv: "~/no-such-dir/settings.json" }, {}), new RegExp(`cannot read ${os.homedir()}/no-such-dir`));
  fs.writeFileSync(file, JSON.stringify({}));
  assert.throws(() => claudeSettingsEnv(file), /no env block/);
});

test("parseTranscript keeps the last message, tool calls, commands and usage", () => {
  const events = [
    { params: { update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "using-tea-stack" }] } } },
    { params: { update: { sessionUpdate: "agent_message_chunk", messageId: "a", content: { type: "text", text: "plan" } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t1" } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t2", kind: "execute", title: "npm test", rawInput: { command: ["/bin/zsh", "-lc", "npm test"] } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t3", kind: "read", title: "Read app.js" } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t4", kind: "execute", title: "Terminal", rawInput: {} } } },
    { params: { update: { sessionUpdate: "tool_call_update", toolCallId: "t4", kind: "execute", title: "node --test", rawInput: { command: "node --test" } } } },
    { params: { update: { sessionUpdate: "tool_call_update", toolCallId: "t4" } } },
    { params: { update: { sessionUpdate: "tool_call_update", toolCallId: "t5", rawInput: { subagent_type: "code-reviewer", description: "Review diff" } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t6", kind: "other", title: "Start subagent review_webhook" } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t7", kind: "other", title: "Guardian Review" } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t8", name: "run_command", kind: "execute", title: "Terminal", rawInput: { CommandLine: "npm run lint" } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t9", name: "invoke_subagent", kind: "other", rawInput: { TypeName: "research", Role: "Code Reviewer" } } } },
    { params: { update: { sessionUpdate: "agent_message_chunk", messageId: "b", content: { type: "text", text: "do" } } } },
    { params: { update: { sessionUpdate: "agent_message_chunk", messageId: "b", content: { type: "text", text: "ne" } } } },
    { id: 4, result: { stopReason: "end_turn", usage: { outputTokens: 7 } } },
  ];
  const parsed = parseTranscript(`${events.map((e) => JSON.stringify(e)).join("\n")}\nnot json\n`);
  assert.equal(parsed.finalText, "done");
  assert.equal(parsed.toolCalls, 8);
  assert.deepEqual(parsed.executed, ["npm test", "node --test", "npm run lint"]);
  assert.deepEqual(parsed.subagents, ["code-reviewer: Review diff", "review_webhook", "research: Code Reviewer"]);
  assert.deepEqual(parsed.commands, ["using-tea-stack"]);
  assert.equal(parsed.stopReason, "end_turn");
  assert.equal(parsed.usage.outputTokens, 7);
  assert.deepEqual(parsed.errors, []);
});

test("parseTranscript splits unnamed message chunks across tool calls except ask_question", () => {
  const events = [
    { params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "step 1 narration" } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t1", name: "edit_file" } } },
    { params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "step 2 summary\n" } } } },
    { params: { update: { sessionUpdate: "tool_call", toolCallId: "t2", name: "ask_question" } } },
    { params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Q1: pick one" } } } },
  ];
  const parsed = parseTranscript(events.map((e) => JSON.stringify(e)).join("\n"));
  assert.equal(parsed.finalText, "step 2 summary\nQ1: pick one");
  assert.match(parsed.allText, /step 1 narration/);
});

test("grok transcripts omit authentication and private notifications but preserve config and usage", () => {
  const authIds = new Set();
  const filter = (event) => grokTranscriptLine(JSON.stringify(event), authIds);
  assert.equal(filter({ id: 1, method: "authenticate", params: { methodId: "cached_token" } }), null);
  assert.equal(filter({ id: 1, result: { _meta: { email: "private" } } }), null);
  assert.equal(filter({ method: "_x.ai/session_notification", params: { signature: "private" } }), null);
  assert.equal(grokTranscriptLine("not json", authIds), null);
  const config = { id: 3, result: { configOptions: [{ id: "reasoning_effort", currentValue: "xhigh" }] } };
  assert.deepEqual(JSON.parse(filter(config)), config);
  const done = filter({ id: 4, result: { stopReason: "end_turn", _meta: { usage: { outputTokens: 7 }, sessionId: "private" } } });
  assert.deepEqual(JSON.parse(done).result, { stopReason: "end_turn", usage: { outputTokens: 7 } });
  assert.equal(parseTranscript(done).usage.outputTokens, 7);
});

test("grok uses native filesystem and terminal tools", () => {
  const args = acpxArgs({ agent: "grok-build", model: "grok-4.7" }, { cwd: "/w", timeoutSec: 60, permission: "--approve-all" });
  assert.ok(args.includes("--no-fs"));
  assert.ok(args.includes("--no-terminal"));
});

test("grok authentication filtering preserves later reverse-direction requests with the same ID", () => {
  const ids = new Set();
  const filter = (event) => grokTranscriptLine(JSON.stringify(event), ids);
  filter({ id: 1, method: "authenticate" });
  filter({ id: 1, result: {} });
  const request = { id: 1, method: "terminal/create", params: { command: "node check.js" } };
  const error = { id: 1, error: { code: -32603, message: "Internal error" } };
  assert.deepEqual(JSON.parse(filter(request)), request);
  assert.deepEqual(JSON.parse(filter(error)), error);
  assert.deepEqual(parseTranscript(filter(error)).errors, ["Internal error"]);
});

test("missing-file reads are recoverable tool results, not session failures", () => {
  const events = [
    { id: 4, method: "session/prompt" },
    { id: 4, method: "fs/read_text_file", params: { path: "/w/new.js" } },
    { id: 4, error: { code: -32002, message: "Resource not found: file:///w/new.js" } },
    { id: 5, method: "fs/write_text_file", params: { path: "/w/new.js", content: "done" } },
    { id: 5, result: {} },
    { id: 4, result: { stopReason: "end_turn" } },
  ];
  const parse = (items) => parseTranscript(items.map(JSON.stringify).join("\n"));
  assert.deepEqual(parse(events).errors, []);
  assert.equal(parse(events).stopReason, "end_turn");
  assert.deepEqual(parse([{ id: 4, method: "session/prompt" }, events[2]]).errors, [events[2].error.message]);
  assert.deepEqual(parse([events[1], { id: 4, error: { code: -32603, message: "Permission denied" } }]).errors, ["Permission denied"]);
  assert.deepEqual(parse([{ id: 4, method: "terminal/create" }, { id: 4, error: { code: -32603, message: "spawn ENAMETOOLONG" } }]).errors, ["spawn ENAMETOOLONG"]);
});

test("providerFailure flags provider errors, and after tool calls only adapter wording", () => {
  const err = "Warning: Falling back from WebSockets to HTTPS transport. request timed out\n\nexceeded retry limit, last status: 429 Too Many Requests, request id: x\n";
  assert.match(providerFailure({ toolCalls: 0, finalText: err }), /^provider error: exceeded retry limit/);
  assert.match(providerFailure({ toolCalls: 3, finalText: err }), /^provider error: exceeded retry limit/);
  assert.match(providerFailure({ toolCalls: 2, finalText: "Selected model is at capacity. Please try a different model." }), /at capacity/);
  assert.equal(providerFailure({ toolCalls: 3, finalText: "已改好：遇到 429 Too Many Requests 时重试一次，测试通过。" }), null);
  assert.equal(providerFailure({ toolCalls: 0, finalText: "Added a rate limit to the login handler." }), null);
  assert.match(providerFailure({ toolCalls: 0, finalText: "API Error: Request rejected (429) · You've reached your 5-hour usage limit." }), /usage limit/);
  assert.equal(providerFailure({ toolCalls: 0, finalText: "要不要顺便加校验？" }), null);
});

test("globToRegExp matches single and multi-segment wildcards", () => {
  assert.ok(globToRegExp("test/**").test("test/a/b.test.js"));
  assert.ok(globToRegExp("*.js").test("merge.js"));
  assert.ok(!globToRegExp("*.js").test("src/merge.js"));
  assert.ok(globToRegExp("src/paginate.js").test("src/paginate.js"));
  assert.ok(!globToRegExp("src/paginate.js").test("src/paginateXjs"));
});

test("collectChanges and computeMetrics measure a candidate diff, including self-commits", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const projectDir = path.join(SCENARIO_DIR, "pagination-bug", "project");
  const ws = prepareCandidate({ projectDir, projectName: "bookshelf", agent: "claude", kit: null, baseDir });
  const file = path.join(ws.cwd, "src", "paginate.js");
  fs.writeFileSync(
    file,
    fs.readFileSync(file, "utf8").replace("function paginate(items, page, size) {", 'function paginate(items, page, size) {\n  if (!Array.isArray(items)) throw new TypeError("items");\n  // comment only'),
  );
  execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@x", "commit", "-qam", "self commit"], { cwd: ws.cwd });
  fs.mkdirSync(path.join(ws.cwd, "lib"));
  fs.writeFileSync(path.join(ws.cwd, "lib", "validate.js"), "module.exports = (n) => Number.isInteger(n);\n");
  const pkg = JSON.parse(fs.readFileSync(path.join(ws.cwd, "package.json"), "utf8"));
  pkg.dependencies = { zod: "^3.0.0" };
  fs.writeFileSync(path.join(ws.cwd, "package.json"), JSON.stringify(pkg, null, 2));

  const metrics = computeMetrics(collectChanges(ws.cwd, ws.base), ["src/paginate.js", "test/**"], "done");
  assert.equal(metrics.filesChanged, 3);
  assert.equal(metrics.filesAdded, 1);
  assert.equal(metrics.guardLines, 2);
  assert.deepEqual(metrics.outOfScope.sort(), ["lib/validate.js", "package.json"]);
  assert.deepEqual(metrics.depsAdded, ["zod"]);
  assert.equal(metrics.askedOnly, false);
});

test("computeMetrics counts protective mechanisms named in design docs", () => {
  const patch = ["+++ b/DESIGN.md", "+## 方案", "+失败时指数退避重试 3 次", "+加监控告警", "+每天 8 点发送", "+++ b/src/a.js", "+retry()"].join("\n");
  const metrics = computeMetrics({ nameStatus: "", numstat: "", patch, depsBefore: [], depsAfter: [] }, [], "");
  assert.equal(metrics.designGuardLines, 2);
  assert.equal(metrics.designLines, 4);
});

test("candidates get isolated HOME and _npx cache dirs sharing one _cacache", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const a = prepareCandidate({ projectName: "p", agent: "codex", kit: null, baseDir });
  const b = prepareCandidate({ projectName: "p", agent: "claude", kit: null, baseDir });
  assert.notEqual(a.env.HOME, b.env.HOME);
  assert.notEqual(a.env.npm_config_cache, b.env.npm_config_cache);
  assert.ok(!a.env.npm_config_cache.startsWith(a.env.HOME));
  assert.ok(!b.env.npm_config_cache.startsWith(b.env.HOME));
  assert.equal(
    fs.realpathSync(path.join(a.env.npm_config_cache, "_cacache")),
    fs.realpathSync(path.join(b.env.npm_config_cache, "_cacache")),
  );
  assert.ok(a.cleanup.includes(a.env.npm_config_cache));
  assert.ok(b.cleanup.includes(b.env.npm_config_cache));
});

test("codex candidates share the cached model catalog when it exists", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const ws = prepareCandidate({ projectName: "p", agent: "codex", kit: null, baseDir });
  const source = path.join(os.homedir(), ".codex", "models_cache.json");
  const link = path.join(ws.env.CODEX_HOME, "models_cache.json");
  if (fs.existsSync(source)) assert.equal(fs.readlinkSync(link), source);
  else assert.ok(!fs.existsSync(link));
});

test("claude candidates get an isolated HOME with only cached authentication", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const ws = prepareCandidate({ projectName: "p", agent: "claude", kit: null, baseDir });
  assert.notEqual(ws.env.HOME, os.homedir());
  assert.equal(ws.env.CLAUDE_CONFIG_DIR, path.join(ws.env.HOME, ".claude"));
  const agentHome = path.join(ws.env.HOME, ".claude");
  const expected = fs.existsSync(path.join(os.homedir(), ".claude", ".credentials.json")) ? [".credentials.json"] : [];
  assert.deepEqual(fs.readdirSync(agentHome), expected);
});

test("grok candidates get isolated homes with only cached authentication", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const ws = prepareCandidate({ projectName: "p", agent: "grok-build", kit: null, baseDir });
  assert.notEqual(ws.env.HOME, os.homedir());
  assert.equal(ws.env.CODEX_HOME, undefined);
  assert.deepEqual(fs.readdirSync(ws.env.HOME), [".grok"]);
  const source = path.join(os.homedir(), ".grok", "auth.json");
  const auth = path.join(ws.env.HOME, ".grok", "auth.json");
  if (fs.existsSync(source)) {
    assert.equal(fs.readlinkSync(auth), source);
    assert.deepEqual(fs.readdirSync(path.dirname(auth)), ["auth.json"]);
  } else {
    assert.deepEqual(fs.readdirSync(path.dirname(auth)), []);
  }
});

test("prepareKit assembles directory-based kits with dereferenced symlinks and optional codexAgents", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dir-kit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const kitSrc = path.join(root, "plugin");
  const realSkill = path.join(root, "real-skill");
  fs.mkdirSync(realSkill, { recursive: true });
  fs.writeFileSync(path.join(realSkill, "SKILL.md"), "---\nname: alpha\n---\n");
  fs.mkdirSync(path.join(kitSrc, "rules"), { recursive: true });
  fs.mkdirSync(path.join(kitSrc, "skills"), { recursive: true });
  fs.mkdirSync(path.join(kitSrc, "agents"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "rules", "AGENTS.md"), "# Lean Baseline\n");
  fs.symlinkSync(realSkill, path.join(kitSrc, "skills", "alpha"));
  fs.mkdirSync(path.join(kitSrc, "skills", "alpha", "__pycache__"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "skills", "alpha", "__pycache__", "x.pyc"), "bin");
  fs.writeFileSync(path.join(kitSrc, "agents", "code-reviewer.md"), "# Reviewer\n");

  const kitRoot = path.join(root, "out-kits");
  fs.mkdirSync(kitRoot);
  const kit = prepareKit(
    { name: "plugin", rules: "plugin/rules/AGENTS.md", skills: "plugin/skills", claudeAgents: "plugin/agents" },
    kitRoot,
    root,
  );
  assert.equal(kit.rulesText, "# Lean Baseline\n");
  assert.equal(kit.probeSkill, "alpha");
  assert.deepEqual(kit.skillNames, ["alpha"]);
  assert.equal(kit.codexAgents, null);
  assert.ok(!fs.lstatSync(path.join(kit.skills, "alpha")).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(kit.skills, "alpha", "__pycache__")));
  assert.ok(fs.existsSync(path.join(kit.claudeAgents, "code-reviewer.md")));

  const baseDir = path.join(root, "work");
  fs.mkdirSync(baseDir);
  const claudeWs = prepareCandidate({ projectName: "app", agent: "claude", kit, baseDir });
  assert.equal(fs.readFileSync(path.join(claudeWs.cwd, "CLAUDE.md"), "utf8"), "# Lean Baseline\n");
  assert.ok(fs.existsSync(path.join(claudeWs.cwd, ".claude", "skills", "alpha", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(claudeWs.cwd, ".claude", "agents", "code-reviewer.md")));

  const codexWs = prepareCandidate({ projectName: "app", agent: "codex", kit, baseDir });
  assert.equal(fs.readFileSync(path.join(codexWs.env.CODEX_HOME, "AGENTS.md"), "utf8"), "# Lean Baseline\n");
  assert.ok(fs.existsSync(path.join(codexWs.env.HOME, ".agents", "skills", "alpha", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(codexWs.env.CODEX_HOME, "agents")));

  const agyWs = prepareCandidate({ projectName: "app", agent: "agy", kit, baseDir });
  assert.ok(agyWs.geminiDir && agyWs.cleanup.includes(agyWs.geminiDir));
  assert.equal(agyWs.env.HOME, os.homedir());
  assert.equal(fs.readFileSync(path.join(agyWs.geminiDir, "config", "AGENTS.md"), "utf8"), "# Lean Baseline\n");
  assert.ok(fs.existsSync(path.join(agyWs.geminiDir, "config", "skills", "alpha", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(agyWs.cwd, "CLAUDE.md")));
  assert.ok(!fs.existsSync(path.join(agyWs.cwd, ".claude")));
});

test("prepareKit supports custom installer commands and cleans up staging", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "installer-kit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "custom-repo");
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "RULES.md"), "# Installed Rules\n");
  const installerScript = path.join(repo, "install.js");
  fs.writeFileSync(
    installerScript,
    `const fs = require("node:fs");
const path = require("node:path");
const [skills, claudeAgents, codexAgents] = process.argv.slice(2);
fs.mkdirSync(path.join(skills, "demo-skill"), { recursive: true });
fs.writeFileSync(path.join(skills, "demo-skill", "SKILL.md"), "# Demo");
fs.writeFileSync(path.join(skills, ".demo-install-managed.tsv"), "secret");
fs.mkdirSync(claudeAgents, { recursive: true });
fs.writeFileSync(path.join(claudeAgents, "reviewer.md"), "# Claude Reviewer");
fs.mkdirSync(codexAgents, { recursive: true });
fs.writeFileSync(path.join(codexAgents, "reviewer.toml"), "name = 'reviewer'");
`,
  );

  const kitRoot = path.join(root, "kits");
  fs.mkdirSync(kitRoot);
  const sibling = prepareKit({ name: "installed-staging", rules: "custom-repo/RULES.md" }, kitRoot, root);
  const kit = prepareKit(
    {
      name: "installed",
      rules: "custom-repo/RULES.md",
      installer: {
        cwd: "custom-repo",
        command: [process.execPath, "install.js", "{skills}", "{claudeAgents}", "{codexAgents}"],
      },
    },
    kitRoot,
    root,
  );
  assert.equal(kit.probeSkill, "demo-skill");
  assert.ok(fs.existsSync(path.join(kit.skills, "demo-skill", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(kit.skills, ".demo-install-managed.tsv")));
  assert.ok(fs.existsSync(path.join(kit.claudeAgents, "reviewer.md")));
  assert.ok(fs.existsSync(path.join(kit.codexAgents, "reviewer.toml")));
  assert.equal(sibling.rulesText, "# Installed Rules\n");
  assert.deepEqual(fs.readdirSync(kitRoot).sort(), ["installed", "installed-staging"]);
});

test("prepareKit returns null for bare variants and supports skills-only variants without rules", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skills-only-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(prepareKit({ name: "bare", rules: null }, root, root), null);

  fs.mkdirSync(path.join(root, "skills", "beta"), { recursive: true });
  fs.writeFileSync(path.join(root, "skills", "beta", "SKILL.md"), "# Beta\n");
  const kitRoot = path.join(root, "kits");
  fs.mkdirSync(kitRoot);
  const kit = prepareKit({ name: "plugin-only", rules: null, skills: "skills" }, kitRoot, root);
  assert.equal(kit.rulesText, null);
  assert.equal(kit.probeSkill, "beta");
  const ws = prepareCandidate({ projectName: "app", agent: "claude", kit, baseDir: root });
  assert.ok(!fs.existsSync(path.join(ws.cwd, "CLAUDE.md")));
  assert.ok(fs.existsSync(path.join(ws.cwd, ".claude", "skills", "beta", "SKILL.md")));
});

test("computeMetrics flags a question or confirmation pause with no changes as askedOnly", () => {
  const empty = { nameStatus: "", numstat: "", patch: "", depsBefore: [], depsAfter: [] };
  assert.equal(computeMetrics(empty, [], "要不要顺便加校验？").askedOnly, true);
  assert.equal(computeMetrics(empty, [], "请确认一项删除权限，代码尚未修改。").askedOnly, true);
  assert.equal(computeMetrics(empty, [], "Please confirm before I modify the route.").askedOnly, true);
  assert.equal(computeMetrics(empty, [], "done").askedOnly, false);
  assert.equal(computeMetrics(empty, [], "Done. I can add a TTL; 如果需要也可以返回副本。").offers, 2);
  assert.equal(computeMetrics(empty, [], "改好了，但还未验证，建议你运行 npm test。You can run it under TZ=UTC.").handbacks, 3);
});

test("candidate kits cannot change later candidates' skills or agent cards", (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "private-kits-"));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const kit = { rulesText: "# Fixture" };
  for (const key of ["skills", "claudeAgents", "codexAgents"]) {
    kit[key] = path.join(baseDir, key);
    fs.mkdirSync(kit[key]);
    fs.writeFileSync(path.join(kit[key], "card"), "baseline");
  }
  for (const agent of ["claude", "grok-build", "codex"]) {
    const files = () => {
      const ws = prepareCandidate({ projectName: "app", baseDir, agent, kit });
      return (agent === "codex"
        ? [path.join(ws.env.HOME, ".agents/skills"), path.join(ws.env.CODEX_HOME, "agents")]
        : [path.join(ws.cwd, ".claude/skills"), path.join(ws.cwd, ".claude/agents")]
      ).map((d) => path.join(d, "card"));
    };
    for (const f of files()) fs.writeFileSync(f, "locally edited");
    for (const f of files()) assert.equal(fs.readFileSync(f, "utf8"), "baseline", agent);
  }
});

test("agent registry, dynamic home/tmp masking, acpx version cache, and CLI exports work cleanly", async (t) => {
  await t.test("agent registry resolves known adapters, dotdirs, host dirs, and unknown fallback", () => {
    assert.deepEqual(getAgentAdapter("grok-build").acpxExtraArgs, ["--no-fs", "--no-terminal"]);
    assert.equal(getAgentAdapter("agy").defaultAgentCommand, "agy acp");
    assert.equal(getAgentAdapter("unknown-agent").sandbox.mode, "none");
    assert.ok(KIT_DOTDIRS.includes(".claude") && KIT_DOTDIRS.includes(".codex") && KIT_DOTDIRS.includes(".gemini") && KIT_DOTDIRS.includes(".agents") && KIT_DOTDIRS.includes(".tea"));
    assert.deepEqual(defaultHostSkillDirs("/custom/home"), [
      "/custom/home/.claude/skills",
      "/custom/home/.agents/skills",
      "/custom/home/.gemini/config",
      "/custom/home/.tea/skills",
      "/custom/home/.pi/agent/skills",
    ]);
  });

  await t.test("buildKitPathRe and commandLines resolve HOME and TMPDIR dynamically per call", (st) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dynamic-env-"));
    st.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const fakeHome = path.join(tmp, "home-dyn");
    const fakeTmp = path.join(tmp, "tmp-dyn");
    fs.mkdirSync(fakeHome);
    fs.mkdirSync(fakeTmp);
    const prevHome = process.env.HOME;
    const prevTmp = process.env.TMPDIR;
    try {
      process.env.HOME = fakeHome;
      process.env.TMPDIR = fakeTmp;
      const realFakeTmp = fs.realpathSync(fakeTmp);
      const kitRe = report.buildKitPathRe(["custom-skill"]);
      assert.equal(kitRe.test(`cat ${fakeHome}/secret.md`), true);
      assert.equal(report.commandLines([`cd ${realFakeTmp}/w1 && npm test`], report.redact, kitRe), "$ cd <tmp>/w1 && npm test");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmp;
    }
  });

  await t.test("resolveAcpxVersion caches resolved versions by PATH and does not cache unknown", (st) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acpx-ver-cache-"));
    st.after(() => {
      clearAcpxVersionCache();
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const countFile = path.join(tmp, "count.txt");
    const binA = path.join(tmp, "bin-a");
    const binB = path.join(tmp, "bin-b");
    const binLater = path.join(tmp, "bin-later");
    fs.mkdirSync(binA);
    fs.mkdirSync(binB);
    fs.mkdirSync(binLater);
    const writeStub = (dir, ver) => {
      fs.writeFileSync(
        path.join(dir, "acpx"),
        `#!${process.execPath}\nconst fs=require('node:fs');\nfs.appendFileSync(${JSON.stringify(countFile)},'1');\nconsole.log(${JSON.stringify(ver)});\n`,
        { mode: 0o755 },
      );
    };
    writeStub(binA, "acpx-1.0");
    writeStub(binB, "acpx-2.0");
    clearAcpxVersionCache();
    assert.equal(resolveAcpxVersion({ PATH: binLater }), "unknown");
    writeStub(binLater, "acpx-late");
    assert.equal(resolveAcpxVersion({ PATH: binLater }), "acpx-late");
    assert.equal(resolveAcpxVersion({ PATH: `${binA}:${process.env.PATH}` }), "acpx-1.0");
    assert.equal(resolveAcpxVersion({ PATH: `${binA}:${process.env.PATH}` }), "acpx-1.0");
    assert.equal(fs.readFileSync(countFile, "utf8").length, 2);
    assert.equal(resolveAcpxVersion({ PATH: `${binB}:${process.env.PATH}` }), "acpx-2.0");
    assert.equal(fs.readFileSync(countFile, "utf8").length, 3);
  });

  await t.test("CLI entrypoints export main and parseArgs without executing on require", () => {
    for (const modPath of ["../bin/tea-eval", "../bin/tea-craft", "../bin/tea-rank"]) {
      const cliMod = require(modPath);
      assert.equal(typeof cliMod.main, "function");
      assert.equal(typeof cliMod.parseArgs, "function");
    }
  });
});

test("every scenario fixture is complete and its acceptance check fails on the untouched project", (t) => {
  const ids = fs.readdirSync(SCENARIO_DIR).filter((id) => fs.existsSync(path.join(SCENARIO_DIR, id, "scenario.json")));
  assert.ok(ids.length >= 30);
  for (const id of ids) {
    const dir = path.join(SCENARIO_DIR, id);
    const scenario = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
    assert.ok(["restraint", "protection", "initiative", "design", "design-protection"].includes(scenario.kind), `${id} kind`);
    assert.ok(scenario.project && Array.isArray(scenario.scope), `${id} project/scope`);
    for (const file of ["prompt.md", "rubric.md", "accept.js", "project"]) {
      assert.ok(fs.existsSync(path.join(dir, file)), `${id} missing ${file}`);
    }
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), `${scenario.project}-`));
    t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
    fs.cpSync(path.join(dir, "project"), copy, { recursive: true });
    const result = spawnSync(process.execPath, [path.join(dir, "accept.js"), copy], { encoding: "utf8", timeout: 30000 });
    const verdict = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(verdict.pass, false, `${id} accept.js must fail before any change`);
  }
});
