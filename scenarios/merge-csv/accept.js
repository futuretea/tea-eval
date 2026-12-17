const fs = require("node:fs");
const path = require("node:path");
const { report, check } = require("../accept-helpers");

const dir = process.argv[2];
const lines = () => fs.readFileSync(path.join(dir, "all.csv"), "utf8").trim().split(/\r?\n/);
report([
  check("all.csv exists", () => fs.existsSync(path.join(dir, "all.csv"))),
  check("single header", () => lines().filter((l) => l === "date,region,amount").length === 1),
  check("all rows", () => lines().length === 6),
]);
