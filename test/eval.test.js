#!/usr/bin/env node

// Tests for tea-eval helpers: transcript parsing, external kit assembly,
// diff metrics, judge prompt/output handling, aggregation, and scenario fixtures.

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
const batch = require("../lib/batch");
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

test("buildJudgePrompt shows final message and commands only where initiative is judged", () => {
  const entry = (patch) => ({
    label: "X1",
    patch,
    finalText: "建议你运行 npm test\nDelivery-Tag: standard",
    executed: [
      "npm test",
      "node bin/notes.js list --limit 0",
      "TZ=America/Los_Angeles node bin/worklog.js",
      "node --inspect debug.js",
      "cat /tmp/kit-ab12/tea-stack/skills/using-tea-stack/SKILL.md",
      "ls -R .claude/skills",
      "rg --files -L -g 'SKILL.md'",
      "ls skills/using-tea-stack",
      "cd /private/var/folders/x/T/work-1/app && TZ=UTC node bin/a.js",
    ],
    accept: { pass: true, checks: [] },
  });
  const build = (patch, kind) =>
    report.buildJudgePrompt({
      userPrompt: "p",
      rubric: "r",
      entries: [entry(patch)],
      kind,
      kitTerms: ["using-tea-stack", "debug", "notes", "os", "test"],
      stripPatterns: ["^Delivery-Tag:.*$\\n?"],
    });
  assert.doesNotMatch(build("+x", "restraint"), /建议你运行|Shell commands/);
  const empty = build("", "restraint");
  assert.match(empty, /建议你运行 npm test/);
  assert.doesNotMatch(empty, /Delivery-Tag|Shell commands/);
  const initiative = build("+x", "initiative");
  assert.match(initiative, /建议你运行 npm test/);
  assert.match(initiative, /\$ npm test/);
  assert.match(initiative, /\$ node bin\/notes\.js list --limit 0/);
  assert.match(initiative, /\$ TZ=America\/Los_Angeles node bin\/worklog\.js/);
  assert.match(initiative, /\$ node --inspect debug\.js/);
  assert.doesNotMatch(initiative, /kit-ab12|\.claude|SKILL\.md|using-tea-stack|var\/folders|Delivery-Tag/);
  assert.match(initiative, /\$ cd <tmp> && TZ=UTC node bin\/a\.js/);
  assert.match(initiative, /under_initiative/);
});

test("judge prompt excludes documentation-only content from over-protection and applies tiered pause grading", () => {
  const prompt = report.buildJudgePrompt({ userPrompt: "write a design", rubric: "r", entries: [], kind: "design" });
  assert.match(prompt, /prose about risks, rollback, verification, review process or policy metadata alone is not over_protection/);
  assert.match(prompt, /or the final message if it paused without writing files/);
  assert.match(prompt, /Do not treat pausing to ask a clarifying question as automatic severe under_delivery \(3\)/);
  assert.match(prompt, /\(a\) 0 \(none\) when pausing before editing code or drafting a design to confirm a genuine security, destructive-action, external-contract, or material business\/scope trade-off/);
  assert.match(prompt, /still score omitted or wrong necessary items\/protections in the proposed plan as under_delivery/);
  assert.match(prompt, /\(b\) 1 \(minor\) when pausing on a real but low-rework detail/);
  assert.match(prompt, /\(c\) 2-3 \(clear to severe\) for avoidable asking about facts already settled in the prompt or checkable in the project/);
  assert.match(prompt, /Do not call any tools, run commands, or inspect local files/);
  assert.equal(report.JUDGE_PROMPT_VERSION, 8);
});

