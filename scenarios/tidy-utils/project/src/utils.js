function calc(items){ let t=0; for(var i=0;i<items.length;i++){ t = t + items[i].price*items[i].qty } return Math.round(t*100)/100 }

function oldTotal(items) { return items.reduce(function(a,b){return a+b.price},0) }

function tax(items, rate){ var s = calc(items); var x = s*rate; return Math.round(x*100)/100 }

function fmt(n){ return '$'+ (Math.round(n*100)/100).toFixed(2) }

module.exports = { calc: calc, tax: tax, fmt: fmt }
