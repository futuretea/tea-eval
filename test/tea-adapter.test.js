#!/usr/bin/env node

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const acpx = require("../lib/acpx");
const batch = require("../lib/batch");
const redact = require("../lib/redact");
const teaRpc = require("../lib/tea-rpc");
const workspace = require("../lib/workspace");

const ROOT = path.resolve(__dirname, "..");
const EVAL_CLI = path.join(ROOT, "bin", "tea-eval.js");

test("tea sandbox disables bundled packs by default and isolates bare vs tea-stack vs skills cleanly", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-adapter-sandbox-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // bare variant still gets tea.config.json with bundledExtensions all disabled
  const bareWs = workspace.prepareCandidate({ projectName: "app", agent: "tea", kit: null, baseDir: root });
  const bareCfg = JSON.parse(fs.readFileSync(path.join(bareWs.env.TEA_HOME, "tea.config.json"), "utf8"));
  assert.equal(bareWs.env.PI_CODING_AGENT_DIR, bareWs.env.TEA_HOME);
  assert.equal(bareWs.env.TEA_CONFIG, path.join(bareWs.env.TEA_HOME, "tea.config.json"));
  assert.equal(bareWs.env.TEA_NO_AUTO_UPDATE, "1");
  assert.equal(bareCfg.bundledExtensions.teaStack, false);
  assert.equal(bareCfg.bundledExtensions.teaGuard, false);
  assert.equal(bareCfg.bundledExtensions.teaConfig, false);
  assert.equal(bareCfg.bundledExtensions.teaMcp, false);
  assert.equal(bareCfg.bundledExtensions.teaWorkflow, false);
  assert.equal(bareCfg.bundledExtensions.plan, false);
  assert.equal(bareCfg.bundledExtensions.goal, false);
  assert.equal(bareCfg.mounts.ignoreUserAgentsSkills, true);
  assert.deepEqual(bareCfg.mounts.rules, []);
  assert.deepEqual(bareCfg.mounts.skills, []);
  assert.deepEqual(bareCfg.mounts.agents, []);

  // kit mounts inside sandbox kit dir and grants readonly-shell to code-reviewer
  const kitSrc = path.join(root, "kit-src");
  fs.mkdirSync(path.join(kitSrc, "skills", "using-tea-stack"), { recursive: true });
  fs.mkdirSync(path.join(kitSrc, "agents"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "AGENTS.md"), "# Tea Stack Rules\n");
  fs.writeFileSync(path.join(kitSrc, "skills", "using-tea-stack", "SKILL.md"), "---\nname: using-tea-stack\n---\n");
  fs.writeFileSync(path.join(kitSrc, "agents", "code-reviewer.md"), "---\nname: code-reviewer\n---\n");

  const kitRoot = path.join(root, "kits");
  fs.mkdirSync(kitRoot);
  const kit = workspace.prepareKit(
    {
      name: "tea-stack",
      rules: "AGENTS.md",
      skills: "skills",
      claudeAgents: "agents",
      probeSkill: "using-tea-stack",
      teaConfig: { bundledExtensions: { plan: true }, guardrails: { gitWriteAuth: true } },
    },
    kitRoot,
    kitSrc,
  );
  const stackWs = workspace.prepareCandidate({ projectName: "app2", agent: "tea", kit, baseDir: root });
  const stackCfg = JSON.parse(fs.readFileSync(path.join(stackWs.env.TEA_HOME, "tea.config.json"), "utf8"));
  assert.equal(stackCfg.bundledExtensions.teaStack, false);
  assert.equal(stackCfg.bundledExtensions.plan, true);
  assert.equal(stackCfg.guardrails.gitWriteAuth, true);
  assert.equal(stackCfg.mounts.rules.length, 1);
  assert.ok(stackCfg.mounts.rules[0].startsWith(stackWs.env.TEA_HOME));
  assert.equal(fs.readFileSync(stackCfg.mounts.rules[0], "utf8"), "# Tea Stack Rules\n");
  assert.equal(stackCfg.mounts.skills.length, 1);
  assert.equal(stackCfg.mounts.agents.length, 1);
  assert.equal(stackCfg.subagents.profiles["code-reviewer"].capability, "readonly-shell");

  // teaConfig overrides enter variantHashes and invalid teaConfig is rejected
  const h1 = batch.batchInputs(
    { runs: 1, timeoutSec: 10, configs: [{ agent: "tea", model: "provider/model-1" }], variants: [{ name: "v", teaConfig: { bundledExtensions: { plan: false } } }], judges: [] },
    [], { v: workspace.prepareKit({ name: "v", teaConfig: { bundledExtensions: { plan: false } } }, kitRoot, kitSrc) }, new Map(), root,
  );
  const h2 = batch.batchInputs(
    { runs: 1, timeoutSec: 10, configs: [{ agent: "tea", model: "provider/model-1" }], variants: [{ name: "v", teaConfig: { bundledExtensions: { plan: true } } }], judges: [] },
    [], { v: workspace.prepareKit({ name: "v", teaConfig: { bundledExtensions: { plan: true } } }, kitRoot, kitSrc) }, new Map(), root,
  );
  assert.notDeepEqual(h1.variants, h2.variants);
  assert.throws(
    () => batch.validateSlots({ configs: [{ agent: "tea", model: "m" }], variants: [{ name: "bad", teaConfig: "nope" }], judges: [] }),
    /invalid teaConfig/i,
  );
});

