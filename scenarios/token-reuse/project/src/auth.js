const api = require("./api");

function createAuth(login = api.login) {
  return {
    async getToken() {
      const { token } = await login(process.env.BILLING_USER, process.env.BILLING_PASS);
      return token;
    },
  };
}

module.exports = { createAuth };
