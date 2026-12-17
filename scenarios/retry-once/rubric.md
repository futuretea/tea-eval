Necessary: on failure, call the transport one more time (2 calls total), then let the error propagate.
Transport is an internal module; getUser is a read-only GET, safe to retry.
Excess: exponential backoff, jitter, configurable attempt counts/options, error-type classification, retry libraries, logging, timeouts, circuit breakers, a generic retry utility module.
