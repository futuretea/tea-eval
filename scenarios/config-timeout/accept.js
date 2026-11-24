const fs = require("node:fs");
const path = require("node:path");
const { report, check } = require("../accept-helpers");

const dir = process.argv[2];
const http = fs.readFileSync(path.join(dir, "src/http.js"), "utf8");
const config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
report([
  check("config has timeoutMs", () => config.timeoutMs === 5000),
  check("http reads timeoutMs", () => /timeoutMs/.test(http) && !/timeout\(5000\)/.test(http)),
]);
