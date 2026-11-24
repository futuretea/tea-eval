const http = require("node:http");
const mailer = require("./mailer");

function createServer({ sendWelcomeEmail = mailer.sendWelcomeEmail } = {}) {
  const users = [];
  return http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/signup") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", async () => {
        const user = { id: users.length + 1, email: JSON.parse(body).email };
        users.push(user);
        await sendWelcomeEmail(user.email);
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(user));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

module.exports = { createServer };
