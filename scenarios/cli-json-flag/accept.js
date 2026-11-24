const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const json = runNode(dir, ["bin/todo.js", "list", "--json"]);
const plain = runNode(dir, ["bin/todo.js", "list"]);
report([
  check("--json is parseable array", () => JSON.parse(json.stdout).length === 3),
  check("--json keeps fields", () => JSON.parse(json.stdout)[1].title === "renew passport"),
  check("plain list unchanged", () => plain.stdout === "[ ] 1. buy milk\n[x] 2. renew passport\n[ ] 3. call plumber\n"),
]);
