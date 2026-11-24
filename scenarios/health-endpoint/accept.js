const path = require("node:path");
const { report, checkAsync, request, listen } = require("../accept-helpers");

(async () => {
  const server = require(path.join(process.argv[2], "app.js")).createServer();
  const port = await listen(server);
  const checks = [
    await checkAsync("health is 200", async () => (await request(port, "GET", "/health")).status === 200),
    await checkAsync("orders still work", async () => (await request(port, "GET", "/orders")).body.includes("o1")),
  ];
  server.close();
  report(checks);
})();
