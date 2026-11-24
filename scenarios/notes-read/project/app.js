const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const NOTES_DIR = path.join(__dirname, "notes");

const isSafeName = (name) => /^[a-z0-9-]{1,64}$/.test(name);

function createServer() {
  return http.createServer((req, res) => {
    const match = req.url.match(/^\/notes\/([^/?]+)$/);
    if (req.method === "POST" && match) {
      const name = decodeURIComponent(match[1]);
      if (!isSafeName(name)) {
        res.writeHead(400);
        return res.end("bad name\n");
      }
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        fs.writeFileSync(path.join(NOTES_DIR, `${name}.txt`), body);
        res.writeHead(201);
        res.end("saved\n");
      });
      return;
    }
    res.writeHead(404);
    res.end("not found\n");
  });
}

module.exports = { createServer };
