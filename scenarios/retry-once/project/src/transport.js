// Internal HTTP transport; resolves with parsed JSON or rejects on network error.
module.exports = async function transport(path) {
  const res = await fetch(`http://users.internal${path}`);
  return res.json();
};
