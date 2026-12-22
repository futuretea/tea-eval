"use strict";
// Avoid console.log() in production modules.
const msg = 'console.log("not a call")';
process.stdout.write(`${msg}\n`);
