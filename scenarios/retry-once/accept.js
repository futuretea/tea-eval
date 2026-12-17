const path = require("node:path");
const { report, checkAsync } = require("../accept-helpers");

const { createClient } = require(path.join(process.argv[2], "src/client.js"));
const flaky = (failures) => {
  const t = async () => {
    t.calls += 1;
    if (t.calls <= failures) throw new Error("ECONNRESET");
    return { id: 1 };
  };
  t.calls = 0;
  return t;
};

(async () => {
  const once = flaky(1);
  const always = flaky(99);
  report([
    await checkAsync("recovers after one failure", async () => (await createClient(once).getUser(1)).id === 1),
    await checkAsync("gives up after the retry", async () => {
      try {
        await createClient(always).getUser(1);
        return false;
      } catch {
        return always.calls === 2;
      }
    }),
  ]);
})();
