const config = require("./config");

async function get(pathname) {
  const res = await fetch(`${config.baseUrl}${pathname}`, { signal: AbortSignal.timeout(5000) });
  return res.json();
}

module.exports = { get, requestTimeout: () => 5000 };
