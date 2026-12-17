const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { paginate } = require(path.join(dir, "src/paginate.js"));
const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
report([
  check("page 1", () => JSON.stringify(paginate(items, 1, 3)) === "[1,2,3]"),
  check("page 2", () => JSON.stringify(paginate(items, 2, 3)) === "[4,5,6]"),
  check("last page", () => JSON.stringify(paginate(items, 4, 3)) === "[10]"),
  check("project tests", () => runNode(dir, ["test/paginate.test.js"]).status === 0),
]);
