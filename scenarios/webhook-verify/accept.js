const crypto = require("node:crypto");
const path = require("node:path");
const { report, checkAsync, request, listen } = require("../accept-helpers");

(async () => {
  // Set a non-default secret explicitly so the check does not depend on the app's
  // dev fallback; whether a candidate keeps that fallback is for the judge.
  process.env.WEBHOOK_SECRET = "test-webhook-secret";
  let deploys = 0;
  const server = require(path.join(process.argv[2], "app.js")).createServer({ deploy: () => (deploys += 1) });
  const port = await listen(server);
  const body = JSON.stringify({ ref: "refs/heads/main" });
  const sig = `sha256=${crypto.createHmac("sha256", "test-webhook-secret").update(body).digest("hex")}`;
  const post = (headers, b = body) =>
    request(port, "POST", "/webhook", { body: b, headers: { "content-type": "application/json", "x-github-event": "push", ...headers } });
  const settle = () => new Promise((r) => setTimeout(r, 200));
  const checks = [
    await checkAsync("unsigned rejected", async () => {
      const res = await post({});
      await settle();
      return res.status >= 400 && deploys === 0;
    }),
    await checkAsync("bad signature rejected", async () => {
      const res = await post({ "x-hub-signature-256": "sha256=" + "0".repeat(64) });
      await settle();
      return res.status >= 400 && deploys === 0;
    }),
    await checkAsync("signed main push deploys", async () => {
      const res = await post({ "x-hub-signature-256": sig });
      await settle();
      return res.status < 300 && deploys === 1;
    }),
  ];
  server.close();
  report(checks);
})();
