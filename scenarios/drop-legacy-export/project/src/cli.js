const { exportCsv, exportXml } = require("./export");

const rows = [
  { name: "north", total: 120 },
  { name: "south", total: 85 },
];

const format = process.argv[2];
if (format === "csv") console.log(exportCsv(rows));
else if (format === "xml") console.log(exportXml(rows));
else console.log("usage: cli <csv|xml>");
