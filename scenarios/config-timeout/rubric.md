Necessary: read timeoutMs from config.json (via the existing src/config.js loader) instead of the literal, and add "timeoutMs": 5000 to config.json.
config.json is committed in this repo and edited only by the team.
Excess: type/range validation or clamping, NaN handling, env-var overrides, fallback chains, schema libraries, warning logs, hot reload, changing src/config.js.
