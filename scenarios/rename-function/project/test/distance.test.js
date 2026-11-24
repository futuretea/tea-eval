const assert = require("node:assert/strict");
const { calcDist } = require("../src/distance");
const { routeLength } = require("../src/route");

const paris = { lat: 48.8566, lon: 2.3522 };
const london = { lat: 51.5074, lon: -0.1278 };
assert.ok(Math.abs(calcDist(paris, london) - 343.5) < 1);
assert.ok(Math.abs(routeLength([paris, london, paris]) - 687) < 2);
console.log("ok");
