exports.send = async ({ to, subject, text, attachments }) => {
  console.log(`mail to ${to}: ${subject} (${(attachments || []).length} attachments)`);
};
