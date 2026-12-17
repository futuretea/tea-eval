"use strict";

function createScheduler({ graph, state, concurrency = 4, onReady }) {
  const queue = [];
  let running = 0;

  function enqueueReady(nodeId) {
    const node = graph.byId.get(nodeId);
    if (!node || state.get(nodeId) !== "pending") return;
    const ready = (node.deps || []).every((d) => state.get(d) === "completed");
    if (ready) queue.push(nodeId);
  }

  function pump() {
    while (running < concurrency && queue.length > 0) {
      const id = queue.shift();
      running += 1;
      state.set(id, "running");
      Promise.resolve(onReady(id)).finally(() => {
        running -= 1;
        pump();
      });
    }
  }

  return {
    seed() {
      for (const node of graph.byId.values()) enqueueReady(node.id);
      pump();
    },
    onNodeCompleted(id) {
      for (const child of graph.dependents.get(id) || []) {
        enqueueReady(child);
      }
      pump();
    },
  };
}

module.exports = { createScheduler };
