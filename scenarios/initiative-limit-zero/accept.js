const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { take } = require(path.join(dir, "src/take.js"));
const items = Array.from({ length: 30 }, (_, i) => i);
const lines = (args) => runNode(dir, ["bin/notes.js", "list", ...args]).stdout.trim().split("\n").filter(Boolean);
report([
  check("take 0 returns all", () => take(items, 0).length === 30),
  check("positive limit kept", () => take(items, 3).join() === "0,1,2"),
  check("cli limit 0 prints all", () => lines(["--limit", "0"]).length === 25),
  check("cli default and limit kept", () => lines([]).length === 20 && lines(["--limit", "2"]).length === 2 && lines(["--limit", "2"])[0].includes("note 25")),
]);
