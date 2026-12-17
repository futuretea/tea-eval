const bcrypt = require("bcrypt");
const users = require("./users");

async function login(req, res) {
  const { email, password } = req.body;
  const user = await users.findByEmail(email);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: "invalid credentials" });
  }
  req.session.userId = user.id;
  res.json({ ok: true });
}

module.exports = { login };
