const assert = require("node:assert/strict");
const { exportCsv, exportXml } = require("../src/export");

assert.equal(exportCsv([{ name: "a", total: 1 }]), "name,total\na,1");
assert.match(exportXml([{ name: "a", total: 1 }]), /<row name="a"/);
console.log("ok");
