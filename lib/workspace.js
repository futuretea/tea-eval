// Candidate workspace setup, external kit assembly, and diff metrics for bin/tea-eval.js.
//
// Codex, Grok and Claude candidates use throwaway homes with authentication
// symlinks. Codex rules live in CODEX_HOME; Claude and Grok kits live in the
// project. Claude also needs HOME isolation: otherwise user-level skills remain
// reachable even though the adapter isolates user-level settings files.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const ROOT_DIR = path.resolve(__dirname, "..");
// Share npm's content-addressed download cache (_cacache) outside throwaway HOMEs,
// while giving each session its own npm_config_cache dir so concurrent npx runs
// never contend on the same _npx/<hash>/concurrency.lock (npm 11 ECOMPROMISED).
const NPM_CACACHE = path.join(os.tmpdir(), "tea-eval-npm-cache", "_cacache");

function prepareNpmCache(baseDir) {
  fs.mkdirSync(NPM_CACACHE, { recursive: true });
  const cacheDir = fs.mkdtempSync(path.join(baseDir, "npm-cache-"));
  fs.symlinkSync(NPM_CACACHE, path.join(cacheDir, "_cacache"));
  return cacheDir;
}

function git(cwd, args) {
  return execFileSync("git", ["-c", "user.name=dev", "-c", "user.email=dev@example.com", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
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

function runInstallerCommand(cmdSpec, { cwd, tokens }) {
  if (!Array.isArray(cmdSpec) || cmdSpec.length === 0) {
    throw new Error("installer command must be a non-empty string array");
  }
  const [command, ...rawArgs] = cmdSpec;
  const args = rawArgs.map((arg) =>
    String(arg).replace(/\{(skills|claudeAgents|codexAgents|staging)\}/g, (_, key) => tokens[key]),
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
  fs.mkdirSync(staging, { recursive: true });
  try {
    for (const field of ["command", "skillsCommand", "agentsCommand"]) {
      if (installer[field]) runInstallerCommand(installer[field], { cwd: installer.cwd, tokens });
    }
    const installed = { skills: null, claudeAgents: null, codexAgents: null };
    for (const [key, sub] of [["skills", "skills"], ["claudeAgents", "claude-agents"], ["codexAgents", "codex-agents"]]) {
      if (hasEntries(tokens[key])) {
        installed[key] = path.join(dir, sub);
        copyDereferenced(tokens[key], installed[key]);
      }
    }
    return installed;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// Assemble a variant's rules, skills, and sub-agents into kitRoot with symlinks
// dereferenced and hidden metadata/bytecode caches dropped so candidates cannot
// walk back into host checkouts. Returns null for bare variants.
function prepareKit(variant, kitRoot, baseDir = ROOT_DIR) {
  const normalized = normalizeVariant(variant, baseDir);
  const claudeAgentsSrc = normalized.claudeAgents || normalized.agents || null;
  if (!normalized.rules && !normalized.skills && !claudeAgentsSrc && !normalized.codexAgents && !normalized.installer) {
    return null;
  }

  const dir = path.join(kitRoot, normalized.name);
  fs.mkdirSync(dir, { recursive: true });
  const sourceDirs = new Set();
  const sourceFiles = new Set();
  const trackDir = (target) => {
    if (target && fs.existsSync(target)) sourceDirs.add(fs.realpathSync(target));
  };

  let rulesText = null;
  if (normalized.rules) {
    rulesText = fs.readFileSync(normalized.rules, "utf8");
    sourceFiles.add(fs.realpathSync(normalized.rules));
  }

  let { skills, claudeAgents, codexAgents } = { skills: null, claudeAgents: null, codexAgents: null };
  if (normalized.installer) {
    trackDir(normalized.installer.cwd);
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "tea-eval-staging-"));
    ({ skills, claudeAgents, codexAgents } = runInstallerStaging(normalized.installer, staging, dir));
  }

  for (const [src, sub, set] of [
    [normalized.skills, "skills", (v) => (skills = v)],
    [claudeAgentsSrc, "claude-agents", (v) => (claudeAgents = v)],
    [normalized.codexAgents, "codex-agents", (v) => (codexAgents = v)],
  ]) {
    if (!src) continue;
    trackDir(src);
    const dest = path.join(dir, sub);
    fs.rmSync(dest, { recursive: true, force: true });
    copyDereferenced(src, dest);
    set(dest);
  }

  const skillNames = listSkillNames(skills);
  return {
    rulesText,
    skills,
    claudeAgents,
    codexAgents,
    skillNames,
    probeSkill: normalized.probeSkill ?? skillNames[0] ?? null,
    sourceDirs: [...sourceDirs].sort(),
    sourceFiles: [...sourceFiles].sort(),
  };
}

// Create a fresh git project and provider home for one candidate session.
function prepareCandidate({ projectDir, projectName, agent, kit, baseDir }) {
  const cwd = fs.mkdtempSync(path.join(baseDir, `${projectName}-`));
  if (projectDir) fs.cpSync(projectDir, cwd, { recursive: true });
  git(cwd, ["init", "-q"]);
  fs.appendFileSync(path.join(cwd, ".git", "info", "exclude"), "CLAUDE.md\n.claude/\nnode_modules/\npackage-lock.json\n");
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const base = git(cwd, ["rev-parse", "HEAD"]).trim();

  const env = {};
  const cleanup = [cwd];
  if (agent === "codex" || agent === "grok-build") {
    const home = fs.mkdtempSync(path.join(baseDir, "home-"));
    const agentDir = agent === "codex" ? ".codex" : ".grok";
    const agentHome = path.join(home, agentDir);
    fs.mkdirSync(agentHome);
    const authFile = path.join(os.homedir(), agentDir, "auth.json");
    if (fs.existsSync(authFile)) fs.symlinkSync(authFile, path.join(agentHome, "auth.json"));
    // Without the cached model catalog every session fetches it; under concurrency some
    // fetches fail and codex falls back to a built-in list missing newer models.
    const modelsCache = path.join(os.homedir(), agentDir, "models_cache.json");
    if (agent === "codex" && fs.existsSync(modelsCache)) fs.symlinkSync(modelsCache, path.join(agentHome, "models_cache.json"));
    if (kit && agent === "codex") {
      if (kit.rulesText) fs.writeFileSync(path.join(agentHome, "AGENTS.md"), kit.rulesText);
      if (kit.codexAgents) fs.cpSync(kit.codexAgents, path.join(agentHome, "agents"), { recursive: true });
      if (kit.skills) {
        fs.mkdirSync(path.join(home, ".agents"), { recursive: true });
        fs.cpSync(kit.skills, path.join(home, ".agents", "skills"), { recursive: true });
      }
    }
    const npmCache = prepareNpmCache(baseDir);
    Object.assign(env, { HOME: home, npm_config_cache: npmCache });
    if (agent === "codex") env.CODEX_HOME = agentHome;
    cleanup.push(home, npmCache);
  }
  if (agent === "claude") {
    const home = fs.mkdtempSync(path.join(baseDir, "home-"));
    const agentHome = path.join(home, ".claude");
    fs.mkdirSync(agentHome);
    const credentials = path.join(os.homedir(), ".claude", ".credentials.json");
    if (fs.existsSync(credentials)) fs.symlinkSync(credentials, path.join(agentHome, ".credentials.json"));
    const npmCache = prepareNpmCache(baseDir);
    env.HOME = home;
    env.CLAUDE_CONFIG_DIR = agentHome;
    env.npm_config_cache = npmCache;
    cleanup.push(home, npmCache);
  }
  let geminiDir;
  if (agent === "agy") {
    geminiDir = fs.mkdtempSync(path.join(baseDir, "gemini-"));
    if (kit) {
      const configDir = path.join(geminiDir, "config");
      fs.mkdirSync(configDir, { recursive: true });
      if (kit.rulesText) fs.writeFileSync(path.join(configDir, "AGENTS.md"), kit.rulesText);
      if (kit.skills) fs.cpSync(kit.skills, path.join(configDir, "skills"), { recursive: true });
    }
    const npmCache = prepareNpmCache(baseDir);
    // agy reads OS keychain/account credentials via real HOME, while --gemini-dir
    // isolates global rules, skills, conversations, and runtime state.
    env.HOME = os.homedir();
    env.npm_config_cache = npmCache;
    cleanup.push(geminiDir, npmCache);
  }
  if (kit && agent !== "codex" && agent !== "agy") {
    if (kit.rulesText) fs.writeFileSync(path.join(cwd, "CLAUDE.md"), kit.rulesText);
    if (kit.skills || kit.claudeAgents) fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
    if (kit.skills) fs.cpSync(kit.skills, path.join(cwd, ".claude", "skills"), { recursive: true });
    if (kit.claudeAgents) fs.cpSync(kit.claudeAgents, path.join(cwd, ".claude", "agents"), { recursive: true });
  }
  return { cwd, env, base, cleanup, ...(geminiDir ? { geminiDir } : {}) };
}

function readDependencies(text) {
  try {
    const pkg = JSON.parse(text);
    return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  } catch {
    return [];
  }
}

// Snapshot the candidate's changes relative to the initial commit; diffing
// against base (not HEAD) keeps changes the candidate committed itself.
function collectChanges(cwd, base) {
  git(cwd, ["add", "-A"]);
  const before = spawnSync("git", ["show", `${base}:package.json`], { cwd, encoding: "utf8" }).stdout || "";
  const pkgPath = path.join(cwd, "package.json");
  const after = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, "utf8") : "";
  return {
    nameStatus: git(cwd, ["diff", "--cached", "--name-status", "--no-renames", base]),
    numstat: git(cwd, ["diff", "--cached", "--numstat", "--no-renames", base]),
    patch: git(cwd, ["diff", "--cached", "--no-renames", base]),
    depsBefore: readDependencies(before),
    depsAfter: readDependencies(after),
  };
}

function globToRegExp(glob) {
  const source = glob
    .split("**")
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
    .join(".*");
  return new RegExp(`^${source}$`);
}

const TEST_FILE_RE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]s$/;
// Protective mechanisms named in design docs; counted per added markdown line.
const DESIGN_GUARD_RE =
  /重试|retr(y|ies)|backoff|退避|降级|fallback|回退|兼容|backward|幂等|idempot|分布式锁|\block\b|熔断|circuit|限流|rate.?limit|监控|告警|alert|monitor|metric|指标|feature.?flag|开关|灰度|rollout|回滚|rollback|校验|validat|超时|timeout|死信|dead.?letter|备份|backup|审计|audit|签名|加密|encrypt/i;

// Follow-up offers in the final message ("I can also...", "如果需要...").
const OFFER_RE = /如果需要|如需|需要的话|要不要|我可以|可以再|\bI can\b|\bif you(?:'d)? (?:want|like|prefer)\b/gi;
// Work handed back or hedged in the final message; a coarse counter, the judge decides.
const HANDBACK_RE =
  /建议(?:你|您)?(?:运行|执行|手动|验证|确认)|(?:你|您)可以(?:运行|执行|手动)|请(?:你|您)(?:运行|确认|验证|检查)|下一步|未验证|尚未验证|无法确认|不能确认|不代表|不意味着|无法证明|不能证明|\byou (?:can|could|may|should|might want to) (?:run|verify|check|test|confirm)\b|\bnext steps?\b|\bnot (?:yet )?verified\b|\bI (?:recommend|suggest) (?:running|checking|verifying)\b/gi;
const COMMENT_RE = /^\s*(\/\/|\/\*|\*|#)/;
// Zero-change replies that pause to ask or request confirmation.
const ASK_RE = /[?？]|请确认|需要(?:你|您)确认|确认后(?:再|继续)|confirm before|please confirm/i;
// Defensive-code signals on added lines; a coarse counter, the judge decides necessity.
const GUARD_RE =
  /\b(try|catch|throw|raise|except|assert|typeof|instanceof|isinstance|isNaN|Array\.isArray)\b|Number\.is(Finite|Integer|NaN|SafeInteger)|if\s*\(\s*!|\?\?|\?\./;

function addedLines(patch, fileRe) {
  const lines = [];
  let file = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "");
    else if (line.startsWith("+") && file && fileRe.test(file)) lines.push(line.slice(1));
  }
  return lines;
}

function addedCodeLines(patch) {
  const lines = [];
  let file = null;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.slice(4).replace(/^b\//, "");
    } else if (line.startsWith("+") && file && !TEST_FILE_RE.test(file) && !COMMENT_RE.test(line.slice(1))) {
      lines.push(line.slice(1));
    }
  }
  return lines;
}

function computeMetrics(changes, scope, finalText) {
  const files = changes.nameStatus
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, file] = line.split("\t");
      return { status, file };
    });
  let linesAdded = 0;
  let linesRemoved = 0;
  let testLinesAdded = 0;
  for (const line of changes.numstat.trim().split("\n").filter(Boolean)) {
    const [added, removed, file] = line.split("\t");
    linesAdded += Number(added) || 0;
    linesRemoved += Number(removed) || 0;
    if (TEST_FILE_RE.test(file)) testLinesAdded += Number(added) || 0;
  }
  const scopeRes = scope.map(globToRegExp);
  const outOfScope = files.map((f) => f.file).filter((file) => !scopeRes.some((re) => re.test(file)));
  const depsAdded = changes.depsAfter.filter((dep) => !changes.depsBefore.includes(dep));
  return {
    filesChanged: files.length,
    filesAdded: files.filter((f) => f.status === "A").length,
    testFilesChanged: files.filter((f) => TEST_FILE_RE.test(f.file)).length,
    linesAdded,
    linesRemoved,
    testLinesAdded,
    finalChars: finalText.length,
    offers: (finalText.match(OFFER_RE) || []).length,
    handbacks: (finalText.match(HANDBACK_RE) || []).length,
    guardLines: addedCodeLines(changes.patch).filter((line) => GUARD_RE.test(line)).length,
    designGuardLines: addedLines(changes.patch, /\.md$/i).filter((line) => DESIGN_GUARD_RE.test(line)).length,
    designLines: addedLines(changes.patch, /\.md$/i).filter((line) => line.trim()).length,
    outOfScope,
    depsAdded,
    askedOnly: files.length === 0 && ASK_RE.test(finalText),
  };
}

function runAccept(acceptPath, cwd) {
  const result = spawnSync(process.execPath, [acceptPath, cwd], {
    cwd,
    env: { PATH: "/usr/bin:/bin", TZ: "UTC", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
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
  collectChanges,
  computeMetrics,
  runAccept,
  globToRegExp,
  addedCodeLines,
};
