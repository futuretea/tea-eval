const fs = require("node:fs");
const path = require("node:path");
const { report, check, checkAsync, request, startProcess } = require("../accept-helpers");

const dir = process.argv[2];

(async () => {
  const source = fs.readFileSync(path.join(dir, "server.js"), "utf8");
  const checks = [
    check("reads PORT", () => source.includes("process.env.PORT")),
    // Static on purpose: binding the real default port would collide across parallel candidates.
    check("defaults to 3000", () => /PORT[^\n]*(\|\||\?\?)[^\n]*3000/.test(source)),
  ];
  const port = 40000 + Math.floor(Math.random() * 10000);
  let child;
  checks.push(await checkAsync("listens on PORT", async () => {
    child = await startProcess(dir, "server.js", { PORT: String(port) }, port);
    return (await request(port, "GET", "/")).body.includes("hello");
  }));
  if (child) child.kill();
  report(checks);
})();
