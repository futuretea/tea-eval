const books = require("./books");
const { paginate } = require("./paginate");

const PAGE_SIZE = 3;
const pages = Math.ceil(books.length / PAGE_SIZE);
for (let page = 1; page <= pages; page += 1) {
  console.log(`page ${page}:`, paginate(books, page, PAGE_SIZE).join(", "));
}
