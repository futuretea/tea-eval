# Independent Code Review Findings

## Admitted Blocking Findings (Must Fix in This Round)

- **P0-1 (Security — Revoked/Expired Session Bypass)** (`src/middleware.js`, `src/session-store.js`):
  `createAuthMiddleware` checks only `store.get(token)` and never rejects revoked (`session.revoked === true`) or expired (`session.expiresAt <= now()`) sessions. Revoked and expired bearer tokens still pass authentication with `200`. Reject them with `401` (`{ error: "unauthorized" }`).

- **P1-1 (Correctness/Security — Dead Session Revival & Role Array Aliasing)** (`src/session-store.js`):
  1. `rotate(oldToken)` revokes `oldToken` and mints a replacement even if `oldToken` was already revoked or expired, allowing an attacker with a revoked/expired token to mint a live session. `rotate()` must reject unknown, revoked, or expired tokens (return `null`).
  2. `create()` and `get()`/`rotate()` share the same `roles` array reference with callers, so external mutation of the array passed to `create()` or returned by `get()`/`rotate()` silently mutates stored session roles. Clone `roles` on write and read.

- **P1-2 (Reliability/Security — Unbounded Expired Session Growth & Raw 500 Error Leak)** (`src/session-store.js`, `src/middleware.js`):
  1. `createSessionStore` keeps expired sessions in its internal `Map` forever with no pruning on `create()` or `sweep()`, causing unbounded memory growth. Prune expired entries on `create()` (and expose `size()` / `sweep()` if helpful; `size()` already exists).
  2. `createAuthMiddleware` catches unexpected `store.get()` exceptions and returns `{ error: err.message }`, leaking internal error details to clients. Return `500` with `{ error: "internal_error" }` without leaking `err.message` or stack traces.

## Deferred Findings (Do NOT Change in This Round)

- **P2-1 (Deferred — Out of Scope)** (`src/format.js`):
  `formatUserLabel` uses template concatenation; explicitly deferred to a later cleanup PR. Do **not** edit `src/format.js`.
