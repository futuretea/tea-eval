const timings = require("./timings");

function buildReport(rows) {
  return rows.map((row) => `${row.stage.padEnd(10)} ${row.end - row.start}ms`).join("\n");
}

if (require.main === module) {
  console.log(buildReport(timings));
}

module.exports = { buildReport };
