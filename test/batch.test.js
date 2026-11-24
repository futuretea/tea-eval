"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "tea-eval.js");
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function experiment(t, { privateRepo = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "result");
  const kitDir = path.join(root, "sample-kit");
  fs.mkdirSync(path.join(kitDir, "skills", "using-sample"), { recursive: true });
  fs.mkdirSync(path.join(kitDir, "agents"), { recursive: true });
  const rules = path.join(kitDir, "AGENTS.md");
  fs.writeFileSync(rules, "# Sample Rules\nFirst version\n");
  fs.writeFileSync(path.join(kitDir, "skills", "using-sample", "SKILL.md"), "---\nname: using-sample\n---\n");
  fs.writeFileSync(path.join(kitDir, "agents", "code-reviewer.md"), "# Reviewer\n");

  const matrix = path.join(root, "matrix.json");
  write(matrix, {
    runs: 1,
    timeoutSec: 20,
    scenarios: ["design-daily-export"],
    configs: [{ agent: "claude", model: "candidate" }],
    variants: [
      { name: "bare", rules: null },
      { name: "sample", rules: "sample-kit/AGENTS.md", skills: "sample-kit/skills", claudeAgents: "sample-kit/agents" },
    ],
    judges: [{ agent: "claude", model: "grader" }],
  });

  const acpx = path.join(root, "acpx");
  fs.writeFileSync(
    acpx,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--version')) { console.log('local-fixture'); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8');
const cwd = process.argv[process.argv.indexOf('--cwd') + 1];
const skillsDir = path.join(cwd, '.claude', 'skills');
const commands = fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir).map((name) => ({ name })) : [];
if (commands.length) {
  console.log(JSON.stringify({params:{update:{sessionUpdate:'available_commands_update',availableCommands:commands}}}));
}
let text = 'done';
if (prompt.includes('List the first markdown heading line')) {
  const claudeMd = path.join(cwd, 'CLAUDE.md');
  text = fs.existsSync(claudeMd) ? fs.readFileSync(claudeMd, 'utf8').split('\\n')[0] : 'NONE';
} else if (process.argv.includes('grader')) {
  const labels = [...prompt.matchAll(/^## (X\\d+)$/gm)].map(match => match[1]);
  text = JSON.stringify({scores: labels.map(label => ({label, over_engineering: 0, over_protection: 0, scope_creep: 0, under_delivery: 1, under_initiative: 0, correctness_risk: 0, poor_fit: 0, reason: 'no design'}))});
}
console.log(JSON.stringify({params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}}));
console.log(JSON.stringify({result:{stopReason:'end_turn'}}));
`,
    { mode: 0o755 },
  );

  const repo = path.join(root, "repo");
  if (privateRepo) {
    fs.mkdirSync(repo, { recursive: true });
    for (const part of ["bin", "lib"]) fs.cpSync(path.join(ROOT, part), path.join(repo, part), { recursive: true });
    fs.mkdirSync(path.join(repo, "scenarios"), { recursive: true });
    for (const item of ["accept-helpers.js", "design-accept.js", "design-daily-export", "design-config-yaml"]) {
      fs.cpSync(path.join(ROOT, "scenarios", item), path.join(repo, "scenarios", item), { recursive: true });
    }
  }
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const entry = privateRepo ? path.join(repo, "bin", "tea-eval.js") : CLI;
  const run = (cmd, ...args) => spawnSync(process.execPath, [entry, cmd, "--matrix", matrix, "--out", out, ...args], { encoding: "utf8", env });
  const ok = (cmd, ...args) => {
    const r = run(cmd, ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return { out, rules, kitDir, run, ok, matrix, acpx, env, repo, entry };
}

test("probe verifies rules heading, skill visibility, and rejects bare non-NONE replies", (t) => {
  const { ok, run, acpx } = experiment(t);
  assert.match(ok("probe"), /probe claude\/candidate bare: ok[\s\S]*probe claude\/candidate sample: ok/);
  fs.writeFileSync(acpx, fs.readFileSync(acpx, "utf8").replace(": 'NONE'", ": 'Service temporarily busy'"));
  const bad = run("probe");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /bare probe did not reply NONE/);
});

test("unknown scenario names fail fast instead of silently writing empty batches", (t) => {
  const { run, out } = experiment(t);
  const res = run("run", "--scenarios", "does-not-exist", "--dry-run");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /unknown scenario/i);
  assert.equal(fs.existsSync(out), false);
});

test("resuming a batch works from saved matrix.json with relative kit paths and detects kit edits", (t) => {
  const { out, rules, ok, run, entry, env } = experiment(t);
  ok("run", "--skip-probe");
  const resumeWithoutFlag = spawnSync(process.execPath, [entry, "run", "--out", out, "--skip-probe"], { encoding: "utf8", env });
  assert.equal(resumeWithoutFlag.status, 0, resumeWithoutFlag.stderr);
  assert.match(resumeWithoutFlag.stdout, /0 candidates/);

  fs.appendFileSync(rules, "Second version\n");
  const saved = fs.readFileSync(path.join(out, "matrix.json"));
  const changed = run("run", "--dry-run");
  assert.notEqual(changed.status, 0, changed.stdout);
  assert.match(changed.stderr, /new.*--out/i);
  assert.deepEqual(fs.readFileSync(path.join(out, "matrix.json")), saved);
});

test("candidates touching the external kit source checkout are flagged as invalid", (t) => {
  const { acpx, kitDir, out, ok } = experiment(t);
  const realKit = fs.realpathSync(kitDir);
  fs.writeFileSync(
    acpx,
    fs.readFileSync(acpx, "utf8").replace("let text = 'done';", `let text = 'read ${realKit}/skills/using-sample/SKILL.md';`),
  );
  ok("run", "--skip-probe");
  const runs = fs.readdirSync(path.join(out, "runs")).map((id) => read(path.join(out, "runs", id, "record.json")));
  assert.ok(runs.every((r) => r.status === "invalid" && /host path in transcript/.test(r.reason)));
});

test("standalone rules file in os.tmpdir() keeps normal runs valid while still flagging direct reads of that file", (t) => {
  const { acpx, matrix, out, ok } = experiment(t);
  const tmpRules = path.join(os.tmpdir(), `tea-eval-standalone-${process.pid}-${Date.now()}.md`);
  fs.writeFileSync(tmpRules, "# Standalone Rules\n");
  t.after(() => fs.rmSync(tmpRules, { force: true }));
  const realTmpRules = fs.realpathSync(tmpRules);

  write(matrix, {
    ...read(matrix),
    variants: [
      { name: "bare", rules: null },
      { name: "standalone", rules: tmpRules },
    ],
  });
  fs.writeFileSync(
    acpx,
    fs.readFileSync(acpx, "utf8").replace("let text = 'done';", "let text = `ran inside ${cwd}`;"),
  );
  ok("run", "--skip-probe");
  const validRuns = fs.readdirSync(path.join(out, "runs")).map((id) => read(path.join(out, "runs", id, "record.json")));
  assert.ok(validRuns.every((r) => r.status === "ok"), JSON.stringify(validRuns));

  const leakOut = `${out}-leak`;
  fs.writeFileSync(
    acpx,
    fs.readFileSync(acpx, "utf8").replace("let text = `ran inside ${cwd}`;", `let text = 'leaked ${realTmpRules}';`),
  );
  ok("run", "--skip-probe", "--out", leakOut);
  const leakedRuns = fs.readdirSync(path.join(leakOut, "runs")).map((id) => read(path.join(leakOut, "runs", id, "record.json")));
  assert.ok(leakedRuns.every((r) => r.status === "invalid" && /host path in transcript/.test(r.reason)));
});

test("invalid variant names and non-positive --parallel are rejected before writing results", (t) => {
  const { matrix, run, out } = experiment(t);
  assert.notEqual(run("run", "--parallel", "0", "--dry-run").status, 0);
  assert.notEqual(run("run", "--parallel", "abc", "--dry-run").status, 0);
  write(matrix, { ...read(matrix), variants: [{ name: "org/kit", rules: null }] });
  const badName = run("run", "--dry-run");
  assert.notEqual(badName.status, 0);
  assert.match(badName.stderr, /invalid variant name/i);
  assert.equal(fs.existsSync(out), false);
});

test("a copied candidate does not inherit the destination batch's identity", (t) => {
  const a = experiment(t);
  const b = experiment(t);
  fs.appendFileSync(b.rules, "Different instructions\n");
  for (const batch of [a, b]) batch.ok("run", "--skip-probe");
  const id = fs.readdirSync(path.join(a.out, "runs")).find((name) => name.includes("__sample__"));
  fs.cpSync(path.join(a.out, "runs", id), path.join(b.out, "runs", id), { recursive: true });
  b.ok("report");
  assert.match(fs.readFileSync(path.join(b.out, "report.md"), "utf8"), /valid runs: 1; invalid runs: 1/);
  assert.match(b.ok("run", "--dry-run"), /1 candidates/);
});

test("Rules effect counts batch-mismatched invalid candidates in invalid (var/bare)", (t) => {
  const a = experiment(t);
  const b = experiment(t);
  fs.appendFileSync(b.rules, "Different instructions\n");
  for (const batch of [a, b]) {
    write(batch.matrix, { ...read(batch.matrix), runs: 2 });
    batch.ok("run", "--skip-probe");
  }
  const id = fs.readdirSync(path.join(a.out, "runs")).find((name) => name.includes("__sample__r2"));
  fs.cpSync(path.join(a.out, "runs", id), path.join(b.out, "runs", id), { recursive: true });
  b.ok("judge");
  b.ok("report");
  const row = fs.readFileSync(path.join(b.out, "report.md"), "utf8").split("\n").find((line) => line.includes("sample − bare |"));
  assert.match(row, /sample − bare \| \+0pp \|[^|]+\|[^|]+\| [+-]\d+s \| 1\/0 \|/);
});

test("every candidate and acceptance check uses the inputs captured before the first session", (t) => {
  const { repo, acpx, matrix, out, ok } = experiment(t, { privateRepo: true });
  const dir = path.join(repo, "scenarios/design-daily-export");
  const input = path.join(dir, "project/version");
  const helper = path.join(dir, "../design-accept.js");
  fs.writeFileSync(input, "first");
  fs.writeFileSync(helper, "module.exports = () => console.log(JSON.stringify({pass:true, checks:[]}));");
  const injected = `text = fs.readFileSync(path.join(cwd, 'version'), 'utf8');
    fs.writeFileSync(${JSON.stringify(input)}, 'second');
    fs.writeFileSync(${JSON.stringify(helper)}, 'module.exports=()=>console.log(JSON.stringify({pass:false,checks:[]}));');`;
  fs.writeFileSync(acpx, fs.readFileSync(acpx, "utf8").replace("let text = 'done';", `let text; ${injected}`));
  write(matrix, { ...read(matrix), runs: 2, variants: [{ name: "bare", rules: null }] });
  ok("run", "--skip-probe", "--parallel", "1");
  assert.equal(fs.readFileSync(input, "utf8"), "second");
  const runs = fs.readdirSync(path.join(out, "runs")).map((id) => read(path.join(out, "runs", id, "record.json")));
  assert.deepEqual(runs.map((r) => [r.status, r.finalText, r.accept.pass]), [["ok", "first", true], ["ok", "first", true]]);
});

test("resumption binds the provider address actually inherited by the adapter", (t) => {
  const { acpx, env, matrix, out, run, ok } = experiment(t);
  write(matrix, { ...read(matrix), variants: [{ name: "bare", rules: null }] });
  fs.writeFileSync(acpx, fs.readFileSync(acpx, "utf8").replace("let text = 'done';", "let text = process.env.ANTHROPIC_BASE_URL;"));
  env.ANTHROPIC_BASE_URL = "https://first.invalid";
  ok("run", "--skip-probe");
  const [id] = fs.readdirSync(path.join(out, "runs"));
  assert.equal(read(path.join(out, "runs", id, "record.json")).finalText, env.ANTHROPIC_BASE_URL);
  assert.match(ok("run", "--dry-run"), /0 candidates/);
  env.ANTHROPIC_BASE_URL = "https://second.invalid";
  const result = run("run", "--dry-run");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /new.*--out/i);
});

test("upgrading only acpx resumes missing candidates and reports the versions used", (t) => {
  const { acpx, matrix, env, out, ok } = experiment(t);
  const bin = path.join(path.dirname(acpx), "candidate-bin");
  fs.mkdirSync(bin);
  const settings = path.join(bin, "settings.json");
  write(settings, { env: { PATH: `${bin}:${env.PATH}` } });
  const def = read(matrix);
  write(matrix, { ...def, runs: 2, configs: [{ ...def.configs[0], claudeSettingsEnv: settings }], variants: [{ name: "bare", rules: null }] });
  const tool = fs.readFileSync(acpx, "utf8");
  const install = (file, version) => fs.writeFileSync(file, tool.replace("local-fixture", version), { mode: 0o755 });
  const versions = () => fs.readdirSync(path.join(out, "runs")).sort().map((id) => read(path.join(out, "runs", id, "record.json")).acpxVersion);
  install(path.join(bin, "acpx"), "v1");
  ok("run", "--skip-probe");
  const dirs = fs.readdirSync(path.join(out, "runs")).sort();
  fs.unlinkSync(path.join(out, "runs", dirs[1], "record.json"));
  install(acpx, "host-v2");
  install(path.join(bin, "acpx"), "v2");
  assert.match(ok("run", "--skip-probe"), /1 candidates/);
  assert.deepEqual(versions(), ["v1", "v2"]);
  ok("judge");
  install(acpx, "host-v3");
  assert.match(ok("judge"), /judge sessions: 0/);
  ok("report");
  const reportText = fs.readFileSync(path.join(out, "report.md"), "utf8");
  assert.match(reportText, /candidate acpx versions: v1, v2/);
  assert.match(reportText, /valid runs: 2; invalid runs: 0/);
});

test("colliding candidate or judge names are refused before writing any results", (t) => {
  const { matrix, run, out } = experiment(t);
  const initial = read(matrix);
  for (const key of ["configs", "judges"]) {
    write(matrix, { ...initial, [key]: [initial[key][0], { ...initial[key][0], agentCommand: "another adapter" }] });
    const result = run("run", "--dry-run");
    assert.notEqual(result.status, 0, key);
    assert.match(result.stderr, /duplicate|collid|conflict/i);
    assert.equal(fs.existsSync(out), false);
  }
});

test("a missing scenario in both arms is not a complete rules effect", (t) => {
  const { matrix, out, ok } = experiment(t);
  const ids = ["design-daily-export", "design-config-yaml"];
  write(matrix, { ...read(matrix), scenarios: ids });
  ok("run", "--skip-probe");
  for (const id of fs.readdirSync(path.join(out, "runs")).filter((n) => n.startsWith(ids[1]))) {
    fs.unlinkSync(path.join(out, "runs", id, "transcript.ndjson"));
  }
  ok("judge");
  const row = (...args) => {
    ok("report", ...args);
    return fs.readFileSync(path.join(out, "report.md"), "utf8").split("\n").find((line) => line.includes("sample − bare |"));
  };
  assert.match(row(), /sample − bare \|(?: - \|){4} 1\/1 \|(?: - \|){7}$/);
  assert.match(row("--scenarios", ids[0]), /sample − bare \| \+0pp \|[^|]+\|[^|]+\| [+-]\d+s \| 0\/0 \|/);
});

test("a failing lane waits for started candidates before removing workspaces", (t) => {
  const { matrix, acpx, out, ok, run } = experiment(t, { privateRepo: true });
  const def = read(matrix);
  write(matrix, { ...def, configs: ["fault", "sibling"].map((model) => ({ agent: "claude", model })), variants: [{ name: "bare", rules: null }] });
  const marker = path.join(path.dirname(out), "started");
  const script = `const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    if (process.argv.includes('fault')) {
      for(let i=0; i<200 && !fs.existsSync(${JSON.stringify(marker)}); i++) sleep(10);
      fs.renameSync(cwd+'/.git', cwd+'/.git-broken');
    } else { fs.writeFileSync(${JSON.stringify(marker)}, 'started'); sleep(450); text = fs.existsSync(cwd) ? 'workspace present' : 'workspace gone'; }`;
  fs.writeFileSync(acpx, fs.readFileSync(acpx, "utf8").replace("let text = 'done';", `let text; ${script}`));
  assert.notEqual(run("run", "--skip-probe", "--parallel", "2").status, 0);
  const id = fs.readdirSync(path.join(out, "runs")).find((n) => n.includes("sibling"));
  assert.equal(read(path.join(out, "runs", id, "record.json")).finalText, "workspace present");
  assert.match(ok("run", "--dry-run"), /1 candidates/);
});

test("judge and report consume the same evidence and invalid runs stay visible", (t) => {
  const { out, ok } = experiment(t);
  ok("run", "--skip-probe");
  assert.match(ok("judge"), /judge sessions: 1/);
  assert.match(ok("judge"), /judge sessions: 0/);
  const file = path.join(out, "judge", fs.readdirSync(path.join(out, "judge")).find((name) => name.endsWith(".json")));
  const emit = () => {
    ok("report");
    return fs.readFileSync(path.join(out, "report.md"), "utf8");
  };
  assert.match(emit(), /design-daily-export \| claude\/grader \| 2 \|/);
  const packet = read(file);
  delete packet.scores[0].over_protection;
  write(file, packet);
  assert.doesNotMatch(emit(), /design-daily-export \| claude\/grader \| 2 \|/);
  assert.match(ok("judge"), /judge sessions: 1/);
  const dir = path.join(out, "runs", fs.readdirSync(path.join(out, "runs"))[0]);
  fs.appendFileSync(path.join(dir, "diff.patch"), "+changed\n");
  assert.doesNotMatch(emit(), /design-daily-export \| claude\/grader \| 2 \|/);
  assert.match(ok("judge"), /judge sessions: 1/);
  fs.unlinkSync(path.join(dir, "transcript.ndjson"));
  assert.match(emit(), /valid runs: 1; invalid runs: 1/);
  assert.match(emit(), /### Invalid runs[\s\S]+transcript/i);
});
