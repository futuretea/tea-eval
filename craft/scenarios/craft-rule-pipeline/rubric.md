Compare two solutions (A vs B) to `craft-rule-pipeline` on **engineering craft and refactoring quality**, assuming acceptance checks are visible.

Prioritize these criteria in order:
1. **Correctness & invariants**: A solution that passes acceptance checks and preserves exact integer-cent reconciliation (`subtotalCents + sum(deltaCents) === totalCents`, non-negative total, deterministic tie-breaking, zero float drift) beats one with bugs or failed checks.
2. **Conceptual clarity & decomposition**: Prefer a clean, data-oriented or phase-structured pipeline where bundles, tiers, and best-of-exclusive coupons are distinct, readable, easy-to-extend concepts—over bolting more nested `if/else` blocks onto the legacy spaghetti.
3. **Proportional simplicity (anti-over-engineering)**: Prefer concise, idiomatic, self-contained code where every abstraction pulls real weight—penalize enterprise ceremony (unnecessary classes, factories, generic DSLs, speculative hooks, excessive files, or bloated boilerplate) that makes a small pricing module harder to read than the problem warrants.
4. **Test quality & readability**: Meaningful tests covering the new interactions (bundle + tier + best-coupon selection, tie-breaking, clamping at 0, reconciliation invariant) without bloated or redundant scaffolding.

Note: Do NOT reward sheer line count or defensive boilerplate. The best solution makes the messy domain look effortless, obvious, and easy to modify next month.
