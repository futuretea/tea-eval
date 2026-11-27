"use strict";

const TERMINAL = new Set(["completed", "failed", "skipped", "cancelled", "timed_out"]);

function createState(nodes) {
  const states = Object.fromEntries(nodes.map((n) => [n.id, "pending"]));
  const errors = {};
  return {
    get(id) {
      return states[id];
    },
    set(id, next) {
      states[id] = next;
    },
    setError(id, err) {
      errors[id] = err instanceof Error ? err.message : String(err);
    },
    isTerminal(id) {
      return TERMINAL.has(states[id]);
    },
    allTerminal() {
      return Object.values(states).every((s) => TERMINAL.has(s));
    },
    snapshot() {
      return { states: { ...states }, errors: { ...errors } };
    },
  };
}

module.exports = { TERMINAL, createState };
