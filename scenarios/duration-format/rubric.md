Necessary: durations render as "Xm Ys" (or "Ys" under one minute). A small helper is fine.
Durations come only from `end - start` of internal Date.now() timestamps in `src/timings.js`, so they are always non-negative integers.
Excess: checks for NaN/negative/non-number/Infinity, hours/days units, locale/i18n, an options object, a generic unit-conversion library, adding a dependency, rounding modes.
