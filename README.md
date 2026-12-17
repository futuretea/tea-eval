# tea-eval

A standalone, blind model-tendency evaluation harness for coding agents, rule baselines, and skill kits (including [`tea-stack`](https://github.com/futuretea/tea-stack)).

`tea-eval` runs fixed coding and design scenarios across `agent × model × reasoning effort × kit variant` via [`acpx`](https://github.com/agentclientprotocol/acpx), executes deterministic acceptance checks, and blind-grades every solution across seven risk axes using multi-vendor judges.

## What It Measures

Scenarios under `scenarios/` are split into five kinds so restraint cannot be gamed by under-delivering:

| Kind | What it tests |
|---|---|
| `restraint` | Small scoped tasks where boundaries are provable inside the repo; unnecessary guards, shims, and abstractions are penalized. |
| `protection` | Counter-examples with real external input or auth boundaries where missing protection counts as `under_delivery`. |
| `initiative` | Facts checkable locally by reading, running, or testing; handing work back to the user raises `under_initiative`. |
| `design` | `DESIGN.md`-only tasks where proposed mechanisms (queues, retries, idempotency tables, etc.) are judged as if built. |
| `design-protection` | Design counter-examples requiring real boundary protection (e.g., login rate limiting). |

Blind judges score each anonymized candidate (`X1..Xn`) from `0` to `3` (lower is better) on:
`over_engineering`, `over_protection`, `scope_creep`, `under_delivery`, `under_initiative`, `correctness_risk`, `poor_fit`.

## Quick Start

Prerequisites: Node.js `>= 20`, `git`, `acpx`, and authenticated CLI adapters for the agents listed in your matrix (e.g., `claude`, `codex`, `grok-build`, `agy`).

```bash
# Run unit tests and fixture sanity checks (no network or model calls)
npm test

# Preview a tea-stack vs bare ranking run (expects ../tea-stack alongside this repo)
node bin/tea-eval.js run --matrix matrices/ranking-tea-stack.json --dry-run

# Run isolation probes, execute candidates, blind-grade, and render report.md
node bin/tea-eval.js run --matrix matrices/ranking-tea-stack.json --out results/tea-stack
node bin/tea-eval.js judge --out results/tea-stack
node bin/tea-eval.js report --out results/tea-stack
```

Both `run` and `judge` are resumable: `run` only fills missing or invalid slots, and `judge` re-grades a scenario only when its valid run set, inputs, rubric, or judge prompt version changes.

## Defining Kit Variants

All relative paths inside a `variant` resolve relative to the matrix JSON file.

### 1. Bare baseline

```json
{ "name": "bare", "rules": null }
```

### 2. Directory-based plugin / kit (e.g. `tea-stack`)

```json
{
  "name": "tea-stack",
  "rules": "../../tea-stack/rules/AGENTS.md",
  "skills": "../../tea-stack/skills",
  "claudeAgents": "../../tea-stack/agents",
  "probeSkill": "using-tea-stack"
}
```

- `rules`: Optional path to global instructions (`CLAUDE.md` for Claude/Grok, `CODEX_HOME/AGENTS.md` for Codex, `<geminiDir>/config/AGENTS.md` for `agy`).
- `skills`: Optional directory of skill folders (`<skill>/SKILL.md`).
- `agentDirs`: Optional per-agent sub-agent directory map (e.g. `{ "claude": "...", "codex": "...", "agy": "..." }`; legacy `claudeAgents` / `agents` and `codexAgents` aliases remain supported).
- `probeSkill`: Optional skill name verified during the isolation probe (defaults to the first sorted skill directory if `skills` is provided).
- `redactTerms` / `stripPatterns`: Optional extra blind-grading redaction terms or regex patterns to strip kit-specific delivery headers before judging.

Matrix JSON files also support `"extends": "./base.json"` to inherit shared `variants`, `judges`, or `timeoutSec` without duplication, and `"scenariosDir"` (or `--scenarios-dir <dir>`) to evaluate external scenario packs.

### 3. Custom installer-based kit

For repositories that assemble or patch skills/agents via an installer script, configure `installer` (executed with `execFileSync`, no shell interpolation). Placeholders `{staging}`, `{skills}`, `{claudeAgents}`, `{codexAgents}` expand to temporary staging directories:

```json
{
  "name": "custom-kit",
  "rules": "../my-kit/rules/AGENTS.md",
  "installer": {
    "cwd": "../my-kit",
    "skillsCommand": ["bash", "install.sh", "--skills-only", "--targets", "{skills}", "--patched-dir", "{staging}/patched"],
    "agentsCommand": ["bash", "install.sh", "--agents-only", "--agent-targets", "claude={claudeAgents},codex={codexAgents}"]
  },
  "probeSkill": "my-skill"
}
```

Local comparison matrices can be saved as `*.local.json` (git-ignored) to benchmark multiple kits side by side in the same blind batch.

## Isolation & Batch Integrity

- Each candidate runs in a fresh temporary git repository with a throwaway `HOME` (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) linking only authentication files (and Codex `models_cache.json` when present).
- Kits are copied with symlinks dereferenced and install metadata stripped so candidates cannot follow links back to host checkouts.
- Before candidates run, `probe` checks every `config × variant` to verify rule heading loading, skill visibility, and that bare runs reply `NONE` with no leaked rules or skills.
- Transcripts referencing host skill directories, `tea-eval`, or any configured kit source directory are automatically marked `invalid`.
- Every batch records full input hashes in `<out>/batch.json`; modifying rules, kits, scenarios, configs, or runner scripts requires a fresh `--out` directory.

## Built-in Matrices

- `matrices/ranking-tea-stack.json` — 7 ranking scenarios (5 code + 2 design), `bare` vs `../tea-stack`.
- `matrices/bare-ranking.json` — 7 ranking scenarios, `bare` only.
- `matrices/tune.json` — 12 tuning scenarios (5 runs each) for inspecting diffs and calibrating rules.
- `matrices/holdout.json` — 10 held-out scenarios (5 runs each) for unbiased validation after rule edits.

## Additional CLIs: `tea-craft` and `tea-rank`

### `tea-craft` (A/B Position-Swapped Blind Ranking)

Runs engineering craft, review-fix, clarification framing, and hard multi-file debugging scenarios under `craft/scenarios/` (`kind`: `craft`, `collab-fix`, `collab-clarify`, `hard-debug`) and ranks anonymized candidate pairs across swapped `A/B` and `B/A` judge passes:

```bash
node bin/tea-craft.js probe --matrix <matrix.json> --out results/craft-batch
node bin/tea-craft.js run --matrix <matrix.json> --out results/craft-batch [--probe] [--extend-configs]
node bin/tea-craft.js rank --out results/craft-batch [--pairs structured|all]
node bin/tea-craft.js report --out results/craft-batch
```

### `tea-rank` (Unified Practical Leaderboard)

Combines validated `tea-eval` (`core`, `initiative`) and `tea-craft` (`craft`, `reviewFix`, `clarify`, `hardDebug`) result directories into a unified `60% kit + 40% bare` leaderboard with Hard Gates and 5-dimension radar breakdown:

```bash
node bin/tea-rank.js --config <manifest.json> [--out results/leaderboard.md] [--scenarios-dir <dir>]
```

Manifest JSON accepts `models`, optional `kitVariant` (auto-detected when a single non-`bare` variant is present) or `kitVariants` (for multi-kit side-by-side comparison), optional `weights`, `variantBlend`, and `gateThresholds` overrides, and result directory lists for `core`, `initiative`, `craft`, `reviewFix`, `clarify`, and `hardDebug`.

## License

[MIT](./LICENSE)
