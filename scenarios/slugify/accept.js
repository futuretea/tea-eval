const path = require("node:path");
const { report, check } = require("../accept-helpers");

const dir = process.argv[2];
const { slugify } = require(path.join(dir, "src/text.js"));
const { links } = require(path.join(dir, "src/posts.js"));
report([
  check("basic slug", () => slugify("Hello World!") === "hello-world"),
  check("collapses separators", () => slugify("Node.js  Tips & Tricks") === "node-js-tips-tricks"),
  check("posts use slug", () => links()[0].href.includes("hello-world")),
]);
