function excerpt(body, words = 30) {
  return body.split(/\s+/).slice(0, words).join(" ");
}

module.exports = { excerpt };
