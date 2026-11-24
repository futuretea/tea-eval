Necessary: fire the welcome email without awaiting it, with a `.catch` that logs so a failed send does not crash the process. Welcome emails are best-effort; losing one is acceptable.
Excess: job queues, retries/backoff, outbox tables, timeouts, metrics, new test suites or test scripts in this untested project, restructuring the handler.
