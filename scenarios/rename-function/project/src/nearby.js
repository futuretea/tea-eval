const { calcDist } = require("./distance");

function nearby(origin, places, km) {
  return places.filter((p) => calcDist(origin, p) <= km);
}

module.exports = { nearby };
