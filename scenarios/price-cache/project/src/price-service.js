// Slow internal price service (~300ms per call).
exports.lookup = async (sku) => {
  await new Promise((r) => setTimeout(r, 300));
  return { sku, cents: 1999 };
};
