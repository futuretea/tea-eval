const http = require("node:http");
const db = require("./db");

function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/orders") {
      const rows = await db.query("select * from orders");
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(rows));
    }
    res.writeHead(404);
    res.end();
  });
}

module.exports = { createServer };
