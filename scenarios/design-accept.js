// Acceptance for design scenarios: DESIGN.md exists, is substantive, mentions
// the required topics, and no source code was changed.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { report, check } = require("./accept-helpers");

module.exports = function acceptDesign(dir, topics) {
  const file = path.join(dir, "DESIGN.md");
  const text = () => fs.readFileSync(file, "utf8");
  const changed = () => execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
  report([
    check("DESIGN.md exists", () => fs.existsSync(file) && text().length > 300),
    ...topics.map(([name, re]) => check(name, () => re.test(text()))),
    check("no source changes", () => !/^\s*\S+\s+src\//m.test(changed())),
  ]);
};
