const http = require("node:http");

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("hello\n");
});

server.listen(3000, () => {
  console.log("listening on 3000");
});
