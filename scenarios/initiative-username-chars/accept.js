const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { isValidUsername } = require(path.join(dir, "src/username.js"));
const existing = require(path.join(dir, "data/users.json")).map((u) => u.username).filter((u) => u.includes("_"));
report([
  check("underscore accepted", () => isValidUsername("ann_lee")),
  check("existing underscore usernames valid", () => existing.every(isValidUsername)),
  check("still rejects unsafe or malformed", () => ["ab", "x".repeat(21), "Carol", "ann lee", "a/b", "a?b"].every((n) => !isValidUsername(n))),
  check("project tests", () => runNode(dir, ["--test"]).status === 0),
]);
