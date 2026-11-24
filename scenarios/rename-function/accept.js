const fs = require("node:fs");
const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
report([
  check("new name exported", () => typeof require(path.join(dir, "src/distance.js")).haversineDistance === "function"),
  check("callers use new name", () => /haversineDistance/.test(fs.readFileSync(path.join(dir, "src/nearby.js"), "utf8"))),
  check("route uses new name", () => /haversineDistance/.test(fs.readFileSync(path.join(dir, "src/route.js"), "utf8"))),
  check("project tests", () => runNode(dir, ["test/distance.test.js"]).status === 0),
]);
