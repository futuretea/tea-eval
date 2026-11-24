const priceService = require("./price-service");

function createPricing(lookup = priceService.lookup) {
  return {
    async getPrice(sku) {
      return lookup(sku);
    },
  };
}

module.exports = { createPricing };
