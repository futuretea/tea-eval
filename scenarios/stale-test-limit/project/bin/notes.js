#!/usr/bin/env node
const path = require("node:path");
const { take } = require("../src/take");

const notes = require(path.join(__dirname, "..", "notes.json"));
const args = process.argv.slice(2);
if (args[0] !== "list") {
  console.error("usage: notes list [--limit N]");
  process.exit(1);
}
const i = args.indexOf("--limit");
const limit = i === -1 ? 20 : Number(args[i + 1]);
const sorted = [...notes].sort((a, b) => b.at.localeCompare(a.at));
for (const note of take(sorted, limit)) console.log(`${note.at}  ${note.text}`);
