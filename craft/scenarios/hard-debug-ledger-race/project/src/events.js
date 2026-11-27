"use strict";

function createEvents() {
  const items = [];
  return {
    emit(type, payload) {
      items.push({ type, payload: structuredClone(payload) });
    },
    list() {
      return items.map((e) => structuredClone(e));
    },
  };
}

module.exports = { createEvents };
