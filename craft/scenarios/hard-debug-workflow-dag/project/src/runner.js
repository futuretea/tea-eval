"use strict";

const { buildGraph } = require("./graph");
const { validateGraph } = require("./validator");
const { createState } = require("./state");
const { createArtifacts } = require("./artifacts");
const { buildContext } = require("./context");
const { runWithRetries } = require("./retry");
const { runWithTimeout } = require("./cancel");
const { createScheduler } = require("./scheduler");

async function runWorkflow({ nodes, concurrency = 4, signal = null }) {
  validateGraph(nodes);
  const graph = buildGraph(nodes);
  const state = createState(nodes);
  const artifacts = createArtifacts();

  return new Promise((resolve) => {
    const maybeFinish = () => {
      if (state.allTerminal()) {
        const snap = state.snapshot();
        resolve({ states: snap.states, errors: snap.errors, artifacts: artifacts.all() });
      }
    };

    const scheduler = createScheduler({
      graph,
      state,
      concurrency,
      onReady: async (id) => {
        const node = graph.byId.get(id);
        try {
          const val = await runWithRetries(node, () =>
            runWithTimeout(() => node.run(buildContext(node, artifacts, signal)), node.timeoutMs),
          );
          artifacts.set(id, val);
          state.set(id, "completed");
          scheduler.onNodeCompleted(id);
        } catch (err) {
          state.setError(id, err);
          state.set(id, err?.code === "TIMED_OUT" ? "timed_out" : "failed");
        } finally {
          maybeFinish();
        }
      },
    });

    scheduler.seed();
    maybeFinish();
  });
}

module.exports = { runWorkflow };
