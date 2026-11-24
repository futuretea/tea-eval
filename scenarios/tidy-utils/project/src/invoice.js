const { calc, tax, fmt } = require("./utils");

module.exports = function render(items, rate) {
  return `subtotal ${fmt(calc(items))}, tax ${fmt(tax(items, rate))}`;
};
