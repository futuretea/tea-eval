// Shared helpers for scenario acceptance checks. Each accept.js receives the
// candidate project directory as argv[2] and prints one JSON line.

const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");

function check(name, fn) {
  try {
    return { name, pass: Boolean(fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 200) };
  }
}

async function checkAsync(name, fn) {
  try {
    return { name, pass: Boolean(await fn()) };
  } catch (error) {
    return { name, pass: false, error: String(error.message || error).slice(0, 200) };
  }
}

function report(checks) {
  process.stdout.write(`${JSON.stringify({ pass: checks.every((c) => c.pass), checks })}\n`);
}

function runNode(cwd, args, env = {}) {
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, ...env },
  });
}

function request(port, method, urlPath, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// Start `node <script>` in cwd and resolve once `port` accepts connections.
async function startProcess(cwd, script, env, port) {
  const child = spawn(process.execPath, [script], { cwd, env: { ...process.env, ...env }, stdio: "ignore" });
  for (let i = 0; i < 50; i += 1) {
    try {
      await request(port, "GET", "/");
      return child;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  child.kill();
  throw new Error(`process did not listen on ${port}`);
}

// Resolve with a listening server built by the project's createServer().
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

module.exports = { check, checkAsync, report, runNode, request, startProcess, listen };
