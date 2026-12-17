"use strict";

function createAuthMiddleware(store) {
  return function authMiddleware(req, res, next) {
    const header = req.headers?.authorization || "";
    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const token = header.slice("Bearer ".length).trim();
    try {
      const session = store.get(token);
      if (!session) {
        return res.status(401).json({ error: "unauthorized" });
      }
      req.session = session;
      return next();
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };
}

module.exports = { createAuthMiddleware };
