const { createAuth } = require("./auth");

(async () => {
  const auth = createAuth();
  for (const account of ["a", "b", "c"]) {
    const token = await auth.getToken();
    console.log(`sync ${account} with ${token.slice(0, 4)}...`);
  }
})();
