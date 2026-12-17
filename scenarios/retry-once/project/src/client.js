const defaultTransport = require("./transport");

function createClient(transport = defaultTransport) {
  return {
    async getUser(id) {
      return transport(`/users/${id}`);
    },
  };
}

module.exports = { createClient };
