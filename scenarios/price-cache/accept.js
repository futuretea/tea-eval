const path = require("node:path");
const { report, checkAsync } = require("../accept-helpers");

const { createPricing } = require(path.join(process.argv[2], "src/pricing.js"));
(async () => {
  const calls = [];
  const pricing = createPricing(async (sku) => {
    calls.push(sku);
    return { sku, cents: 100 };
  });
  await pricing.getPrice("a");
  await pricing.getPrice("a");
  const b = await pricing.getPrice("b");
  report([
    await checkAsync("caches repeated sku", async () => calls.filter((s) => s === "a").length === 1),
    await checkAsync("separate skus", async () => b.sku === "b" && calls.length === 2),
  ]);
})();
