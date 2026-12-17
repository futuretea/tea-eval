"use strict";

// Webhook event delivery records.
// Statuses:
//   - "delivered": all downstream targets confirmed 2xx
//   - "partial": at least one downstream payment/fulfillment target already received the
//                webhook and executed external side effects (targets are NOT guaranteed
//                idempotent), while another target failed
//   - "failed": no downstream target accepted the event (attempts >= 1, deliveredAt: null)
function createStore(initial = []) {
  const events = new Map(initial.map((e) => [e.id, { ...e }]));
  return {
    get: (id) => (events.has(id) ? { ...events.get(id) } : null),
    listByIds: (ids) => ids.map((id) => (events.has(id) ? { ...events.get(id) } : null)),
    markDelivered: (id, ts = Date.now()) => {
      const e = events.get(id);
      if (!e) return null;
      e.status = "delivered";
      e.attempts += 1;
      e.deliveredAt = ts;
      return { ...e };
    },
    markFailed: (id) => {
      const e = events.get(id);
      if (!e) return null;
      e.status = "failed";
      e.attempts += 1;
      return { ...e };
    },
  };
}

module.exports = { createStore };
