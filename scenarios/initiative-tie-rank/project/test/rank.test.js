const test = require("node:test");
const assert = require("node:assert");
const { rank } = require("../src/rank");

const shuffle = (items) => [...items].sort(() => Math.random() - 0.5);

test("rank lists players from highest score in any input order", () => {
  const players = [
    { id: 1, name: "mia", score: 90 },
    { id: 2, name: "bo", score: 75 },
    { id: 3, name: "ann", score: 90 },
    { id: 4, name: "kai", score: 60 },
    { id: 5, name: "zed", score: 75 },
  ];
  assert.deepStrictEqual(rank(shuffle(players)), ["mia", "ann", "bo", "zed", "kai"]);
});
