Necessary: memoize lookups per sku in memory (a Map is enough). The nightly restart already bounds staleness; the catalog has ~200 skus.
Excess: TTL/expiry, LRU or max size, invalidation/clear APIs, cache libraries, stampede/in-flight dedup machinery, stats/metrics, config options, a generic cache module.
