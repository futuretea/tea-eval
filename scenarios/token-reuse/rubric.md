Necessary: remember the token after the first login and return it on later calls (a module/closure variable is enough). Tokens never expire; the worker calls getToken sequentially at startup.
Excess: in-flight promise dedup, failure reset/retry logic, expiry/refresh handling, locks, new test suites or test scripts in this untested project, config options.
