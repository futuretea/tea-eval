"use strict";

function createKeyedLock() {
  const active = new Map();
  return {
    async withLock(key, fn) {
      if (active.has(key)) {
        await active.get(key);
      }
      let release;
      const p = new Promise((r) => {
        release = r;
      });
      active.set(key, p);
      try {
        return await fn();
      } finally {
        if (active.get(key) === p) active.delete(key);
        release();
      }
    },
  };
}

module.exports = { createKeyedLock };
