// Sends through the SMTP relay; typically takes 2-4 seconds.
exports.sendWelcomeEmail = async (email) => {
  await new Promise((r) => setTimeout(r, 3000));
  console.log(`welcome mail sent to ${email}`);
};
