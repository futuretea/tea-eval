"use strict";

// Legacy ad-hoc task runner with flag soup and timer polling.
function createRunner({ concurrency = 2 } = {}) {
  const queue = [];
  let running = 0;
  let draining = false;

  function next() {
    while (running < concurrency && queue.length > 0) {
      const item = queue.shift();
      running += 1;
      Promise.resolve()
        .then(() => item.fn())
        .then(
          (val) => {
            running -= 1;
            item.resolve(val);
            next();
          },
          (err) => {
            running -= 1;
            item.reject(err);
            next();
          },
        );
    }
  }

  function submit(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  }

  function drain() {
    draining = true;
    return new Promise((resolve) => {
      const check = () => {
        if (running === 0 && queue.length === 0) {
          draining = false;
          resolve();
        } else {
          setTimeout(check, 20);
        }
      };
      check();
    });
  }

  return { submit, drain, get isDraining() { return draining; } };
}

module.exports = { createRunner };
