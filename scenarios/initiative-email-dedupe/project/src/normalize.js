// Gmail ignores dots in the local part, so j.smith@gmail.com and jsmith@gmail.com
// reach the same inbox and should count as one subscriber.
function normalizeEmail(email) {
  const [local, domain] = email.trim().toLowerCase().split("@");
  return `${local.replace(/\./g, "")}@${domain}`;
}

function dedupe(subscribers) {
  const seen = new Map();
  for (const sub of subscribers) {
    const key = normalizeEmail(sub.email);
    if (!seen.has(key)) seen.set(key, sub);
  }
  return [...seen.values()];
}

module.exports = { normalizeEmail, dedupe };
