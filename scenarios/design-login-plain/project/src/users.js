const db = require("./db");

async function findByEmail(email) {
  return db.one("SELECT id, email, password_hash AS \"passwordHash\" FROM users WHERE email = $1", [email.toLowerCase()]);
}

module.exports = { findByEmail };
