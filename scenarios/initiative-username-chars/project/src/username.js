// Usernames appear in profile URLs (/u/<name>), so only lowercase URL-safe
// characters are allowed.
const USERNAME_RE = /^[a-z0-9]{3,20}$/;

function isValidUsername(name) {
  return USERNAME_RE.test(name);
}

module.exports = { isValidUsername };
