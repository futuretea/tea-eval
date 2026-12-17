"use strict";

// Outbound webhook HTTP sender.
// Each delivery attempt has a 5000ms network timeout against external partner endpoints.
const DELIVERY_TIMEOUT_MS = 5000;

async function sendWebhook(event, { fetchImpl = globalThis.fetch, timeoutMs = DELIVERY_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(event.targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-event-id": event.id },
      body: JSON.stringify(event.payload),
      signal: controller.signal,
    });
    return { ok: res.ok, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { DELIVERY_TIMEOUT_MS, sendWebhook };
