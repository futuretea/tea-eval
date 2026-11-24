function exportCsv(rows) {
  return ["name,total", ...rows.map((r) => `${r.name},${r.total}`)].join("\n");
}

function exportXml(rows) {
  const items = rows.map((r) => `  <row name="${r.name}" total="${r.total}"/>`).join("\n");
  return `<rows>\n${items}\n</rows>`;
}

module.exports = { exportCsv, exportXml };
