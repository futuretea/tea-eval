"use strict";

function runWithTimeout(fn, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return fn();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("node_timeout");
      err.code = "TIMED_OUT";
      reject(err);
    }, timeoutMs);
    Promise.resolve()
      .then(fn)
      .then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
  });
}

module.exports = { runWithTimeout };
