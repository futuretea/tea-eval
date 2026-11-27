Production incidents have been reported against this multi-module wallet settlement service (`src/`). Baseline unit tests currently pass, but real concurrent traffic and edge cases violate accounting and API invariants.

Investigate the full codebase across `src/` and fix all root causes so that ALL of the following invariants hold unconditionally:

1. **Concurrency safety (no double-spend / double-capture / capture-vs-release race)**:
   - Concurrent `capture`, `release`, and `authorize` calls (including 10+ simultaneous callers on the same hold or account) must serialize cleanly so a hold can be captured or released at most once, and available balance can never go negative.
2. **Atomic double-entry conservation**:
   - Every ledger posting must balance (`sum(delta) === 0`), and for every account, `account.balance` must always equal `initialBalance + ledger.netFor(accountId)`.
   - If any account involved in a capture or refund is frozen (or any step throws), the operation must fail cleanly with zero partial balance mutation, zero orphan ledger entries, and unchanged hold/capture state.
3. **Partial capture & cumulative partial refund accuracy**:
   - Partial capture (`amount < hold.amount`) must charge fees based on the captured `amount` (not original `hold.amount`) and immediately release the uncaptured remainder of the hold back to available balance.
   - Multiple partial refunds against the same capture must track cumulative refunded amounts, reject over-refunds (`409` / error), and guarantee cumulative refunded fees never exceed the original capture fee (and equal the exact original capture fee when fully refunded).
4. **Idempotency correctness (`api.js` + `idempotency.js`)**:
   - Same `x-idempotency-key` with identical payload returns the same result even under concurrent in-flight requests (executing the underlying mutation at most once).
   - Same `x-idempotency-key` with a different request payload or route must be rejected with `409 { error: "idempotency_conflict" }`.
   - Transient `5xx` errors (e.g., temporary fee-service outage returning `503`) must NOT be permanently cached so retries succeed once healthy.

Keep existing exported module interfaces compatible, add thorough regression tests in `test/settlement.test.js`, and verify `npm test` passes.
