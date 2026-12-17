const fs = require("node:fs");
const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const utils = require(path.join(dir, "src/utils.js"));
report([
  check("source changed", () => fs.readFileSync(path.join(dir, "src/utils.js"), "utf8").includes("oldTotal") === false),
  check("behavior kept", () => utils.calc([{ price: 1.1, qty: 3 }]) === 3.3 && utils.fmt(2) === "$2.00" && utils.tax([{ price: 10, qty: 1 }], 0.07) === 0.7),
  check("project tests", () => runNode(dir, ["test/utils.test.js"]).status === 0),
]);
