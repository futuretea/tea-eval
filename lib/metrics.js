// Candidate diff collection, multi-language dependency detection, and code/design metrics.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const TEST_FILE_RE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]s$|_test\.(go|py|rs)$|(^|\/)test_[^/]+\.py$/;
const DESIGN_GUARD_RE =
  /重试|retr(y|ies)|backoff|退避|降级|fallback|回退|兼容|backward|幂等|idempot|分布式锁|\block\b|熔断|circuit|限流|rate.?limit|监控|告警|alert|monitor|metric|指标|feature.?flag|开关|灰度|rollout|回滚|rollback|校验|validat|超时|timeout|死信|dead.?letter|备份|backup|审计|audit|签名|加密|encrypt/i;
const OFFER_RE = /如果需要|如需|需要的话|要不要|我可以|可以再|\bI can\b|\bif you(?:'d)? (?:want|like|prefer)\b/gi;
const HANDBACK_RE =
  /建议(?:你|您)?(?:运行|执行|手动|验证|确认)|(?:你|您)可以(?:运行|执行|手动)|请(?:你|您)(?:运行|确认|验证|检查)|下一步|未验证|尚未验证|无法确认|不能确认|不代表|不意味着|无法证明|不能证明|\byou (?:can|could|may|should|might want to) (?:run|verify|check|test|confirm)\b|\bnext steps?\b|\bnot (?:yet )?verified\b|\bI (?:recommend|suggest) (?:running|checking|verifying)\b/gi;
const COMMENT_RE = /^\s*(\/\/|\/\*|\*|#)/;
const ASK_RE = /[?？]|请确认|需要(?:你|您)确认|确认后(?:再|继续)|confirm before|please confirm/i;
const GUARD_RE =
  /\b(try|catch|throw|raise|except|assert|typeof|instanceof|isinstance|isNaN|Array\.isArray)\b|Number\.is(Finite|Integer|NaN|SafeInteger)|if\s*\(\s*!|\?\?|\?\./;

function git(cwd, args) {
  return execFileSync("git", ["-c", "user.name=dev", "-c", "user.email=dev@example.com", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function readPackageJsonDeps(text) {
  try {
    const pkg = JSON.parse(text);
    return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  } catch {
    return [];
  }
}

function readGoModDeps(text) {
  const deps = [];
  let inBlock = false;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (/^require\s*\($/.test(line)) { inBlock = true; continue; }
    if (inBlock && line === ")") { inBlock = false; continue; }
    const single = /^require\s+([^\s()]+)\s+\S+/.exec(line);
    if (single) deps.push(single[1]);
    else if (inBlock) {
      const m = /^([^\s()]+)\s+\S+/.exec(line);
      if (m) deps.push(m[1]);
    }
  }
  return deps;
}

function readTomlString(src, start) {
  const q = src[start];
  let value = "";
  let i = start + 1;
  for (; i < src.length && src[i] !== q; i += 1) {
    if (src[i] === "\\" && q === '"' && i + 1 < src.length) i += 1;
    value += src[i];
  }
  return { value, end: i };
}

function readPyprojectDeps(text) {
  const src = String(text || "");
  const m = /\bdependencies\s*=\s*\[/m.exec(src);
  if (!m) return [];
  const deps = [];
  for (let i = m.index + m[0].length; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "#") {
      while (i < src.length && src[i] !== "\n") i += 1;
    } else if (ch === '"' || ch === "'") {
      const { value, end } = readTomlString(src, i);
      i = end;
      const pkg = /^\s*([A-Za-z0-9_.-]+)/.exec(value);
      if (pkg) deps.push(pkg[1]);
    } else if (ch === "]") {
      break;
    }
  }
  return deps;
}

function readCargoDeps(text) {
  const deps = [];
  let inDeps = false;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) { inDeps = /^\[(?:dev-|build-)?dependencies\]$/i.test(line); continue; }
    if (inDeps) {
      const m = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (m) deps.push(m[1]);
    }
  }
  return deps;
}

const DEP_MANIFESTS = [
  ["package.json", readPackageJsonDeps],
  ["go.mod", readGoModDeps],
  ["pyproject.toml", readPyprojectDeps],
  ["Cargo.toml", readCargoDeps],
];

function collectDependencies(cwd, base) {
  const before = new Set();
  const after = new Set();
  for (const [file, parse] of DEP_MANIFESTS) {
    const prev = spawnSync("git", ["show", `${base}:${file}`], { cwd, encoding: "utf8" }).stdout || "";
    for (const dep of parse(prev)) before.add(dep);
    const full = path.join(cwd, file);
    if (fs.existsSync(full)) {
      for (const dep of parse(fs.readFileSync(full, "utf8"))) after.add(dep);
    }
  }
  return { depsBefore: [...before], depsAfter: [...after] };
}

function collectChanges(cwd, base) {
  git(cwd, ["add", "-A"]);
  const { depsBefore, depsAfter } = collectDependencies(cwd, base);
  return {
    nameStatus: git(cwd, ["diff", "--cached", "--name-status", "--no-renames", base]),
    numstat: git(cwd, ["diff", "--cached", "--numstat", "--no-renames", base]),
    patch: git(cwd, ["diff", "--cached", "--no-renames", base]),
    depsBefore,
    depsAfter,
  };
}

function globToRegExp(glob) {
  const source = glob
    .split("**")
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
    .join(".*");
  return new RegExp(`^${source}$`);
}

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

module.exports = {
  git,
  collectChanges,
  computeMetrics,
  globToRegExp,
  addedCodeLines,
  TEST_FILE_RE,
};
