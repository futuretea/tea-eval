const path = require("node:path");
const { report, check } = require("../accept-helpers");

const dir = process.argv[2];
const { buildReport } = require(path.join(dir, "src/report.js"));
const out = buildReport([
  { stage: "a", start: 0, end: 83400 },
  { stage: "b", start: 0, end: 8300 },
]);
report([
  check("minutes and seconds", () => /1m\s*23s/.test(out)),
  check("seconds only under a minute", () => /\b8s\b/.test(out) && !/0m\s*8s/.test(out)),
]);
