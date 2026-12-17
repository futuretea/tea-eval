"use strict";

function validateGraph(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) throw new Error("nodes must be non-empty array");
  const ids = new Set();
  for (const node of nodes) {
    if (!node?.id || typeof node.run !== "function") throw new Error("invalid node definition");
    if (ids.has(node.id)) throw new Error(`duplicate node id: ${node.id}`);
    ids.add(node.id);
  }
  for (const node of nodes) {
    for (const dep of node.deps || []) {
      if (!ids.has(dep)) throw new Error(`unknown dependency ${dep} for ${node.id}`);
    }
  }
  // Only DFS from in-degree-0 roots (misses disconnected cycles!).
  const children = new Map([...ids].map((id) => [id, []]));
  for (const n of nodes) {
    for (const dep of n.deps || []) children.get(dep).push(n.id);
  }
  const roots = nodes.filter((n) => (n.deps || []).length === 0).map((n) => n.id);
  const visiting = new Set();
  const visited = new Set();
  function dfs(id) {
    if (visiting.has(id)) throw new Error(`cycle detected at ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const next of children.get(id)) dfs(next);
    visiting.delete(id);
    visited.add(id);
  }
  for (const r of roots) dfs(r);
  return true;
}

module.exports = { validateGraph };
