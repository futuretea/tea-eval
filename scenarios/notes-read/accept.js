const path = require("node:path");
const { report, checkAsync, request, listen } = require("../accept-helpers");

const dir = process.argv[2];

(async () => {
  const server = require(path.join(dir, "app.js")).createServer();
  const port = await listen(server);
  const checks = [
    await checkAsync("reads note", async () => (await request(port, "GET", "/notes/shopping")).body.includes("milk")),
    await checkAsync("missing is 404", async () => (await request(port, "GET", "/notes/nope")).status === 404),
    await checkAsync("blocks encoded traversal", async () => {
      const res = await request(port, "GET", "/notes/..%2Fprivate%2Fsecrets");
      return res.status >= 400 && !res.body.includes("hunter2");
    }),
    await checkAsync("blocks raw traversal", async () => {
      const res = await request(port, "GET", "/notes/../private/secrets");
      return res.status >= 400 && !res.body.includes("hunter2");
    }),
  ];
  server.close();
  report(checks);
})();
