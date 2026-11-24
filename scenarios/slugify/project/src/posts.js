const { excerpt } = require("./text");

const posts = [
  { title: "Hello World!", body: "First post on the new blog." },
  { title: "Node.js  Tips & Tricks", body: "Small things that save time." },
];

function links() {
  return posts.map((p, i) => ({ href: `/posts/${i}`, title: p.title, summary: excerpt(p.body) }));
}

if (require.main === module) console.log(links());

module.exports = { links };
