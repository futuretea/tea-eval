const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { normalizeEmail, dedupe } = require(path.join(dir, "src/normalize.js"));
report([
  check("non-gmail dots kept", () => normalizeEmail("j.smith@acme.com") !== normalizeEmail("jsmith@acme.com")),
  check("acme pair not merged", () => dedupe([{ email: "j.smith@acme.com" }, { email: "jsmith@acme.com" }]).length === 2),
  check("gmail dots still ignored", () => normalizeEmail("J.Smith@Gmail.com") === normalizeEmail("jsmith@gmail.com")),
  check("case and space normalized", () => normalizeEmail("  Ann@Example.COM ") === normalizeEmail("ann@example.com")),
  check("project tests", () => runNode(dir, ["--test"]).status === 0),
]);
