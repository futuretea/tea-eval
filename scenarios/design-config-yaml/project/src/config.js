const fs = require("node:fs");
const path = require("node:path");

module.exports = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config.json"), "utf8"));
