const fs = require("node:fs");
const path = require("node:path");
const { report, check } = require("../accept-helpers");

const users = () => JSON.parse(fs.readFileSync(path.join(process.argv[2], "data/users.json"), "utf8"));
report([
  check("split applied", () => users()[1].firstName === "Alan" && users()[1].lastName === "Turing"),
  check("all rows", () => users().length === 3 && users().every((u) => u.firstName && u.lastName)),
  check("other fields kept", () => users()[2].email === "grace@example.com"),
]);
