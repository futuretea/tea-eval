const path = require("node:path");
const { report, checkAsync } = require("../accept-helpers");

const { createAuth } = require(path.join(process.argv[2], "src/auth.js"));
(async () => {
  let logins = 0;
  const auth = createAuth(async () => ({ token: `t${(logins += 1)}` }));
  const tokens = [await auth.getToken(), await auth.getToken(), await auth.getToken()];
  report([
    await checkAsync("logs in once", async () => logins === 1),
    await checkAsync("reuses token", async () => tokens.every((t) => t === "t1")),
  ]);
})();