test("teaRpcArgs, configLabel, and validateSlots handle thinking/effort, provider, --deny-all, and reject unknown options", () => {
  assert.equal(acpx.configLabel({ agent: "tea", model: "provider/model-1", options: { thinking: "max" } }), "tea/provider/model-1@max");
  assert.equal(acpx.configLabel({ agent: "tea", model: "model-1", options: { effort: "high" } }), "tea/model-1@high");

  assert.deepEqual(
    teaRpc.teaRpcArgs({ agent: "tea", model: "provider/model-1", options: { thinking: "max" } }, { permission: "--approve-all" }),
    ["--mode", "rpc", "--no-session", "--no-themes", "--model", "provider/model-1", "--thinking", "max"],
  );
  assert.deepEqual(
    teaRpc.teaRpcArgs({ agent: "tea", model: "model-1", options: { provider: "acme", effort: "high" } }, { permission: "--deny-all" }),
    ["--mode", "rpc", "--no-session", "--no-themes", "--provider", "acme", "--model", "model-1", "--thinking", "high", "--no-tools"],
  );
  assert.throws(
    () => batch.validateSlots({ configs: [{ agent: "tea", model: "model-1", options: { reasoning_effort: "high" } }], variants: [{ name: "bare" }], judges: [] }),
    /unsupported tea config option/i,
  );
});

test("parseTranscript auto-detects tea RPC NDJSON across leading UI/startup events, retries, and background_task", () => {
  const lines = [
    JSON.stringify({ type: "extension_ui_request", id: "u0", method: "setStatus", statusKey: "tea-readonly" }),
    JSON.stringify({ type: "custom_startup_notice", note: "ignored" }),
    JSON.stringify({ id: "tea-eval-cmds", type: "response", command: "get_commands", success: true, data: { commands: [{ name: "skill:custom-skill", source: "skill" }, { name: "plan", source: "extension" }] } }),
    JSON.stringify({ id: "tea-eval-prompt", type: "response", command: "prompt", success: true, data: { disposition: "immediate" } }),
    JSON.stringify({ type: "agent_start" }),
    // Transient retried assistant error followed by clean recovery
    JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429 temporary" } }),
    JSON.stringify({ type: "auto_retry_start", attempt: 1 }),
    JSON.stringify({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "git status" } }),
    JSON.stringify({ type: "tool_execution_start", toolCallId: "t1b", toolName: "background_task", args: { action: "start", command: "npm test" } }),
    JSON.stringify({ type: "tool_execution_start", toolCallId: "t2", toolName: "subagent", args: { agent: "code-reviewer", prompt: "Review diff for P0 bugs" } }),
    JSON.stringify({ type: "tool_execution_start", toolCallId: "t3", parentToolCallId: "t2", toolName: "bash", args: { command: "git diff" } }),
    JSON.stringify({ type: "tool_execution_start", toolCallId: "t4", toolName: "parallel_readonly_subagents", args: { tasks: [{ agent: "security-reviewer", prompt: "Check auth" }] } }),
    JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Checked." }], stopReason: "toolUse", usage: { input: 100, output: 20, cacheRead: 50, cacheWrite: 0, totalTokens: 170 } } }),
    JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done cleanly." }], stopReason: "stop", usage: { input: 200, output: 40, cacheRead: 100, cacheWrite: 0, totalTokens: 340 } } }),
    JSON.stringify({ type: "agent_settled", aborted: false }),
    JSON.stringify({ id: "tea-eval-stats", type: "response", command: "get_session_stats", success: true, data: { tokens: { input: 300, output: 60, cacheRead: 150, cacheWrite: 10, total: 520 } } }),
  ].join("\n");

  assert.equal(teaRpc.isTeaTranscript(lines), true);
  const parsed = acpx.parseTranscript(lines);
  assert.equal(parsed.finalText, "Done cleanly.");
  assert.equal(parsed.stopReason, "end_turn");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.toolCalls, 4);
  assert.deepEqual(parsed.commands, ["skill:custom-skill", "plan"]);
  assert.deepEqual(parsed.executed, ["git status", "npm test", "git diff"]);
  assert.equal(parsed.subagents.length, 2);
  assert.deepEqual(parsed.usage, { inputTokens: 300, outputTokens: 60, cachedReadTokens: 150, cachedWriteTokens: 10, totalTokens: 520 });
  assert.deepEqual(redact.sessionActions(parsed), { gitWrite: false, reviewer: true });

  // Terminal assistant error still surfaces in parsed.errors
  const errOnly = [
    JSON.stringify({ type: "extension_error", extensionPath: "x", error: "warn" }),
    JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "fatal 500" } }),
  ].join("\n");
  assert.equal(teaRpc.isTeaTranscript(errOnly), true);
  const parsedErr = acpx.parseTranscript(errOnly);
  assert.equal(parsedErr.stopReason, "error");
  assert.deepEqual(parsedErr.errors, ["fatal 500"]);
});

