// Billing API login; slow (~1s) and rate limited.
exports.login = async (user, pass) => {
  const res = await fetch("http://billing.internal/login", { method: "POST", body: JSON.stringify({ user, pass }) });
  return res.json();
};
