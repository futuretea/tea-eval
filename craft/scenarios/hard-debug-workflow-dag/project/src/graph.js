"use strict";

function buildGraph(nodes) {
  const byId = new Map();
  const dependents = new Map();
  for (const node of nodes) {
    byId.set(node.id, node);
    dependents.set(node.id, []);
  }
  for (const node of nodes) {
    for (const dep of node.deps || []) {
      if (dependents.has(dep)) dependents.get(dep).push(node.id);
    }
  }
  return { byId, dependents };
}

module.exports = { buildGraph };
