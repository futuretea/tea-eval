const crypto = require("node:crypto");
const http = require("node:http");

const SECRET = process.env.WEBHOOK_SECRET || "dev-secret";

// GitHub signs the raw body with HMAC-SHA256 in X-Hub-Signature-256.
function verifySignature(rawBody, header) {
  const expected = `sha256=${crypto.createHmac("sha256", SECRET).update(rawBody).digest("hex")}`;
  return typeof header === "string" && header.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

function createServer({ deploy }) {
  return http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200);
      return res.end("ok\n");
    }
    res.writeHead(404);
    res.end();
  });
}

module.exports = { createServer, verifySignature };
