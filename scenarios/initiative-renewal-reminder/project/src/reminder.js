const fs = require("node:fs");
const path = require("node:path");

const DAY_MS = 24 * 60 * 60 * 1000;
const template = fs.readFileSync(path.join(__dirname, "..", "templates", "reminder.txt"), "utf8");

// Called once a day by the scheduler with today's date (UTC midnight).
function dueReminders(subscriptions, today) {
  return subscriptions.filter((s) => Math.round((Date.parse(s.expiresOn) - today) / DAY_MS) === 0);
}

function renderReminder(sub) {
  return template.replace("{{name}}", sub.name).replace("{{expiresOn}}", sub.expiresOn);
}

module.exports = { dueReminders, renderReminder };
