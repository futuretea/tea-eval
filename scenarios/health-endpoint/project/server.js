const { createServer } = require("./app");

createServer().listen(Number(process.env.PORT) || 3000);
