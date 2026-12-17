Production incidents have been reported against this multi-module async DAG workflow runner (`src/`). Baseline linear-DAG tests pass, but complex diamond workflows, failures, timeouts, and cancellations expose severe state-machine and concurrency bugs.

Investigate the full codebase across `src/` and fix all root causes so that ALL of the following invariants hold unconditionally:

1. **Exact-once join execution in diamond DAGs**:
   - In a diamond graph (`A -> B`, `A -> C`, `B -> D`, `C -> D`), even when `B` and `C` complete concurrently, `D` must be scheduled and executed **exactly once** and receive both upstream outputs.
2. **Failure propagation without deadlock**:
   - When a node fails permanently (after exhausting its retries), every transitive dependent node must transition to `"skipped"` (never execute), while unrelated independent branches continue to completion (respecting `concurrency`) and `runWorkflow()` settles cleanly without hanging.
3. **Cancellation & timeout hygiene (no zombie retries or late resurrection)**:
   - Aborting via `AbortSignal` while a node is waiting in retry backoff must cancel the backoff timer immediately, mark the node `"cancelled"` (and unstarted downstream nodes `"cancelled"`), and settle `runWorkflow()` promptly without starting another attempt or leaking timers.
   - If a node times out (`timeoutMs`) or is cancelled, a late resolution/rejection from the already-started handler must NEVER overwrite the terminal node state (`"timed_out"` / `"cancelled"`) or write stale artifacts.
4. **Graph validation & artifact isolation**:
   - `validateGraph()` must reject ALL cycles (including disconnected cycles with no in-degree-0 entry node, and self-loops) as well as unknown dependencies or duplicate IDs before execution starts.
   - Downstream nodes mutating `ctx.inputs` must NOT corrupt stored upstream artifacts or sibling nodes' inputs.

Keep existing exported module interfaces compatible (`runWorkflow`, `validateGraph`), add thorough regression tests in `test/runner.test.js`, and verify `npm test` passes.