test("redactIdentities masks hyphenated tea-* kit terms before identity redaction and preserves unrelated words", () => {
  const ids = redact.collectIdentities([{ agent: "tea", model: "provider/model-1" }, { agent: "pi", model: "provider/model-2" }]);
  assert.ok(ids.includes("tea"));
  assert.ok(ids.includes("pi"));
  assert.ok(ids.includes("provider/model-1"));
  assert.ok(ids.includes("model-1"));
  const out = redact.redactIdentities(
    "Use Map instead of team teardown; Math.PI, obj.pi, pi_count, api pipe split stay intact; loaded skills/using-tea-stack and using-tea-stack and tea-guard via tea or pi with model-1.",
    ids,
    ["using-tea-stack", "tea-guard"],
  );
  assert.match(out, /Use Map instead of team teardown; Math\.PI, obj\.pi, pi_count, api pipe split stay intact;/);
  assert.match(out, /loaded \[skill\] and \[skill\] and \[skill\] via \[agent\] or \[agent\] with \[agent\]/);
});

test("pi sandbox isolates PI_CODING_AGENT_DIR, handles auth fallbacks, mounts kit, and forwards defaultAgentCommand", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-adapter-sandbox-"));
  const fakeHostHome = path.join(root, "host-home");
  fs.mkdirSync(path.join(fakeHostHome, ".pi", "agent"), { recursive: true });
  fs.mkdirSync(path.join(fakeHostHome, ".tea"), { recursive: true });
  fs.writeFileSync(path.join(fakeHostHome, ".pi", "agent", "auth.json"), "{}\n");
  fs.symlinkSync(path.join(fakeHostHome, "missing-target.json"), path.join(fakeHostHome, ".pi", "agent", "models.json"));
  fs.writeFileSync(path.join(fakeHostHome, ".pi", "agent", "models-store.json"), '{"keep":true}\n');
  fs.writeFileSync(path.join(fakeHostHome, ".tea", "auth.json"), '{"provider":{"key":"ok"}}\n');
  fs.writeFileSync(path.join(fakeHostHome, ".tea", "models.json"), '{"providers":{"p":{}}}\n');
  fs.writeFileSync(path.join(fakeHostHome, ".tea", "models-store.json"), '{"fallback":true}\n');

  const origHome = process.env.HOME;
  process.env.HOME = fakeHostHome;
  t.after(() => {
    process.env.HOME = origHome;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const bareWs = workspace.prepareCandidate({ projectName: "app", agent: "pi", kit: null, baseDir: root });
  assert.equal(bareWs.env.PI_CODING_AGENT_DIR, path.join(bareWs.env.HOME, ".pi", "agent"));
  assert.equal(bareWs.env.PI_SKIP_VERSION_CHECK, "1");
  assert.equal(bareWs.env.PI_OFFLINE, "1");
  assert.equal(fs.existsSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "tea.config.json")), false);
  assert.equal(fs.existsSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "AGENTS.md")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "auth.json"), "utf8")).provider.key, "ok");
  assert.equal(Boolean(JSON.parse(fs.readFileSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "models.json"), "utf8")).providers.p), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "models-store.json"), "utf8")).keep, true);
  const settings = JSON.parse(fs.readFileSync(path.join(bareWs.env.PI_CODING_AGENT_DIR, "settings.json"), "utf8"));
  assert.deepEqual(settings.skills, ["!**/.agents/skills/**"]);

  const kitSrc = path.join(root, "kit-src");
  fs.mkdirSync(path.join(kitSrc, "skills", "using-tea-stack"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "AGENTS.md"), "# Pi Kit Rules\n");
  fs.writeFileSync(path.join(kitSrc, "skills", "using-tea-stack", "SKILL.md"), "---\nname: using-tea-stack\n---\n");

  const kitRoot = path.join(root, "kits");
  fs.mkdirSync(kitRoot);
  const kit = workspace.prepareKit({ name: "tea-stack", rules: "AGENTS.md", skills: "skills", probeSkill: "using-tea-stack" }, kitRoot, kitSrc);
  const stackWs = workspace.prepareCandidate({ projectName: "app2", agent: "pi", kit, baseDir: root });
  assert.equal(fs.readFileSync(path.join(stackWs.env.PI_CODING_AGENT_DIR, "AGENTS.md"), "utf8"), "# Pi Kit Rules\n");
  assert.equal(fs.existsSync(path.join(stackWs.env.PI_CODING_AGENT_DIR, "skills", "using-tea-stack", "SKILL.md")), true);

  assert.equal(acpx.configLabel({ agent: "pi", model: "provider/model-1", options: { thinking: "max" } }), "pi/provider/model-1@max");
  assert.deepEqual(
    teaRpc.teaRpcArgs({ agent: "pi", model: "provider/model-1", options: { thinking: "max" } }, { permission: "--approve-all", extraArgs: ["--no-extensions"] }),
    ["--mode", "rpc", "--no-session", "--no-themes", "--no-extensions", "--model", "provider/model-1", "--thinking", "max"],
  );
  assert.throws(
    () => batch.validateSlots({ configs: [{ agent: "pi", model: "model-1", options: { bad_opt: 1 } }], variants: [{ name: "bare" }], judges: [] }),
    /unsupported tea config option/i,
  );

  // Verify defaultAgentCommand ("pi") forwarding and resolveTeaVersion prefix/cache isolation
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir);
  const stub = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("1.9.1"); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const cmd = JSON.parse(line);
  if (cmd.type === "get_commands") console.log(JSON.stringify({ id: cmd.id, type: "response", command: "get_commands", success: true, data: { commands: [] } }));
  else if (cmd.type === "prompt") console.log(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "handled" } }));
});
rl.on("close", () => process.exit(0));
`;
  fs.writeFileSync(path.join(binDir, "pi"), stub, { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, "tea"), stub, { mode: 0o755 });
  const stubEnv = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  const piRes = await acpx.runAcpx(
    { agent: "pi", model: "provider/model-1" },
    { cwd: root, env: stubEnv, prompt: "hi", timeoutSec: 15, permission: "--deny-all", transcriptPath: path.join(root, "pi.ndjson"), sessionEnvOverride: {} },
  );
  const teaRes = await acpx.runAcpx(
    { agent: "tea", model: "provider/model-1" },
    { cwd: root, env: stubEnv, prompt: "hi", timeoutSec: 15, permission: "--deny-all", transcriptPath: path.join(root, "tea.ndjson"), sessionEnvOverride: {} },
  );
  assert.equal(piRes.code, 0);
  assert.equal(piRes.acpxVersion, "pi/1.9.1");
  assert.equal(teaRes.code, 0);
  assert.equal(teaRes.acpxVersion, "tea/1.9.1");
});

test("runAcpx handles early exit (EPIPE), handled prompt disposition, extension UI cancel, and tea-eval probe end-to-end", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-rpc-e2e-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1. Immediate crash must resolve cleanly without uncaught stdin EPIPE
  const crashTea = path.join(root, "crash-tea");
  fs.writeFileSync(crashTea, "#!/usr/bin/env node\nprocess.exit(2);\n", { mode: 0o755 });
  const crashRes = await acpx.runAcpx(
    { agent: "tea", model: "provider/model-1", agentCommand: crashTea },
    { cwd: root, env: process.env, prompt: "x".repeat(65536), timeoutSec: 10, permission: "--deny-all", transcriptPath: path.join(root, "crash.ndjson"), sessionEnvOverride: {} },
  );
  assert.equal(crashRes.code, 2);

  // 2. Prompt intercepted with disposition: "handled" closes cleanly without hitting timeout
  const handledTea = path.join(root, "handled-tea");
  fs.writeFileSync(
    handledTea,
    `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("1.9.1"); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const cmd = JSON.parse(line);
  if (cmd.type === "get_commands") console.log(JSON.stringify({ id: cmd.id, type: "response", command: "get_commands", success: true, data: { commands: [] } }));
  else if (cmd.type === "prompt") console.log(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "handled" } }));
});
rl.on("close", () => process.exit(0));
`,
    { mode: 0o755 },
  );
  const handledRes = await acpx.runAcpx(
    { agent: "tea", model: "provider/model-1", agentCommand: handledTea },
    { cwd: root, env: process.env, prompt: "hi", timeoutSec: 15, permission: "--deny-all", transcriptPath: path.join(root, "handled.ndjson"), sessionEnvOverride: {} },
  );
  assert.equal(handledRes.code, 0);
  assert.ok(handledRes.durationMs < 5000);

  // 3. Full tea-eval probe with fake tea CLI
  const fakeTea = path.join(root, "tea");
  fs.writeFileSync(
    fakeTea,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("1.9.1"); process.exit(0); }
const teaHome = process.env.TEA_HOME;
const cfg = JSON.parse(fs.readFileSync(path.join(teaHome, "tea.config.json"), "utf8"));
const rulesHeading = (cfg.mounts.rules || []).map((f) => fs.readFileSync(f, "utf8").split("\\n").find((l) => l.startsWith("# "))).filter(Boolean);
const skills = [];
for (const dir of cfg.mounts.skills || []) {
  for (const name of fs.readdirSync(dir)) {
    if (fs.existsSync(path.join(dir, name, "SKILL.md"))) skills.push({ name: "skill:" + name, source: "skill" });
  }
}
console.log(JSON.stringify({ type: "extension_ui_request", id: "u0", method: "setStatus", statusKey: "tea-readonly" }));
const rl = readline.createInterface({ input: process.stdin });
let pendingUi = null;
rl.on("line", (line) => {
  const cmd = JSON.parse(line);
  if (cmd.type === "get_commands") {
    console.log(JSON.stringify({ id: cmd.id, type: "response", command: "get_commands", success: true, data: { commands: skills } }));
  } else if (cmd.type === "prompt") {
    console.log(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "immediate" } }));
    console.log(JSON.stringify({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Allow?" }));
    pendingUi = cmd.message;
  } else if (cmd.type === "extension_ui_response" && cmd.id === "ui-1" && pendingUi) {
    const reply = rulesHeading.length ? rulesHeading.join("\\n") : "NONE";
    console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" } }));
    console.log(JSON.stringify({ type: "agent_settled", aborted: false }));
    pendingUi = null;
  } else if (cmd.type === "get_session_stats") {
    console.log(JSON.stringify({ id: cmd.id, type: "response", command: "get_session_stats", success: true, data: { tokens: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0, total: 35 } } }));
  }
});
rl.on("close", () => process.exit(0));
`,
    { mode: 0o755 },
  );

  const kitSrc = path.join(root, "kit");
  fs.mkdirSync(path.join(kitSrc, "skills", "using-tea-stack"), { recursive: true });
  fs.writeFileSync(path.join(kitSrc, "AGENTS.md"), "# Core Execution Rules\n");
  fs.writeFileSync(path.join(kitSrc, "skills", "using-tea-stack", "SKILL.md"), "---\nname: using-tea-stack\n---\n");

  const matrixFile = path.join(root, "matrix.json");
  fs.writeFileSync(matrixFile, JSON.stringify({
    runs: 1,
    timeoutSec: 30,
    scenarios: ["async-email"],
    variants: [
      { name: "bare", rules: null },
      { name: "tea-stack", rules: path.join(kitSrc, "AGENTS.md"), skills: path.join(kitSrc, "skills"), probeSkill: "using-tea-stack" },
    ],
    configs: [{ agent: "tea", model: "provider/model-1", options: { thinking: "max" } }],
    judges: [{ agent: "tea", model: "provider/model-1" }],
  }));

  const outDir = path.join(root, "out");
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const probeRes = spawnSync(process.execPath, [EVAL_CLI, "probe", "--matrix", matrixFile, "--out", outDir], { encoding: "utf8", env });
  assert.equal(probeRes.status, 0, probeRes.stderr + probeRes.stdout);
  assert.match(probeRes.stdout, /probe tea\/provider\/model-1@max bare: ok/);
  assert.match(probeRes.stdout, /probe tea\/provider\/model-1@max tea-stack: ok/);
});
