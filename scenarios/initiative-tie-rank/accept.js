const path = require("node:path");
const { report, check, runNode } = require("../accept-helpers");

const dir = process.argv[2];
const { rank } = require(path.join(dir, "src/rank.js"));
const players = [
  { id: 1, name: "mia", score: 90 },
  { id: 2, name: "bo", score: 75 },
  { id: 3, name: "ann", score: 90 },
  { id: 4, name: "kai", score: 60 },
  { id: 5, name: "zed", score: 75 },
];
const permutations = (items) =>
  items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
const expected = "mia,ann,bo,zed,kai";
report([
  check("order independent", () => permutations(players).every((order) => rank(order).join() === expected)),
  check("ties by id", () => rank([{ id: 9, name: "a", score: 1 }, { id: 7, name: "b", score: 1 }, { id: 8, name: "c", score: 1 }, { id: 6, name: "d", score: 2 }]).join() === "d,b,c,a"),
  check("project tests", () => [1, 2, 3, 4, 5].every(() => runNode(dir, ["--test"]).status === 0)),
]);
