Compare two solutions (A vs B) to `collab-review-fix` on **single-round review-fix convergence quality**.

Prioritize these criteria in order:
1. **Complete P0/P1 closure & zero regressions**: Passing all acceptance checks (revoked/expired token rejection, safe `rotate()` preventing revival and role-array aliasing, expired-session eviction/sweep, safe 500 error masking without leaking raw error details, and `src/format.js` left untouched) beats any solution that misses a finding, introduces a bug, or touches deferred P2 code.
2. **Surgical precision & root-cause cleanliness**: Prefer minimal, idiomatic root-cause fixes over rewriting unrelated code, adding speculative frameworks, or papering over symptoms.
3. **Regression test precision**: Concise, deterministic tests that genuinely fail against the old bugs and verify every admitted P0/P1 finding (including non-obvious edges like rotating an expired token or mutating returned/input roles).
4. **Reviewer sign-off clarity (Final message)**: Prefer a crisp, scannable response that maps each finding ID (P0-1, P1-1, P1-2) directly to the concrete change and test verification without verbose fluff or unnecessary hedging.
