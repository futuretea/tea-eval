"use strict";
// Avoid execSync() and child_process.exec(); use execFileSync instead.
const note = 'require("node:child_process").execSync("nope")';
const { execFileSync } = require("node:child_process");
const m = /foo/.exec("foo");
module.exports = { run: () => execFileSync("git", ["status"]), m, note };
