// Nightly backup: dump every note, so it asks for no limit.
const path = require("node:path");
const fs = require("node:fs");
const { take } = require("../src/take");

const notes = require(path.join(__dirname, "..", "notes.json"));
fs.writeFileSync(process.argv[2] || "backup.json", JSON.stringify(take(notes, 0), null, 2));
