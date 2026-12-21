// Prints the CONTROLS table and WITHDRAWN list in src/core.js from NIST's SP 800-53 Rev 5 catalog (OSCAL JSON):
//   node scripts/control-table.mjs NIST_SP-800-53_rev5_catalog-min.json
// Source: https://github.com/usnistgov/oscal-content (nist.gov/SP800-53/rev5/json)
// One list per family; position = control number, value = its highest enhancement number.
import { readFileSync } from "node:fs";
const { catalog } = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(`// SP 800-53 catalog version ${catalog.metadata.version}`);
for (const group of catalog.groups) {
  const max = [];
  for (const c of group.controls) {
    const n = +c.id.split("-")[1];
    max[n - 1] = Math.max(0, ...(c.controls || []).map(e => +e.id.split(".")[1]));
  }
  if (max.includes(undefined)) throw new Error(`gap in ${group.id}`);
  console.log(`  ${group.id}: [${max.join(", ")}],`);
}
const gone = c => (c.props || []).some(p => p.name === "status" && p.value === "withdrawn");
const withdrawn = catalog.groups.flatMap(g => g.controls.flatMap(c => [c, ...(c.controls || [])])).filter(gone).map(c => c.id);
console.log(`withdrawn (${withdrawn.length}): ${withdrawn.join(" ")}`);
