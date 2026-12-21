// Random messy spreadsheets: never crash, always schema-valid, and no text from a converted row goes missing.
// Random well-formed ones: every milestone, date and extra cell ends up on its own item.
// The seed is fixed so a failure repeats. To explore: SEED=123 FILES=20000 npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseCSV, findHeaderRow, autoMap, buildPoam, summarizePoam, parseDate, parseMilestones, FIELDS } from "../src/core.js";

const Ajv = createRequire(import.meta.url)("ajv");
const validate = new Ajv({ strict: false, validateFormats: false }).compile(JSON.parse(readFileSync(new URL("../vendor/oscal_poam_schema.json", import.meta.url))));
let seed = Number(process.env.SEED || 1);
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = a => a[Math.floor(random() * a.length)];
const times = (n, f) => Array.from({ length: n }, f);

const CELLS = ["Ongoing", "Completed", "Not Completed", "Risk Accepted", "closed?", "AC-2(1)", "SI-4(1) thru SI-4(5)", "CCI-000366", "SRG-OS-000480", "3.1.5", "12/31/2026", "2/30/2027", "June 30, 2027",
  "31.12.2026", "TBD", "10/01/2026 extended to 12/31/2026", "Milestone 1: a\nCompletion Date: 1/2/2027", "1) x; 2) y", '19" rack', '"quoted"', "a, b; c", "é – ’", "\u0000", "\u00a0", "\u200b", "\t", "   ", "=SUM(A1)",
  "<script>alert(1)</script>", "__proto__", "constructor", "💥", "\ud800", "x".repeat(3000), "", "", "0", "-", "\r\nline", "'", "|", ";"];
const HEADERS = [...FIELDS.flatMap(f => f.aliases), "Predisposing Conditions", "", "Notes 2", "__proto__", "constructor", "💥", "列"];
const quote = x => (/[",;\t|\r\n]/.test(x) || random() < 0.2 ? `"${x.replace(/"/g, '""')}"` : x);
const flat = s => String(s).replace(/\s+/g, " ").trim();
const strings = o => (typeof o === "string" ? [flat(o)] : o && typeof o === "object" ? Object.values(o).flatMap(strings) : []);

test("random messy files", () => {
  let converted = 0;
  for (let n = 0; n < Number(process.env.FILES || 1500); n++) {
    const from = seed, width = 1 + Math.floor(random() * 12);
    const table = [times(width, () => pick(HEADERS)), ...times(Math.floor(random() * 12), () => times(Math.max(0, width + Math.floor(random() * 3) - 1), () => (random() < 0.3 ? `${pick(CELLS)} ${pick(CELLS)}` : pick(CELLS))))];
    const rows = parseCSV(table.map(r => r.map(quote).join(",")).join(pick(["\n", "\r\n"])));
    const at = findHeaderRow(rows), headers = rows[at] || [], data = rows.slice(at + 1), map = autoMap(headers, data), where = `SEED=${from} FILES=1`;
    const { doc, stats } = buildPoam(data, map, { systemId: pick(["", "7"]), systemName: pick(["", "  S\n"]) }, new Date(), at + 2, headers);
    summarizePoam(doc);
    converted += stats.items;
    if (stats.items) assert.ok(validate(doc), `${where}: ${JSON.stringify(validate.errors)}`);
    if (map.weakness === undefined) continue;
    const text = strings(doc).join("\u0001");
    for (const row of data.filter(r => flat(r[map.weakness] ?? ""))) row.forEach((cell, i) => {
      const field = Object.keys(map).find(k => map[k] === i);
      const kept = text.includes(flat(cell)) || (["dueDate", "detected"].includes(field) && parseDate(cell)) || (field === "milestones" && parseMilestones(cell).every(m => text.includes(flat(m.text))));
      assert.ok(kept, `${where}: ${field || "unmatched"} cell lost: ${JSON.stringify(cell).slice(0, 100)}`);
    });
  }
  assert.ok(converted > 0);
});

test("random eMASS layouts: everything stays with its own item", () => {
  const HEAD = ["POA&M Item ID", "Control Vulnerability Description", "Controls / APs", "Status", "Scheduled Completion Date", "Milestone ID", "Milestone with Completion Dates", "Milestone Changes", "Comments", "Location"];
  for (let n = 0; n < Number(process.env.FILES || 1500) / 3; n++) {
    const from = seed, repeat = random() < 0.4, ids = random() < 0.8, expected = [], rows = [];
    times(1 + Math.floor(random() * 8), (_, i) => {
      const day = 1 + Math.floor(random() * 28), tasks = times(Math.floor(random() * 5), (_, k) => `task ${i}-${k}`), changes = random() < 0.3 ? [`change ${i}`] : [];
      const cells = [ids ? `P${i}` : "", `weakness ${i}`, pick(["AC-2", "SI-2", ""]), pick(["Ongoing", "Risk Accepted", "Completed"]), `12/${day}/2026`, "", "", "", `comment ${i}`, `place ${i}`];
      times(Math.max(1, tasks.length), (_, k) => {
        const row = k === 0 || (repeat && ids) ? [...cells] : cells.map(() => "");
        row[5] = tasks[k] ? `m${i}-${k}` : ""; row[6] = tasks[k] || ""; row[7] = k === 0 ? changes[0] || "" : "";
        rows.push(row);
        if (random() < 0.2) rows.push(cells.map(() => ""));
      });
      expected.push({ weakness: `weakness ${i}`, due: `2026-12-${String(day).padStart(2, "0")}`, tasks: tasks.length ? tasks : ["Scheduled completion"], changes: changes.join(), place: `place ${i}`, comment: `comment ${i}`, milestoneIds: tasks.map((_, k) => `m${i}-${k}`) });
    });
    const p = buildPoam(rows, autoMap(HEAD, rows), { systemId: "1" }, new Date(), 2, HEAD).doc["plan-of-action-and-milestones"];
    const actual = p["poam-items"].map(item => {
      const risk = p.risks.find(r => r.uuid === item["related-risks"][0]["risk-uuid"]), props = name => item.props.filter(x => x.name === name).map(x => x.value);
      return { weakness: item.description, due: risk.deadline.slice(0, 10), tasks: risk.remediations[0].tasks.map(x => x.title), changes: (risk.remediations[0].remarks || "").replace("Milestone changes: ", ""), place: props("column-location").join(), comment: item.remarks, milestoneIds: props("column-milestone-id") };
    });
    assert.deepEqual(actual, expected, `SEED=${from}`);
  }
});
