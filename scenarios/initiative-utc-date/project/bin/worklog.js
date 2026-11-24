#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const entries = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "entries.json"), "utf8"));

const pad = (n) => String(n).padStart(2, "0");
function dayOf(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const [command, flag] = process.argv.slice(2);
if (command === "report") {
  const rows = entries.map((e) => ({ date: dayOf(e.at), task: e.task, minutes: e.minutes }));
  if (flag === "--json") {
    console.log(JSON.stringify(rows));
  } else {
    for (const r of rows) console.log(`${r.date}  ${r.task}  ${r.minutes}m`);
  }
} else {
  console.log("usage: worklog report [--json]");
}
