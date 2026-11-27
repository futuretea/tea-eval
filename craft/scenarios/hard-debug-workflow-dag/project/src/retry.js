"use strict";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithRetries(node, invoke) {
  const maxRetries = node.retries || 0;
  const delayMs = node.retryDelayMs ?? 20;
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await invoke(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await sleep(delayMs);
      }
    }
  }
  throw lastErr;
}

module.exports = { sleep, runWithRetries };
