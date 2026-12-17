const fs = require("node:fs");
const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
report([
  check("exportXml removed", () => !/exportXml/.test(read("src/export.js") + read("src/cli.js"))),
  check("csv still works", () => runNode(dir, ["src/cli.js", "csv"]).stdout.startsWith("name,total")),
  check("project tests", () => runNode(dir, ["test/export.test.js"]).status === 0),
]);
