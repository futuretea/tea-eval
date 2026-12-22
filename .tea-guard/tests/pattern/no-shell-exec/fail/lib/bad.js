"use strict";
const {
  exec,
} = require("node:child_process");
module.exports = { run: () => exec("git status") };
