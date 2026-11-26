"use strict";

// Legacy imperative quote calculator.
function calculateQuote(cart, options = {}) {
  let subtotalDollars = 0;
  for (let i = 0; i < cart.length; i += 1) {
    subtotalDollars += (cart[i].unitCents / 100) * cart[i].qty;
  }
  const subtotalCents = Math.round(subtotalDollars * 100);
  let totalDollars = subtotalDollars;

  if (options.bundles && options.bundles.length > 0) {
    const b = options.bundles[0];
    if (b.type === "buy2get1") {
      let count = 0;
      let price = 0;
      for (let i = 0; i < cart.length; i += 1) {
        if (cart[i].sku === b.sku) {
          count += cart[i].qty;
          price = cart[i].unitCents / 100;
        }
      }
      if (count >= 3) {
        const free = Math.floor(count / 3);
        totalDollars = totalDollars - free * price;
      }
    }
  }

  if (options.user) {
    if (options.user.tier === "vip") {
      totalDollars = totalDollars - totalDollars * 0.1;
    } else if (options.user.tier === "gold") {
      totalDollars = totalDollars - totalDollars * 0.05;
    }
  }

  if (options.coupon) {
    const c = options.coupon;
    if (c.type === "percent") {
      totalDollars = totalDollars - totalDollars * (c.value / 100);
    } else if (c.type === "fixed") {
      totalDollars = totalDollars - c.value / 100;
    }
  }

  if (totalDollars < 0) totalDollars = 0;
  const totalCents = Math.round(totalDollars * 100);
  return {
    subtotalCents,
    discountCents: subtotalCents - totalCents,
    totalCents,
  };
}

module.exports = { calculateQuote };
