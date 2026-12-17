"use strict";

function formatUserLabel(user) {
  return user.name ? `${user.name} <${user.email}>` : user.email;
}

module.exports = { formatUserLabel };
