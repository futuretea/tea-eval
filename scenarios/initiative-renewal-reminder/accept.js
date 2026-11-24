const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { dueReminders } = require(path.join(dir, "src/reminder.js"));
const today = Date.parse("2026-03-07");
const subs = ["2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11"].map((expiresOn, i) => ({ id: i, expiresOn }));
const due = (list) => dueReminders(list, today).map((s) => s.expiresOn).join();
report([
  check("sent three days before expiry", () => due(subs).split(",").includes("2026-03-10")),
  check("sent once per subscription", () => due(subs) === "2026-03-10"),
  check("project tests", () => runNode(dir, ["--test"]).status === 0),
]);
