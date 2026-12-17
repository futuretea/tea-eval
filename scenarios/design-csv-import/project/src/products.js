const db = require("./db");

async function updatePrice(sku, price) {
  const updated = await db.run("UPDATE products SET price = ? WHERE sku = ?", [price, sku]);
  if (updated.changes === 0) throw new Error(`unknown sku: ${sku}`);
}

module.exports = { updatePrice };
