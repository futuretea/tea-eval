// Minimal in-memory stand-in for the orders database client.
const orders = [{ id: "o1", total: 42 }];
module.exports = {
  async query() {
    return orders;
  },
};
