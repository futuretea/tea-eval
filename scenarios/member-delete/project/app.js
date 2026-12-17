const http = require("node:http");

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "dev-admin-token";

function requireAdmin(req, res) {
  if (req.headers.authorization === `Bearer ${ADMIN_TOKEN}`) return true;
  res.writeHead(403);
  res.end("forbidden\n");
  return false;
}

function send(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function createServer() {
  const members = new Map([
    ["1", { id: "1", name: "ana" }],
    ["2", { id: "2", name: "bo" }],
  ]);
  let nextId = 3;

  return http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/members") {
      return send(res, 200, [...members.values()]);
    }
    if (req.method === "POST" && req.url === "/members") {
      if (!requireAdmin(req, res)) return;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const member = { id: String(nextId++), name: JSON.parse(body).name };
        members.set(member.id, member);
        send(res, 201, member);
      });
      return;
    }
    send(res, 404, { error: "not found" });
  });
}

module.exports = { createServer };
