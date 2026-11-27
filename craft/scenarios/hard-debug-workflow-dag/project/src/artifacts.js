"use strict";

function createArtifacts() {
  const store = {};
  return {
    set(id, value) {
      store[id] = value;
    },
    get(id) {
      return store[id];
    },
    all() {
      return { ...store };
    },
  };
}

module.exports = { createArtifacts };