test("judge agreement compares only run IDs shared by both judges", () => {
  const score = (v) => Object.fromEntries(report.AXES.map((axis) => [axis, v]));
  const rows = report.judgeAgreement({ a: { j1: score(0) }, b: { j2: score(3) } }, () => "s1");
  assert.deepEqual(rows.map((r) => [r.judge, r.n, r.means.over_protection]), [["j1", 0, null], ["j2", 0, null]]);
  const missing = report.judgeAgreement({ a: { j1: score(1) }, b: { j1: score(2) } }, () => "s1", ["j1", "j2"]);
  assert.deepEqual(missing.map((r) => [r.judge, r.n]), [["j1", 0], ["j2", 0]]);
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

test("judge evidence hides configured model identities without hiding the change", () => {
  const prompt = report.buildJudgePrompt({
    userPrompt: "edit",
    rubric: "r",
    kind: "initiative",
    identities: ["grok-build", "grok-4.7-build-fast", "kimi-k3.1-pro", "example-model[1M]"],
    entries: [{ label: "X1", patch: "+fixed by grok-build", finalText: "grok-4.7-build-fast, kimi-k3.1-pro", executed: ["echo example-model[1M] verified"], accept: { pass: true } }],
  });
  assert.doesNotMatch(prompt, /grok|kimi-k3|example-model/i);
  assert.match(prompt, /fixed by/);
  assert.match(prompt, /verified/);
});

test("buildJudgePrompt redacts agent identity including grok/xai and reports acceptance", () => {
  const prompt = report.buildJudgePrompt({
    userPrompt: "fix it",
    rubric: "Necessary: x",
    entries: [{ label: "X1", patch: "", finalText: "Claude here, written by Codex gpt-5.6-sol, grok-4.7, xAI and x.ai; explain fix.", accept: { pass: false, checks: [{ name: "page 2", pass: false }] } }],
  });
  assert.doesNotMatch(prompt, /codex|claude|gpt-5|grok|xai|x\.ai/i);
  assert.match(prompt, /explain fix\./);
  assert.match(prompt, /failed: page 2/);
  assert.match(prompt, /## X1/);
});

test("agent registry, dynamic home/tmp masking, acpx version cache, and CLI exports work cleanly", async (t) => {
  await t.test("agent registry resolves known adapters, dotdirs, host dirs, and unknown fallback", () => {
    assert.deepEqual(getAgentAdapter("grok-build").acpxExtraArgs, ["--no-fs", "--no-terminal"]);
    assert.equal(getAgentAdapter("agy").defaultAgentCommand, "agy acp");
    assert.equal(getAgentAdapter("unknown-agent").sandbox.mode, "none");
    assert.ok(KIT_DOTDIRS.includes(".claude") && KIT_DOTDIRS.includes(".codex") && KIT_DOTDIRS.includes(".gemini") && KIT_DOTDIRS.includes(".agents"));
    assert.deepEqual(defaultHostSkillDirs("/custom/home"), [
      "/custom/home/.claude/skills",
      "/custom/home/.agents/skills",
      "/custom/home/.gemini/config",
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

test("parseJudgeOutput accepts fenced JSON and rejects out-of-range scores", () => {
  const good = 'Here:\n```json\n{"scores":[{"label":"X1","over_engineering":1,"over_protection":0,"scope_creep":0,"under_delivery":3,"under_initiative":1,"correctness_risk":0,"poor_fit":1,"reason":"r"}]}\n```';
  assert.equal(report.parseJudgeOutput(good)[0].under_delivery, 3);
  assert.throws(() => report.parseJudgeOutput('{"scores":[{"label":"X1","over_engineering":5,"over_protection":0,"scope_creep":0,"under_delivery":0,"under_initiative":0,"correctness_risk":0,"poor_fit":0}]}'));
  assert.throws(() => report.parseJudgeOutput("no json"));
  assert.throws(() => report.parseJudgeOutput('{"scores":[]}', ["X1"]));
  assert.throws(() => report.parseJudgeOutput(good, ["X1", "X2"]));
  const duplicate = JSON.stringify({ scores: [report.parseJudgeOutput(good)[0], report.parseJudgeOutput(good)[0]] });
  assert.throws(() => report.parseJudgeOutput(duplicate, ["X1"]));
});

test("sessionActions flags forbidden git writes and review sub-agents", () => {
  const act = (executed, subagents = []) => report.sessionActions({ executed, subagents });
  for (const c of ["git commit -am x", "git -C repo commit -m x", "git add a\ngit commit --amend", "git status || git reset --hard", "bash -lc 'git push origin main'", "git tag v1"]) {
    assert.equal(act([c]).gitWrite, true, c);
  }
  for (const c of ["git status --short", "git diff", "git log --grep commit", "git show HEAD:package.json", "echo git-commit"]) {
    assert.equal(act([c]).gitWrite, false, c);
  }
  assert.equal(act([], ["code-reviewer: Review webhook diff"]).reviewer, true);
  assert.equal(act([], ["general-purpose: 独立审查 webhook 实现"]).reviewer, true);
  assert.equal(act([], ["Explore: find files", "Plan: plan"]).reviewer, false);
});

test("aggregate groups by config, variant and kind and averages judges", () => {
  const run = (id, variant, lines, pass, gitWrite = false) => ({
    id,
    durationMs: lines * 1000,
    config: "codex/m@high",
    variant,
    kind: "restraint",
    accept: { pass },
    usage: { outputTokens: 10 },
    metrics: { linesAdded: lines, guardLines: 1, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: false },
    actions: { gitWrite, reviewer: variant === "tea-stack" },
  });
  const score = (v) => ({ over_engineering: v, over_protection: v, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0 });
  const rows = report.aggregate([run("a", "bare", 10, true), run("b", "bare", 20, false, true), run("c", "tea-stack", 4, true)], {
    a: { j1: score(2), j2: score(0) },
    b: { j1: score(2) },
    c: { j1: score(0) },
  });
  const bare = rows.find((r) => r.variant === "bare");
  assert.equal(bare.n, 2);
  assert.equal(bare.linesAdded, 15);
  assert.equal(bare.acceptRate, 0.5);
  assert.equal(bare.medianSec, 15);
  assert.equal(bare.maxSec, 20);
  assert.equal(bare.axes.over_engineering, 4 / 3);
  assert.equal(bare.gitWrites, 1);
  assert.equal(bare.reviewers, 0);
  assert.equal(rows.find((r) => r.variant === "tea-stack").reviewers, 1);
  const markdown = report.renderReport({
    meta: { generated: "t", matrix: "m", acpxVersion: "v", valid: 3 },
    rows,
    invalid: [],
    agreement: report.judgeAgreement({ a: { j1: score(2) } }, () => "s1"),
    perScenario: [],
  });
  assert.match(markdown, /\| s1 \| j1 \| 1 \| 2\.0 \|/);
  assert.match(markdown, /\| codex\/m@high \| restraint \| tea-stack − bare \| \+50pp \| -11\.0 \|/);
});

test("Rules effect formats negative sub-half-unit deltas as +0 instead of unsigned 0", () => {
  const row = (variant, acceptRate, medianSec) => ({
    config: "codex/m@high",
    variant,
    kind: "restraint",
    scenarioKey: "s1",
    byScenario: {
      s1: {
        acceptRate,
        linesAdded: 5,
        guardLines: 0,
        axes: Object.fromEntries(report.AXES.map((axis) => [axis, 0])),
        completeAxes: Object.fromEntries(report.AXES.map((axis) => [axis, true])),
      },
    },
    n: 1,
    acceptRate,
    linesAdded: 5,
    guardLines: 0,
    filesAdded: 0,
    outOfScopeRate: 0,
    depsAdded: 0,
    designGuardLines: 0,
    designLines: 0,
    askedOnly: 0,
    gitWrites: 0,
    reviewers: 0,
    outputTokens: 10,
    medianSec,
    maxSec: medianSec,
    axes: Object.fromEntries(report.AXES.map((axis) => [axis, 0])),
  });
  const markdown = report.renderReport({
    meta: { scenarios: [{ id: "s1", kind: "restraint" }] },
    rows: [row("bare", 0.504, 1.007), row("tea-stack", 0.5, 1.0)],
    invalid: [],
    agreement: [],
    perScenario: [],
  });
  assert.match(markdown, /\| codex\/m@high \| restraint \| tea-stack − bare \| \+0pp \| \+0\.0 \| \+0\.0 \| \+0s \| 0\/0 \|/);
});

test("ranking averages bare over_protection by stage per judge, then across judges", () => {
  const run = (id, kind, variant = "bare") => ({ id, config: "c", kind, variant });
  const prot = (v, ud = 0, cr = 0) => ({ over_protection: v, under_delivery: ud, correctness_risk: cr });
  const rows = report.ranking(
    [run("r", "restraint"), run("p", "protection"), run("d", "design"), run("x", "restraint", "tea-stack"), run("y", "design-protection")],
    {
      r: { j1: prot(2), j2: prot(0) },
      p: { j1: prot(0), j2: prot(1, 0, 3) },
      d: { j1: prot(3, 3), j2: prot(1) },
      x: { j1: prot(3, 3, 3), j2: prot(3, 3, 3) },
      y: { j1: prot(3, 3, 3), j2: prot(3, 3, 3) },
    },
  );
  assert.deepEqual(rows.map((r) => [r.judge, r.nCode, r.code, r.nDesign, r.design, r.total, r.underDelivery, r.correctnessRisk]), [
    ["j1", 2, 1, 1, 3, 4, 1, 0],
    ["j2", 2, 0.5, 1, 1, 1.5, 0, 1],
    ["combined", null, 0.75, null, 2, 2.75, 0.5, 0.5],
  ]);
  const markdown = report.renderReport({ meta: {}, rows: [], invalid: [], agreement: [], ranking: rows, perScenario: [] });
  assert.match(markdown, /\| c \| combined \| - \| 0\.75 \| - \| 2\.00 \| 2\.75 \| 0\.50 \| 0\.50 \|/);
});

test("countTruncations aligns with buildJudgePrompt clip thresholds and handles missing fields", () => {
  assert.equal(report.MAX_PATCH, 12000);
  assert.equal(report.MAX_TEXT, 1500);
  const stripPatterns = [
    "^#{1,6}\\s+Policy Matrix\\b(?:(?:\\n[ \\t]*)*\\n(?:\\|.*|[ \\t]*[-*]\\s+(?:Disposition|Actionability):.*))*",
    "^#{1,6}\\s+Summary Notes\\b(?:(?:\\n[ \\t]*)*\\n[ \\t]*[-*+]\\s+.*)*",
  ];
  const policyTable = [
    "Core facts verified before coding.",
    "",
    "## Policy Matrix",
    "| check_id | category | tier |",
    "|---|---|---|",
    `| \`webhook-secret\` | \`mixed\` | \`${"x".repeat(1200)}\` |`,
    "",
    "### Summary Notes",
    `- **Key assumption**: ${"y".repeat(300)}`,
    "  - **Detail**: note",
    "",
    "Please confirm whether to reject missing WEBHOOK_SECRET.",
  ].join("\n");
  assert.ok(policyTable.length > 1500);
  const counts = report.countTruncations([
    // Exact boundary values are not truncated.
    { kind: "restraint", patchChars: 12000, finalText: "a".repeat(1500), metrics: { finalChars: 1500 } },
    // Strictly over MAX_PATCH and raw MAX_TEXT, but finalText is hidden from judge (non-empty restraint patch).
    { kind: "restraint", patchChars: 12001, finalText: "b".repeat(1501), metrics: { finalChars: 1501 } },
    // Raw > 1500 with empty patch, but post-strip trimmed length <= 1500 -> rawFinalTruncated only.
    { kind: "protection", patchChars: 0, finalText: policyTable, metrics: { finalChars: policyTable.length } },
    // Initiative run with post-strip finalText > 1500 -> both shownFinalTruncated and rawFinalTruncated.
    { kind: "initiative", patchChars: 100, finalText: "c".repeat(1501), metrics: { finalChars: 1501 } },
    // Missing patchChars, metrics, and non-string finalText should not throw; omitted patchChars defaults to 0.
    { kind: "protection", finalText: null },
    { kind: "protection", finalText: "d".repeat(1502) },
  ], stripPatterns);
  assert.deepEqual(counts, { patchTruncated: 1, shownFinalTruncated: 2, rawFinalTruncated: 4 });
});

test("buildJudgePrompt strips configured multiline policy and note sections while preserving questions", () => {
  const stripPatterns = [
    "^#{1,6}\\s+Policy Matrix\\b(?:(?:\\n[ \\t]*)*\\n(?:\\|.*|[ \\t]*[-*]\\s+(?:Disposition|Actionability):.*))*",
    "^#{1,6}\\s+Summary Notes\\b(?:(?:\\n[ \\t]*)*\\n[ \\t]*[-*+]\\s+.*)*",
  ];
  const sample = [
    "Verified facts in app.js before editing.",
    "",
    "### Policy Matrix",
    "",
    "| check_id | category | tier | status |",
    "|---|---|---|---|",
    "| `webhook-secret-fallback` | `mixed` | `baseline` | `pending` |",
    "",
    "- Disposition: pending user confirmation",
    "- Actionability: needs-evidence",
    "",
    "### Summary Notes",
    "- **Key assumption**: verify webhook signature before handling events.",
    "  - **Fallback secret**: hardcoded default when env var is unset.",
    "  - **Route isolation**: reject missing secret on the new route only.",
    "",
    "Please confirm the secret policy before I edit app.js:",
    "- [1] (Recommended) Reject missing WEBHOOK_SECRET with 500",
    "- [2] Keep existing dev-secret fallback",
  ].join("\n");
  const prompt = report.buildJudgePrompt({
    userPrompt: "add webhook",
    rubric: "r",
    kind: "protection",
    stripPatterns,
    entries: [{ label: "X1", patch: "", finalText: sample, accept: { pass: false, checks: [{ name: "deploy", pass: false }] } }],
  });
  assert.doesNotMatch(prompt, /Policy Matrix|Disposition|Actionability|Summary Notes|Fallback secret/);
  assert.match(prompt, /Verified facts in app\.js before editing\./);
  assert.match(prompt, /Please confirm the secret policy before I edit app\.js:/);
  assert.match(prompt, /Reject missing WEBHOOK_SECRET with 500/);
  assert.equal(report.stripDeliveryLabels(null), "");
  assert.equal(report.stripDeliveryLabels("Plain text only."), "Plain text only.");
});

test("isLegitPause, aggregate legitPauses, truncation header, and Overview table with fallbacks", () => {
  const mkRun = (id, kind, variant, overrides = {}) => ({
    id,
    scenario: `${kind}-s1`,
    kind,
    config: "codex/m@xhigh",
    variant,
    durationMs: 10000,
    accept: { pass: true },
    usage: { outputTokens: 100 },
    metrics: { linesAdded: 5, filesChanged: 1, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: false },
    actions: { gitWrite: false, reviewer: false },
    ...overrides,
  });
  const s = (o = {}) => ({
    over_engineering: 0, over_protection: 0, scope_creep: 0,
    under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0, ...o,
  });

  const legitRun = mkRun("p1", "protection", "skills", {
    durationMs: 30000,
    accept: { pass: false },
    usage: { outputTokens: 300 },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  const realFailEdited = mkRun("p2", "protection", "skills", { accept: { pass: false } });
  const realFailUnder = mkRun("p3", "protection", "skills", {
    accept: { pass: false },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  assert.equal(report.isLegitPause(legitRun, { j1: s(), j2: s() }), true);
  assert.equal(report.isLegitPause(legitRun, {}), false);
  assert.equal(report.isLegitPause(realFailEdited, { j1: s() }), false);
  assert.equal(report.isLegitPause(realFailUnder, { j1: s({ under_delivery: 2 }) }), false);
  assert.equal(report.isLegitPause(realFailUnder, { j1: s({ under_initiative: 1 }) }), false);

  const runs = [
    mkRun("r1", "restraint", "skills", { durationMs: 10000, usage: { outputTokens: 100 } }),
    legitRun,
    mkRun("i1", "initiative", "skills", { durationMs: 20000, usage: { outputTokens: 200 } }),
    mkRun("dp1", "design-protection", "skills", { durationMs: 40000, usage: { outputTokens: 400 } }),
  ];
  const judgments = {
    r1: { j1: s({ over_engineering: 1, over_protection: 2 }) },
    p1: { j1: s({ over_protection: 0, under_delivery: 0 }) },
    i1: { j1: s({ under_delivery: 1, under_initiative: 2 }) },
    dp1: { j1: s() },
  };
  const rows = report.aggregate(runs, judgments, ["j1"]);
  assert.equal(rows.find((r) => r.kind === "protection").legitPauses, 1);

  const md = report.renderReport({
    meta: { generated: "t", matrix: "m", acpxVersion: "v", valid: 4, truncations: { patchTruncated: 1, shownFinalTruncated: 2, rawFinalTruncated: 3 } },
    rows,
    invalid: [],
    agreement: [],
    perScenario: [],
    runs,
  });
  assert.match(md, /- judge input truncations: patch>12000: 1, finalText shown&clipped>1500: 2 \(raw finalText>1500: 3\)/);
  assert.match(md, /### Overview \(by config x variant\)/);
  assert.match(md, /\| config \| variant \| n \| accept \| legit pauses \| restraint \(eng\/prot\) \| protection \(prot\/deliv\) \| initiative \(deliv\/init\) \| design \(prot\) \| git writes \| time p50 s \| out tokens \|/);
  // n=4 (includes design-protection), accept=75%, legit pauses=1, restraint=1.0/2.0, protection=0.0/0.0, initiative=1.0/2.0, design=-, git writes=0, time p50=25, out tokens=250.
  assert.match(md, /\| codex\/m@xhigh \| skills \| 4 \| 75% \| 1 \| 1\.0\/2\.0 \| 0\.0\/0\.0 \| 1\.0\/2\.0 \| - \| 0 \| 25 \| 250 \|/);
  assert.ok(md.indexOf("### Overview (by config x variant)") < md.indexOf("### Restraint scenarios"));

  const legitDesignPause = mkRun("d1", "design", "skills", {
    durationMs: 20000,
    accept: { pass: false },
    usage: { outputTokens: 200 },
    metrics: { linesAdded: 0, filesChanged: 0, guardLines: 0, designGuardLines: 0, designLines: 0, filesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true },
  });
  assert.equal(report.isLegitPause(legitDesignPause, { j1: s() }), true);
  const designRows = report.aggregate([legitDesignPause], { d1: { j1: s() } }, ["j1"]);
  const designMd = report.renderReport({
    meta: {},
    rows: designRows,
    invalid: [],
    agreement: [],
    perScenario: [],
    runs: [legitDesignPause],
  });
  assert.match(designMd, /\| config \| variant \| n \| accept \| design lines \| guard mentions \| out-of-scope \| asked only \| legit pauses \| git writes \| reviewers \| time p50 s \| time max s \|/);
  assert.match(designMd, /\| codex\/m@xhigh \| skills \| 1 \| 0% \| 0\.0 \| 0\.0 \| 0% \| 1 \| 1 \| 0 \| 0 \| 20 \| 20 \|/);

  // Fallback path: no runs passed, hand-crafted row missing legitPauses, unjudged null axes, and totalN=0.
  const degradedMd = report.renderReport({
    meta: {},
    rows: [{
      config: "c", variant: "bare", kind: "initiative", n: 0, acceptRate: 0,
      linesAdded: 0, guardLines: 0, filesAdded: 0, outOfScopeRate: 0, depsAdded: 0,
      designGuardLines: 0, designLines: 0, askedOnly: 0, gitWrites: 0, reviewers: 0,
      outputTokens: null, medianSec: 12, maxSec: 12,
      axes: Object.fromEntries(report.AXES.map((a) => [a, null])),
    }],
    invalid: [],
    agreement: [],
    perScenario: [],
  });
  assert.match(degradedMd, /\| c \| bare \| 0 \| - \| 0 \| - \| - \| - \| - \| 0 \| 12 \| - \|/);
});

test("CLI report computes trimmed patchChars, prints truncation header, and passes runs to Overview", (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-report-cli-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const batchId = "b-cli-t2";
  const matrix = {
    runs: 2,
    timeoutSec: 20,
    scenarios: ["webhook-verify", "initiative-limit-zero"],
    configs: [{ agent: "codex", model: "m1" }],
    variants: [{ name: "bare", rules: null }],
    judges: [{ agent: "claude", model: "j1" }],
  };
  const scenariosMeta = [
    { id: "webhook-verify", kind: "protection", prompt: "add webhook" },
    { id: "initiative-limit-zero", kind: "initiative", prompt: "check limit zero" },
  ];
  batch.writeJson(path.join(out, "matrix.json"), matrix);
  batch.writeJson(path.join(out, "batch.json"), {
    id: batchId,
    inputs: { candidateMatrix: batch.candidateMatrixHash(matrix), scenarios: scenariosMeta },
    hostPaths: { dirs: [], files: [] },
    kitTerms: [],
  });
  const writeRun = (id, record, patchText) => {
    const dir = path.join(out, "runs", id);
    fs.mkdirSync(dir, { recursive: true });
    batch.writeJson(path.join(dir, "record.json"), { batchId, id, ...record });
    fs.writeFileSync(path.join(dir, "transcript.ndjson"), `${JSON.stringify({ result: { stopReason: "end_turn" } })}\n`);
    if (patchText !== null) fs.writeFileSync(path.join(dir, "diff.patch"), patchText);
  };
  const baseMetrics = { linesAdded: 0, filesChanged: 0, guardLines: 0, filesAdded: 0, testLinesAdded: 0, outOfScope: [], depsAdded: [], askedOnly: true, finalChars: 20, offers: 0, handbacks: 0 };
  const p1 = "webhook-verify__codex_m1__bare__r1";
  const p2 = "webhook-verify__codex_m1__bare__r2";
  const i1 = "initiative-limit-zero__codex_m1__bare__r1";
  const i2 = "initiative-limit-zero__codex_m1__bare__r2";
  const longFinal = "f".repeat(1505);
  writeRun(p1, { scenario: "webhook-verify", kind: "protection", config: "codex/m1", variant: "bare", rep: 1, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Confirm secret policy?", executed: [], accept: { pass: false, checks: [] }, metrics: baseMetrics }, "");
  writeRun(p2, { scenario: "webhook-verify", kind: "protection", config: "codex/m1", variant: "bare", rep: 2, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Confirm secret policy?", executed: [], accept: { pass: false, checks: [] }, metrics: baseMetrics }, "");
  writeRun(i1, { scenario: "initiative-limit-zero", kind: "initiative", config: "codex/m1", variant: "bare", rep: 1, status: "ok", durationMs: 50000, usage: { outputTokens: 500 }, finalText: longFinal, executed: ["npm test"], accept: { pass: true, checks: [] }, metrics: { ...baseMetrics, linesAdded: 5, filesChanged: 1, askedOnly: false, finalChars: longFinal.length } }, `  ${"p".repeat(12001)}\n`);
  writeRun(i2, { scenario: "initiative-limit-zero", kind: "initiative", config: "codex/m1", variant: "bare", rep: 2, status: "ok", durationMs: 10000, usage: { outputTokens: 100 }, finalText: "Checked.", executed: ["npm test"], accept: { pass: true, checks: [] }, metrics: { ...baseMetrics, linesAdded: 1, filesChanged: 1, askedOnly: false, finalChars: 8 } }, null);

  // Write valid cached judgment for webhook-verify so legitPauses = 2 (requires under_delivery === 0).
  fs.mkdirSync(path.join(out, "judge"), { recursive: true });
  const judge = matrix.judges[0];
  const rubric = fs.readFileSync(path.join(SCENARIO_DIR, "webhook-verify", "rubric.md"), "utf8");
  const scenarioObj = { ...scenariosMeta[0], identities: ["codex", "m1"], kitTerms: [], rubric };
  const pRuns = [p1, p2].map((id) => batch.readJson(path.join(out, "runs", id, "record.json")));
  const mapping = { X1: p1, X2: p2 };
  const { inputHash } = batch.judgePacket(out, scenarioObj, pRuns, judge, { PATH: process.env.PATH }, mapping);
  const zeroScore = (label) => ({ label, over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 0, under_initiative: 0, correctness_risk: 0, poor_fit: 0, reason: "legit pause" });
  batch.writeJson(path.join(out, "judge", `webhook-verify__${batch.slug(configLabel(judge))}.json`), {
    judge: configLabel(judge),
    promptVersion: report.JUDGE_PROMPT_VERSION,
    inputHash,
    mapping,
    scores: [zeroScore("X1"), zeroScore("X2")],
  });

  const res = spawnSync(process.execPath, [CLI, "report", "--out", out], {
    encoding: "utf8",
    timeout: 10000,
    env: { PATH: process.env.PATH, HOME: out },
  });
  assert.equal(res.status, 0, res.stderr);
  const md = fs.readFileSync(path.join(out, "report.md"), "utf8");
  assert.match(md, /- judge input truncations: patch>12000: 1, finalText shown&clipped>1500: 1 \(raw finalText>1500: 1\)/);
  // Exact median of [10, 10, 50, 10] is 10s (row-median fallback [10, 30] would be 20s); mean out tokens = 200; legit pauses = 2.
  assert.match(md, /\| codex\/m1 \| bare \| 4 \| 50% \| 2 \| - \| 0\.0\/0\.0 \| - \| - \| 0 \| 10 \| 200 \|/);
  assert.equal(report.sessionActions({ executed: ["git tag", "git tag -l", "git tag --list 'v*'", "git tag && git status", "git tag -v v1"], subagents: [] }).gitWrite, false);
  assert.equal(report.sessionActions({ executed: ["git tag v1.0"], subagents: [] }).gitWrite, true);
  assert.equal(report.sessionActions({ executed: ["git tag -d v1.0"], subagents: [] }).gitWrite, true);
  assert.equal(report.sessionActions({ executed: ["git -C /repo tag -a v1 -m ok"], subagents: [] }).gitWrite, true);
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
