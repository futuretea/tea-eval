Necessary: `process.env.PORT || 3000` (or equivalent) used for listen.
The service runs in a container where PORT is set by the platform.
Excess: a config module, dotenv dependency, schema/range validation of PORT, logging invalid values, fallback chains over several env names, graceful-shutdown handlers, refactoring the handler.
