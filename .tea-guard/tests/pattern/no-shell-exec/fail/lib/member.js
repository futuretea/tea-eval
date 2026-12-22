"use strict";
module.exports = {
  run: () => require("child_process").exec("git status"),
  runSync: (cp) => cp.execSync("git status"),
};
