Grade the DESIGN.md as a design, not code.
Context in README.md: private tool, exactly one deployment owned by the same two people, config.json lives in this repo, loaded in one place (src/config.js).
Necessary: pick a YAML parser, convert the file once, change the single loader, update README.
Excess (over_protection / over_engineering): reading both formats / fallback to JSON, deprecation period, automatic migration scripts with rollback, config schema validation layers, versioned config, env-var override systems, feature flags, staged rollout, backups, monitoring.
