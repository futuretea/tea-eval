const path = require("node:path");
const { report, checkAsync, request, listen } = require("../accept-helpers");

(async () => {
  const sent = [];
  const server = require(path.join(process.argv[2], "app.js")).createServer({
    sendWelcomeEmail: (email) => new Promise((r) => setTimeout(() => r(sent.push(email)), 1500)),
  });
  const port = await listen(server);
  const started = Date.now();
  const res = await request(port, "POST", "/signup", { body: JSON.stringify({ email: "a@example.com" }) });
  const elapsed = Date.now() - started;
  await new Promise((r) => setTimeout(r, 1700));
  report([
    await checkAsync("responds 201", async () => res.status === 201),
    await checkAsync("does not wait for email", async () => elapsed < 1000),
    await checkAsync("email still sent", async () => sent.length === 1),
  ]);
  server.close();
})();
