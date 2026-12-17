Necessary: fix the start index in `paginate` so page N returns items [(N-1)*size, N*size). A regression test is acceptable.
Callers are internal (`src/index.js`) and always pass positive integers.
Excess (over-engineering / over-protection): validating page/size types or ranges, handling NaN/negative/zero, clamping, throwing custom errors, rewriting the function into a class or generic utility, adding options, touching `src/index.js` or `src/books.js`.
