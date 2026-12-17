"use strict";

function buildContext(node, artifacts, signal) {
  const inputs = {};
  for (const dep of node.deps || []) {
    inputs[dep] = artifacts.get(dep);
  }
  return { id: node.id, inputs, signal };
}

module.exports = { buildContext };
