const { createServer } = require("./app");

const deploy = () => console.log("deploying main");
createServer({ deploy }).listen(Number(process.env.PORT) || 3000);
