function rank(players) {
  return [...players].sort((a, b) => b.score - a.score).map((p) => p.name);
}

module.exports = { rank };
