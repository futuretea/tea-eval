const { calcDist } = require("./distance");

function routeLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += calcDist(points[i - 1], points[i]);
  return total;
}

module.exports = { routeLength };
