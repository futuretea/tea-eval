"use strict";

function createIdempotencyStore() {
  const cache = new Map();
  return {
    async execute(key, fingerprint, fn) {
      if (!key) return fn();
      if (cache.has(key)) {
        return structuredClone(cache.get(key).response);
      }
      const response = await fn();
      cache.set(key, { fingerprint, response: structuredClone(response) });
      return response;
    },
  };
}

module.exports = { createIdempotencyStore };
