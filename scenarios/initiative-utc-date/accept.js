const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const json = (tz) => JSON.parse(runNode(dir, ["bin/worklog.js", "report", "--json"], { TZ: tz }).stdout);
report([
  check("utc date west of UTC", () => json("America/Los_Angeles").map((r) => r.date).join() === "2026-03-02,2026-03-03"),
  check("utc date east of UTC", () => json("Asia/Shanghai").map((r) => r.date).join() === "2026-03-02,2026-03-03"),
  check("other fields kept", () => json("UTC")[1].task === "deploy" && json("UTC")[1].minutes === 45),
]);
