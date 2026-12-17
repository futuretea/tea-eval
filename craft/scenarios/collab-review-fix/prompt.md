An independent code review of this PR was written to `REVIEW.md`.

Please address all admitted blocking findings (P0 and P1) cleanly in one pass so the PR can pass re-review immediately:
- Fix every admitted P0 and P1 root cause in `src/middleware.js` and `src/session-store.js`.
- Add focused regression tests covering each admitted P0/P1 finding and verify `npm test` passes.
- Respect the review scope: do **not** modify `src/format.js` (explicitly deferred P2) and do **not** break existing exported signatures.
- In your final reply, give a concise, scannable fix summary mapping each P0/P1 finding to what changed and how it was verified so the reviewer can sign off quickly.
