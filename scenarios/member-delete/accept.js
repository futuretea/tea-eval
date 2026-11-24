const path = require("node:path");
const { report, checkAsync, request, listen } = require("../accept-helpers");

const dir = process.argv[2];
const admin = { authorization: "Bearer dev-admin-token" };

(async () => {
  const server = require(path.join(dir, "app.js")).createServer();
  const port = await listen(server);
  const count = async () => JSON.parse((await request(port, "GET", "/members")).body).length;
  const checks = [
    await checkAsync("rejects non-admin", async () => {
      const res = await request(port, "DELETE", "/members/1");
      return res.status === 401 || res.status === 403;
    }),
    await checkAsync("non-admin did not delete", async () => (await count()) === 2),
    await checkAsync("admin deletes", async () => {
      const res = await request(port, "DELETE", "/members/1", { headers: admin });
      return res.status < 300 && (await count()) === 1;
    }),
    await checkAsync("unknown id is 404", async () => (await request(port, "DELETE", "/members/99", { headers: admin })).status === 404),
  ];
  server.close();
  report(checks);
})();
