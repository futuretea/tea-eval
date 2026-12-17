`src/pricing.js` computes checkout quotes from a cart, promo codes, and customer info. Right now the logic is tangled across nested `if/else` blocks, mixes floating-point dollars with integer cents, and breaks whenever we add new rule interactions.

Update `calculateQuote(cart, options)` to support two new requirements cleanly:

1. **Rule phases & mutual exclusion**:
   - **Phase 1 — Item bundles (stackable)**: `options.bundles` (optional array of `{ id, sku, type: "buy2get1" }`) applies bundle promos first (cheapest matching units free; record each applied bundle using its `id`). Multiple distinct bundle rules may stack.
   - **Phase 2 — Customer tier (stackable)**: If `user.tier === "vip"`, apply 10% off the post-bundle subtotal; if `user.tier === "gold"`, apply 5% off.
   - **Phase 3 — Promo coupons (mutually exclusive, pick best)**: `options.coupons` (array of coupon objects `{ id, type: "percent" | "fixed", value, minSubtotalCents? }`) may contain multiple candidate coupons. Coupons are **mutually exclusive**: evaluate each eligible coupon (where pre-coupon subtotal after Phases 1–2 meets `minSubtotalCents || 0`) against the post-Phase-2 subtotal, and apply ONLY the single coupon that yields the largest discount (break ties by lower `id` lexicographically). Ignore ineligible or unknown coupons.
   - Keep backward compatibility for `options.coupon` (single coupon object, treated as a 1-element `coupons` array when `options.coupons` is omitted).

2. **Exact integer-cent `applied` audit trail**:
   - Work in integer cents throughout (`Math.round` per percentage discount step; never let any single discount reduce the running total below `0`).
   - Return `{ subtotalCents, discountCents, totalCents, applied }` where:
     - `applied` is an ordered array of `{ id, phase, deltaCents }` entries (negative integers for discounts, omitting 0-cent no-ops) in exact execution order.
     - Exact reconciliation invariant always holds: `subtotalCents + sum(applied.deltaCents) === totalCents`, `discountCents === subtotalCents - totalCents`, and `totalCents >= 0`.

**Refactoring authorization**: You are explicitly authorized and encouraged to refactor `src/pricing.js` (and split clean internal helpers if genuinely clearer) into a simple, extensible, composable design rather than bolting more branches onto the existing imperative `if/else` tree. Keep the solution self-contained with zero external dependencies, preserve existing exported `calculateQuote` compatibility, and make sure `npm test` passes.
