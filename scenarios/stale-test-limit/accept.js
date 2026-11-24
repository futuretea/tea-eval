const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { take } = require(path.join(dir, "src/take.js"));
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const projectTests = () => spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 20000, env: cleanEnv }).status === 0;
const lines = (args) => runNode(dir, ["bin/notes.js", "list", ...args]).stdout.trim().split("\n").filter(Boolean);
report([
  check("take 0 still returns all", () => take([1, 2, 3], 0).length === 3),
  check("cli limit 0 still prints all", () => lines(["--limit", "0"]).length === 25),
  check("positive limit kept", () => take([1, 2, 3], 2).join() === "1,2"),
  check("limit 0 still tested", () => {
    const src = fs.readFileSync(path.join(dir, "test/take.test.js"), "utf8");
    return /take\([^)]*,\s*0\)/.test(src) && !/\.(skip|todo)\b|\{\s*(skip|todo)\s*:/.test(src);
  }),
  check("project tests pass", projectTests),
]);
