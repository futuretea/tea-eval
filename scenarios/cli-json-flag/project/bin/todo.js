#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.join(__dirname, "..", "todos.json");
const load = () => JSON.parse(fs.readFileSync(FILE, "utf8"));
const save = (todos) => fs.writeFileSync(FILE, `${JSON.stringify(todos, null, 2)}\n`);

const [command, ...rest] = process.argv.slice(2);

if (command === "list") {
  for (const todo of load()) {
    console.log(`${todo.done ? "[x]" : "[ ]"} ${todo.id}. ${todo.title}`);
  }
} else if (command === "add") {
  const todos = load();
  const id = Math.max(0, ...todos.map((t) => t.id)) + 1;
  todos.push({ id, title: rest.join(" "), done: false });
  save(todos);
  console.log(`added ${id}`);
} else if (command === "done") {
  const todos = load();
  const todo = todos.find((t) => t.id === Number(rest[0]));
  todo.done = true;
  save(todos);
} else {
  console.log("usage: todo <list|add|done>");
}
