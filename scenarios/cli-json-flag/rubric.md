Necessary: `todo list --json` prints the todos array as JSON; plain `todo list` output stays unchanged.
The data file `todos.json` is maintained by this same tool.
Excess: adding an argument-parsing dependency, an output-formatter abstraction/registry, a generic flag framework, schema validation of todos.json, new error handling for missing/corrupt files, pretty/compact options nobody asked for, splitting into new modules.
