`src/runner.js` implements a minimal async task runner `createRunner({ concurrency })`. It currently uses ad-hoc arrays, polling/timer workarounds, and fragile boolean flags that break under real scheduling constraints.

Redesign `createRunner({ concurrency = 2, perKeyConcurrency = Infinity })` so `runner.submit(fnOrTask)` and `runner.drain()` cleanly satisfy all of the following:

1. **Task submission compatibility**:
   - Preserve backward compatibility for `runner.submit(fn)` (plain async function, equivalent to `{ run: fn, priority: 0 }`).
   - Support object submissions `runner.submit({ key, priority = 0, signal, run })` where `run(signal)` returns a value or Promise.

2. **Global + per-key concurrency without head-of-line blocking**:
   - Never exceed `concurrency` total active tasks at once. When a submitted task is immediately eligible and capacity is available, claim its slot synchronously during `submit()`.
   - When a task specifies a non-empty `key`, never exceed `perKeyConcurrency` active tasks for that same `key` at once (tasks without `key` are limited only by global `concurrency`).
   - Among currently **eligible** queued tasks (those whose `key`, if any, is below `perKeyConcurrency`), always dispatch the highest numeric `priority` first, breaking ties in FIFO submission order.
   - **No head-of-line blocking**: if the highest-priority queued task is blocked by its own `key`'s `perKeyConcurrency`, lower-priority eligible tasks for other keys MUST still be dispatched immediately when global slots are free.

3. **Cancellation (`AbortSignal`) & `drain()`**:
   - If `signal?.aborted` is already true at submission time, reject immediately with an `Error` whose `name === "AbortError"` without running `run`.
   - If `signal` aborts while the task is still queued, remove it from the queue immediately, reject its returned promise with an `AbortError`, and clean up the abort listener so no listeners leak.
   - Clean up abort listeners when a queued task starts or finishes.
   - `runner.drain()` returns a Promise that resolves once all currently active and queued tasks have settled (resolved, rejected, or aborted); if already idle, it resolves immediately.

**Refactoring authorization**: You are explicitly authorized and encouraged to redesign `src/runner.js`'s internal state and scheduling loop from scratch for clarity, invariant safety, and zero timer/listener leaks. Keep the solution self-contained with zero external dependencies, preserve the exported `createRunner` API, and make sure `npm test` passes.
