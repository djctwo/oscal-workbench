import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  parseCSV, findHeaderRow, autoMap, parseDate, parseControls, displayControl,
  mapStatus, parseMilestones, buildPoam, summarizePoam, OSCAL_VERSION,
  parseControlCell, decodeText, extractSystemInfo, readStatus, FIELDS, MARKING_WORDS,
} from "../src/core.js";

const require = createRequire(import.meta.url);
const Ajv = require("ajv");
const schema = JSON.parse(readFileSync(new URL("../vendor/oscal_poam_schema.json", import.meta.url)));
const validate = new Ajv({ allErrors: true, strict: false, validateFormats: false }).compile(schema);

const sampleText = readFileSync(new URL("../samples/sample-emass-poam.csv", import.meta.url), "utf8");
const FIXED_NOW = new Date("2026-10-20T12:00:00Z");

function convertSample() {
  const rows = parseCSV(sampleText);
  const h = findHeaderRow(rows);
  const map = autoMap(rows[h]);
  return { h, map, ...buildPoam(rows.slice(h + 1), map, { systemName: "Sample", systemId: "99999", organization: "Example Org" }, FIXED_NOW, h + 2) };
}

test("CSV parser handles quotes, embedded newlines, doubled quotes, CRLF and BOM", () => {
  const rows = parseCSV('﻿a,"b, c","line1\r\nline2"\r\n"say ""hi""",x,\n');
  assert.deepEqual(rows, [["a", "b, c", "line1\r\nline2"], ['say "hi"', "x", ""]]);
});

test("finds the eMASS header row below the title rows and maps the standard columns", () => {
  const { h, map } = convertSample();
  assert.equal(h, 4);
  assert.equal(map.itemId, 0);
  assert.equal(map.weakness, 1);
  assert.equal(map.controls, 2);
  assert.equal(map.dueDate, 6);
  assert.equal(map.milestones, 7);
  assert.equal(map.status, 10);
  assert.equal(map.mitigations, 14); // long eMASS header, matched by prefix
  assert.equal(map.impact, 17);
});

test("dates: US, ISO, D-Mon-YYYY, 'Mon D, YYYY', Excel serial; rejects junk and impossible dates", () => {
  assert.equal(parseDate("12/31/2026"), "2026-12-31");
  assert.equal(parseDate("2027-01-31"), "2027-01-31");
  assert.equal(parseDate("15-Mar-2027"), "2027-03-15");
  assert.equal(parseDate("Jun 30, 2027"), "2027-06-30");
  assert.equal(parseDate("46387"), "2026-12-31");
  assert.equal(parseDate("TBD"), null);
  assert.equal(parseDate("2/30/2027"), null);
});

test("controls: enhancements, leading zeros, multiple separators, dedupe", () => {
  assert.deepEqual(parseControls("AC-2(1), IA-2"), ["ac-2.1", "ia-2"]);
  assert.deepEqual(parseControls("AU-06 ; AU-12 ; au-6"), ["au-6", "au-12"]);
  assert.deepEqual(parseControls("SC-8 (01)"), ["sc-8.1"]);
  assert.deepEqual(parseControls("CCI-000366"), []);
  assert.equal(displayControl("ac-2.1"), "AC-2(1)");
});

test("status mapping to OSCAL risk-status tokens", () => {
  assert.equal(mapStatus("Ongoing"), "remediating");
  assert.equal(mapStatus("Not Started"), "open");
  assert.equal(mapStatus("Completed"), "closed");
  assert.equal(mapStatus("Risk Accepted"), "deviation-approved");
  assert.equal(mapStatus(""), "open");
});

test("milestones split per line and per 'Milestone N', with dates pulled from prose", () => {
  const m = parseMilestones("Milestone 1: Test. Completion Date: 11/15/2026\nMilestone 2: Deploy. Completion Date: 12/31/2026");
  assert.equal(m.length, 2);
  assert.equal(m[0].date, "2026-11-15");
  assert.equal(m[1].date, "2026-12-31");
  const inline = parseMilestones("Milestone 1: a - 2026-12-01 Milestone 2: b - 2027-01-31");
  assert.deepEqual(inline.map(x => x.date), ["2026-12-01", "2027-01-31"]);
});

test("sample converts to a POA&M that passes the official NIST OSCAL schema", () => {
  const { doc, stats } = convertSample();
  const ok = validate(doc);
  assert.ok(ok, JSON.stringify(validate.errors?.slice(0, 5), null, 2));
  assert.equal(doc["plan-of-action-and-milestones"].metadata["oscal-version"], OSCAL_VERSION);
  assert.equal(stats.items, 6);
  assert.equal(stats.skipped, 1);
});

test("every UUID reference resolves (findings/risks/observations wired together)", () => {
  const { doc } = convertSample();
  const p = doc["plan-of-action-and-milestones"];
  const ids = k => new Set((p[k] || []).map(x => x.uuid));
  const obs = ids("observations"), risks = ids("risks"), finds = ids("findings");
  for (const item of p["poam-items"]) {
    for (const r of item["related-risks"] || []) assert.ok(risks.has(r["risk-uuid"]));
    for (const o of item["related-observations"] || []) assert.ok(obs.has(o["observation-uuid"]));
    for (const f of item["related-findings"] || []) assert.ok(finds.has(f["finding-uuid"]));
  }
  for (const f of p.findings) for (const r of f["related-risks"]) assert.ok(risks.has(r["risk-uuid"]));
  const all = [...obs, ...risks, ...finds, ...p["poam-items"].map(i => i.uuid)];
  assert.equal(new Set(all).size, all.length, "UUIDs must be unique");
});

test("content lands in the right OSCAL slots", () => {
  const { doc, warnings } = convertSample();
  const p = doc["plan-of-action-and-milestones"];
  const item2 = p["poam-items"].find(i => i.props.some(x => x.name === "poam-item-id" && x.value === "1002"));
  assert.equal(item2["related-findings"].length, 2); // AC-2(1) + IA-2
  const risk2 = p.risks.find(r => r.uuid === item2["related-risks"][0]["risk-uuid"]);
  assert.equal(risk2.status, "open");
  assert.equal(risk2.deadline, "2027-01-31T00:00:00Z");
  assert.equal(risk2.remediations[0].tasks.length, 2);
  assert.equal(risk2["mitigating-factors"][0].description, "Shared account password rotated monthly and vaulted.");
  assert.ok(p.findings.some(f => f.target["target-id"] === "ac-2.1_obj"));
  // closed item -> completed remediation
  assert.ok(p.risks.some(r => r.status === "closed" && r.remediations[0].lifecycle === "completed"));
  // "TBD" date and the description-less row are reported, not silently dropped
  assert.ok(warnings.some(w => w.includes("TBD")));
  assert.ok(warnings.includes("Skipped, no weakness description: row 13."), warnings.join(" | ")); // Excel row number
});

test("viewer summary reads the generated file back", () => {
  const { doc } = convertSample();
  const s = summarizePoam(doc);
  assert.equal(s.rows.length, 6);
  const r = s.rows.find(x => x.id === "1002");
  assert.deepEqual(r.controls, ["AC-2(1)", "IA-2"]);
  assert.equal(r.deadline, "2027-01-31");
  assert.equal(r.title, "Shared administrator account used on the database tier."); // ID not repeated
  assert.equal(r.milestones, 2);
  assert.throws(() => summarizePoam({ foo: 1 }), /Not an OSCAL POA&M/);
});

test("output never carries leading/trailing whitespace or multi-line titles", () => {
  const { doc } = convertSample();
  const p = doc["plan-of-action-and-milestones"];
  for (const coll of ["poam-items", "risks", "findings", "observations"])
    for (const x of p[coll]) assert.ok(!/\n/.test(x.title || "") && (x.title || "x").trim() === (x.title || "x"));
});

// ---------------------------------------------------------------- nothing may change meaning or vanish quietly

const convert = (headers, rows, meta = { systemId: "1" }) => {
  const r = buildPoam(rows, autoMap(headers, rows), meta, FIXED_NOW, 2, headers); // as the page does it
  assert.ok(validate(r.doc), JSON.stringify(validate.errors?.slice(0, 3)));
  return { ...r, p: r.doc["plan-of-action-and-milestones"] };
};
const propsOf = (x, name) => (x.props || []).filter(q => q.name === name).map(q => q.value);

test("a status is closed or approved only when it plainly says so", () => {
  const expected = {
    closed: ["Completed", "Complete", "Closed", "CLOSED", "Resolved", "Fixed", "Done", "Completed 11/13/2018", "Remediated", "Closed 12/01/2026", "Risk Closed", "100% complete", "Completed 15-Mar-2026", "Completed/Closed", "Closed - Verified"],
    "deviation-approved": ["Risk Accepted", "Accepted", "Deviation Approved", "Waiver granted", "Approved deviation", "Non-Compliant - Risk Accepted", "Risk Accepted - not remediated", "Risk Accepted; expires 12/31/2027", "Risk Accepted until next review", "Risk Accepted until 12/31/2027"],
    "deviation-requested": ["Risk Acceptance Requested", "Waiver Requested", "Deviation pending approval", "Risk acceptance under review", "Waiver", "Risk accepted pending AO signature", "Risk to be accepted", "To be accepted", "Will be waived", "Deviation to be approved", "Accepted for remediation", "Risk accepted by contractor, AO decision outstanding"],
    remediating: ["Ongoing", "In Progress", "Partially Completed", "Incomplete", "50% complete", "Remediation underway"],
    open: ["", "Not Completed", "Not Closed", "Not Fixed", "Not yet resolved", "Unresolved", "Never fixed", "Reopened", "Not Started", "Not Accepted", "Risk Not Accepted",
      "Waiver Denied", "Deviation rejected", "Waiver expired", "To be completed", "Completed pending verification", "Closure requested", "Implemented", "Not Applicable", "Archived", "Cancelled", "banana", "Remediation Planned", "Remediation pending funding", "0% complete", "Investigation complete", "Closed?", "AO has not yet accepted", "Previously accepted, now open", "Accepted risk lapsed", "Not investigating", "Not in progress"],
    investigating: ["Investigating", "Under investigation"],
  };
  for (const [status, texts] of Object.entries(expected)) for (const s of texts) assert.equal(mapStatus(s), status, `"${s}"`);
});

test("status wording that isn't on the list is reported, and never guessed as closed", () => {
  for (const s of ["Risk Accepted", "Ongoing", "Completed 12/01/2026", "Not Completed", "50% complete"]) assert.equal(readStatus(s).known, true, s);
  for (const s of ["banana", "AO accepted risk, reviewed annually", "Remediation Planned", "Waiver", "Closed pending scan", "Completed?? maybe", "All but one host fixed", "Closure requested"]) {
    const r = readStatus(s);
    assert.equal(r.known, false, s);
    assert.ok(!["closed", "deviation-approved"].includes(r.status), s);
  }
  const { warnings } = convert(["Weakness", "Control", "Status"], [["a", "AC-1", "banana"], ["b", "AC-1", ""], ["c", "AC-1", "banana"], ["d", "AC-1", "Ongoing"]]);
  assert.deepEqual(warnings, ['Status wording this tool isn\'t sure about, with what it was set to: "banana → open" on rows 2, 4.', "No status, set to open: row 3."]);
});

test("every skipped row and every unclear status is named, however many there are", () => {
  const words = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh", "ii"];
  const { warnings } = convert(["Weakness", "Status"], [...Array.from({ length: 12 }, () => ["", "Ongoing"]), ...words.map(w => ["w", w])]);
  assert.equal(warnings[0], "Skipped, no weakness description: rows 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.");
  for (const w of words) assert.ok(warnings[1].includes(`"${w} → open"`), w);
});

test("withdrawn controls and enhancement ranges are reported", () => {
  const { p, warnings } = convert(["Weakness", "Control", "Status"], [["a", "SA-12, AC-2", "Ongoing"], ["b", "SI-4(1) thru SI-4(5)", "Ongoing"], ["c", "AC-2(1) - AC-2(5)", "Ongoing"]]);
  assert.ok(p.findings.some(f => f.target["target-id"] === "sa-12_obj"));
  assert.ok(warnings.some(w => w.startsWith("Control withdrawn") && w.includes('"SA-12" on row 2') && !w.includes("AC-2")));
  assert.ok(warnings.some(w => w.startsWith("Part of the control cell") && w.includes("row 3") && w.includes("row 4")));
});

test("200 rows with the same habit make one note, and file-wide notes come first", () => {
  const rows = Array.from({ length: 200 }, (_, i) => [`w${i}`, "CCI-000366", i === 150 ? "" : "Ongoing", "TBD"]);
  const { warnings } = convert(["Weakness", "Control", "Status", "Due Date"], rows, {});
  assert.equal(warnings.length, 4);
  assert.match(warnings[0], /^No system ID/);
  assert.equal(warnings[1], "No status, set to open: row 152.");
  assert.match(warnings[2], /"TBD" on rows 2, 3, 4, 5, 6, 7 and 194 more\.$/);
});

test("no control is invented from STIG, SRG, CCI or KB numbers", () => {
  for (const s of ["SRG-OS-000480", "SRG-OS-000480-GPOS-00227", "SV-230221r858734_rule", "WN10-CC-000050", "KB-5001330", "XX-9", "AC-99", "AC-0", "AC-26", "PT-9", "3.1.1", "V-230221", "APSC-DV-000160", "AC-200"])
    assert.deepEqual(parseControls(s), [], s);
  assert.deepEqual(parseControls("NIST SP-800 AC-2"), ["ac-2"]);
  assert.deepEqual(parseControls("NIST SP 800-53 Rev 5 AC-2"), ["ac-2"]);
});

test("control cells: several enhancements, dotted form, part letters; anything unread is reported", () => {
  assert.deepEqual(parseControlCell("AC-2(1)(a)"), { controls: ["ac-2.1"], leftover: "", procedures: [] });
  assert.deepEqual(parseControls("AC-2(1),(3)"), ["ac-2.1", "ac-2.3"]);
  assert.deepEqual(parseControls("AC-2(1)(3), SI-4"), ["ac-2.1", "ac-2.3", "si-4"]);
  assert.deepEqual(parseControlCell("AC-1.1"), { controls: ["ac-1"], leftover: "", procedures: ["AC-1.1"] }); // an eMASS assessment procedure, not an enhancement
  assert.deepEqual(parseControlCell("AC-2(1).1, AC-3"), { controls: ["ac-2.1", "ac-3"], leftover: "", procedures: ["AC-2(1).1"] });
  assert.deepEqual(parseControlCell("AC-2.1.3"), { controls: ["ac-2"], leftover: "", procedures: ["AC-2.1.3"] });
  assert.deepEqual(parseControlCell("AC-2(99)"), { controls: ["ac-2"], leftover: "AC-2(99)", procedures: [] });
  assert.deepEqual(parseControls("AC-25, SA-8(33), SI-23, SR-12"), ["ac-25", "sa-8.33", "si-23", "sr-12"]);
  assert.deepEqual(parseControls("AC-2(1) & (3) and (4), AC-3(0)"), ["ac-2.1", "ac-2.3", "ac-2.4", "ac-3"]);
  assert.deepEqual(parseControlCell("AU-7 a 1, AC-1 a 2; IA-5 (1) (c), CM-6 b"), { controls: ["au-7", "ac-1", "ia-5.1", "cm-6"], leftover: "", procedures: [] });
  // Every way DISA's control list writes parts, as seen in published STIG output.
  for (const [cell, id] of Object.entries({ "CM-7b": "cm-7", "AC-2(3) (d)": "ac-2.3", "IA-5(1) (a)": "ia-5.1", "IA-5(2) (b) (1)": "ia-5.2", "IA-5(2)(a)(2)": "ia-5.2", "AU-12c 1": "au-12", "AU-12 c. 1.": "au-12", "AC-1 a 1 (a)": "ac-1" }))
    assert.deepEqual(parseControls(cell), [id], cell);
  assert.deepEqual(parseControls("AC-2(1)(a), (3)"), ["ac-2.1", "ac-2.3"]);
  assert.equal(parseControlCell("AC-2 a 1 and 7").leftover, "and 7");
  assert.equal(parseControlCell("AC-17 Remote Access to Systems").leftover, "");
  assert.equal(parseControlCell("AC-2, 4, 6").leftover, "4, 6");
  assert.ok(parseControlCell("AC-1 through AC-6").leftover);
  assert.equal(parseControlCell("AC-2 - Account Management; IA-2").leftover, "");
  const { p, warnings } = convert(["Weakness", "Control", "Status"], [["a", "AC-2(1)(a), 3.1.5, CCI-000366", "Ongoing"]]);
  assert.deepEqual(propsOf(p["poam-items"][0], "control-reference"), ["AC-2(1)(a), 3.1.5, CCI-000366"]);
  assert.ok(warnings.some(w => w.includes("3.1.5, CCI-000366")));
});

test("unmatched columns are kept as properties and reported; Description beats Title", () => {
  const h = ["Title", "Description", "Control", "Status", "Predisposing Conditions", "Empty"];
  const { p, warnings } = convert(h, [["Short", "The long description", "AC-2", "Ongoing", "Flat network", ""]]);
  const item = p["poam-items"][0];
  assert.equal(item.description, "The long description");
  assert.deepEqual(propsOf(item, "column-title"), ["Short"]);
  assert.deepEqual(propsOf(item, "column-predisposing-conditions"), ["Flat network"]);
  assert.deepEqual(warnings, ["Columns with no matching field, kept as extra properties: Title, Predisposing Conditions."]);
  const off = buildPoam([["Short", "Long", "AC-2", "Ongoing", "Flat network", ""]], autoMap(h), { systemId: "1" }, FIXED_NOW, 2, h, false);
  assert.ok(!JSON.stringify(off.doc).includes("Flat network"));
  assert.match(off.warnings[0], /left out of the file: Title, Predisposing Conditions/);
});

test("a date cell that says more than a date keeps its text", () => {
  const due = cell => { const { p, warnings } = convert(["Weakness", "Status", "Due Date"], [["w", "Ongoing", cell]]); return [p.risks[0].deadline?.slice(0, 10), propsOf(p["poam-items"][0], "source-completion-date")[0], warnings.length]; };
  assert.deepEqual(due("12/31/2026"), ["2026-12-31", undefined, 0]);
  assert.deepEqual(due("12/31/2026 0:00"), ["2026-12-31", undefined, 0]);
  assert.deepEqual(due("June 30, 2027"), ["2027-06-30", undefined, 0]);
  assert.deepEqual(due("10/01/2026 extended to 12/31/2026"), ["2026-12-31", "10/01/2026 extended to 12/31/2026", 1]);
  assert.deepEqual(due("Q4 FY27 after ATO"), [undefined, "Q4 FY27 after ATO", 1]);
  for (const [cell, date] of Object.entries({ "12/31/2026 (estimate)": "2026-12-31", "10/01/2026-12/31/2026": "2026-12-31", "2026-10-01/2026-12-31": "2026-12-31", "10/01/2026 extended to Q2 FY27": "2026-10-01",
    "10.01.2026 extended to 12.31.2026": "2026-01-10", "12/31/2026 (was 10/1/2026)": "2026-12-31", "Moved from 12/31/2026 to 10/01/2026": "2026-10-01" })) assert.deepEqual(due(cell), [date, cell, 1]);
  assert.deepEqual(due("31.12.2026"), ["2026-12-31", undefined, 0]);
});

test("long text is shortened in titles only; Description beats Title in either order; late extra cells are kept", () => {
  const long = "x".repeat(500);
  const { p } = convert(["Description", "Title", "Status"], [[long, "Short", "Ongoing"], ...Array(1200).fill(["w", "", "Ongoing"]), ["w", "", "Ongoing", "spilled cell"]]);
  assert.equal(p["poam-items"][0].title.length, 200);
  assert.equal(p["poam-items"][0].description, long);
  assert.deepEqual(propsOf(p["poam-items"].at(-1), "column-4"), ["spilled cell"]);
});

test("hostile cells don't hang the page", () => {
  const start = Date.now(), n = 100000;
  for (const s of [`é ${"a".repeat(n)}`, `milestone${" ".repeat(n)}x`, ",".repeat(n), `AC-2${"(".repeat(n)}`, ":".repeat(n), "1/".repeat(n), `AC-2 ${", ".repeat(n)}x`]) { decodeText(Uint8Array.from(Buffer.from(s, "latin1"))); parseMilestones(s); parseControlCell(s); readStatus(s); extractSystemInfo([[s]]); autoMap([s]); parseCSV(s); }
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});

test("closed items claim no unsatisfied control, but the viewer still shows it", () => {
  const { doc, p } = convert(["ID", "Weakness", "Control", "Status"], [["1", "Banner missing", "AC-8", "Completed"], ["2", "Patches", "SI-2", "Ongoing"]]);
  assert.deepEqual(p.findings.map(f => f.target["target-id"]), ["si-2_obj"]);
  assert.deepEqual(summarizePoam(doc).rows.map(r => r.controls), [["AC-8"], ["SI-2"]]);
});

test("impact and threat text both survive; date found is used as collected", () => {
  const { p } = convert(["Weakness", "Threat Description", "Impact Description", "Date Found", "Status"], [["w", "Insider steals hashes", "Loss of admin control", "10/01/2026", "Ongoing"], ["x", "", "", "", "Ongoing"]]);
  assert.match(p.risks[0].statement, /Loss of admin control[\s\S]*Insider steals hashes/);
  assert.equal(p.observations[0].collected, "2026-10-01T00:00:00Z");
  assert.equal(p.observations[0].remarks, undefined);
  assert.match(p.observations[1].remarks, /no collection date/);
});

test("a missing system ID is reported", () => {
  assert.ok(convert(["Weakness", "Status"], [["w", "Ongoing"]], {}).warnings.some(w => w.startsWith("No system ID")));
  assert.ok(!convert(["Weakness", "Status"], [["w", "Ongoing"]]).warnings.some(w => w.startsWith("No system ID")));
});

test("dates: full month names, short years, dashes, dots, military; US order for slashes", () => {
  const expected = { "June 30, 2027": "2027-06-30", "December 31, 2026": "2026-12-31", "15-March-2027": "2027-03-15", "15-Mar-27": "2027-03-15", "12-31-2026": "2026-12-31",
    "2026/12/31": "2026-12-31", "31DEC2026": "2026-12-31", "31.12.2026": "2026-12-31", "05/06/2026": "2026-05-06", "Sept 5, 2026": "2026-09-05", "May 1, 2027": "2027-05-01" };
  for (const [s, d] of Object.entries(expected)) assert.equal(parseDate(s), d, s);
  for (const s of ["25/12/2026", "12 apps 2026", "Marble 3, 2026", "13/13/2026"]) assert.equal(parseDate(s), null, s);
});

test("milestones: latest date wins, numbered lists split, a date line stays with its milestone", () => {
  const one = s => parseMilestones(s);
  assert.equal(one("Start 10/01/2026, complete 12/31/2026")[0].date, "2026-12-31");
  assert.equal(one("Start 10/01/2026, complete 12/31/2026")[0].ambiguous, false);
  assert.deepEqual(one("Order 10/01/2026, install 12/31/2026").map(m => [m.date, m.ambiguous]), [["2026-12-31", true]]);
  assert.deepEqual(one("10/01/2026 Order HW\n11/15/2026 Test\n12/31/2026 Deploy").map(m => m.date), ["2026-10-01", "2026-11-15", "2026-12-31"]);
  assert.equal(one("Milestone 1: Migrate\n- build server\n- cut over\nCompletion Date: 12/31/2026").length, 1);
  assert.equal(one("Complete 12/31/2026, kickoff was 10/01/2026")[0].date, "2026-12-31"); // the latest, not the last
  for (const s of ["Completion Date: 10/01/2026 extended to 12/31/2026", "Complete by 10/01/2026 (slipped to 12/31/2026)", "Testing completed 10/01/2026, deploy 12/31/2026", "Due to outage on 10/01/2026 work moves to 12/31/2026"])
    assert.deepEqual(one(s).map(m => [m.date, m.ambiguous]), [["2026-12-31", true]], s);
  assert.equal(one("Start Date: 10/01/2026 Completion Date: 12/31/2026")[0].ambiguous, false);
  assert.equal(one("Complete 12/31/2026, kickoff 10/01/2026")[0].date, "2026-12-31");
  assert.equal(one("Order 10/01/2026, again 10/01/2026")[0].ambiguous, false);
  assert.equal(one("Milestone 1: Migrate\nneeds a change window\nMilestone 2: Test").length, 2);
  assert.deepEqual(one("Deploy patches\n12/31/2026").map(m => m.date), ["2026-12-31"]);
  assert.equal(one("Upgrade Java 8.1.2021 on hosts")[0].date, null);
  assert.equal(one("Patch 12 apps 2026-12-01")[0].date, "2026-12-01");
  assert.deepEqual(one("1) Test 11/15/2026; 2) Deploy 12/31/2026").map(m => m.date), ["2026-11-15", "2026-12-31"]);
  const two = one("Milestone 1: Test patches\nCompletion Date: 11/15/2026\nMilestone 2: Deploy\nCompletion Date: December 31, 2026");
  assert.deepEqual(two.map(m => m.date), ["2026-11-15", "2026-12-31"]);
  const { warnings } = convert(["Weakness", "Milestones", "Status"], [["w", "Someday", "Ongoing"]]);
  assert.ok(warnings.some(w => w === "Milestone with no readable date (the text is kept): row 2."));
});

test("CSV: a quote inside text is a character; an unclosed quote is flagged; semicolons, tabs and sep= work", () => {
  const rows = parseCSV('ID,Weakness,Control,Status\n1,Rack 19" switch has no banner,AC-8,Ongoing\n2,b,AC-2,Ongoing\n');
  assert.equal(rows.length, 3);
  assert.equal(rows[1][1], 'Rack 19" switch has no banner');
  assert.equal(rows.badQuoteLine, undefined);
  assert.equal(parseCSV('ID,Weakness\n1,ok\n2,"never ends\n3,x\n').badQuoteLine, 3);
  assert.equal(parseCSV('ID,Weakness\n1,"open,x\n2,b\n3,"third,y\n').badQuoteLine, 2);
  assert.equal(parseCSV('a,"b" ,"c ""d"" e"\n').badQuoteLine, undefined);
  const semi = parseCSV('ID;Description;Control;Status\n1;"a, b, c, d, e";AC-2;Ongoing\n2;x, y, z, q, r;AC-3;Ongoing\n');
  assert.deepEqual(semi[2], ["2", "x, y, z, q, r", "AC-3", "Ongoing"]);
  assert.deepEqual(parseCSV("sep=;\na;b\n"), [["a", "b"]]);
  assert.deepEqual(parseCSV("ID|Weakness|Status\n1|x|Open\n")[1], ["1", "x", "Open"]);
  assert.deepEqual(parseCSV('"a,b,c,d";x;y\n"e,f,g,h";z;w\n')[1], ["e,f,g,h", "z", "w"]); // no known names: commas in quotes don't count
  assert.deepEqual(parseCSV('a,  "b, c"\n')[0], ["a", "b, c"]);
  assert.equal(parseCSV('a,b\r\n1,2\r\n3,"open\r\n').badQuoteLine, 3);
  assert.deepEqual(parseCSV("ID\tWeakness\tStatus\n1\tx\tOpen\n")[1], ["1", "x", "Open"]);
});

test("text decoding: UTF-8, UTF-16 and Excel's old Windows and Mac encodings", () => {
  const decode = bytes => { const { text, encoding } = decodeText(Uint8Array.from(Buffer.from(bytes, "latin1"))); return [text, encoding]; };
  assert.deepEqual(decode("Server\xd5s rack \xd0 \xd2unlocked\xd3, caf\x8e"), ["Server’s rack – “unlocked”, café", "macintosh"]); // bytes saved by Excel for Mac 16
  assert.deepEqual(decode("a,b\r1,\xa5\r"), ["a,b\r1,•\r", "macintosh"]); // Mac line endings
  for (const [bytes, text] of Object.entries({
    "Server\x92s rack \x96 \x93unlocked\x94, caf\xe9": "Server’s rack – “unlocked”, café", "Patching is delayed\x97vendor support ended": "Patching is delayed—vendor support ended",
    "NO SE APLIC\xd3 EL PARCHE\nSE DETECT\xd3 SOFTWARE": "NO SE APLICÓ EL PARCHE\nSE DETECTÓ SOFTWARE", "CONFIGURACI\xd3N, SEG\xdaN, ESPA\xd1A": "CONFIGURACIÓN, SEGÚN, ESPAÑA", "Prioridad 1 \xa1Urgente!": "Prioridad 1 ¡Urgente!", "\x86see annex": "†see annex", "see note\x87": "see note‡",
    "The client\x96server link isn\x92t encrypted": "The client–server link isn’t encrypted", "POC: \xd3scar Ruiz": "POC: Óscar Ruiz", "POC: \xc9mile": "POC: Émile", "a\xa0b": "a\u00a0b", "\xa7 5.2, 10 \xb0C, \x80500": "§ 5.2, 10 °C, €500",
  })) assert.deepEqual(decode(bytes), [text, "windows-1252"]);
  for (const [bytes, text] of Object.entries({ "within \xb3 30 days": "within ≥ 30 days", "\xdb500": "€500", "Fu\xa7": "Fuß", "10 \xa1C": "10 °C" })) assert.deepEqual(decode(bytes), [text, "macintosh"]);
  assert.deepEqual(decodeText(Uint8Array.from(Buffer.from("ok,Server\x92s,caf\xe9 x", "latin1"))).sample, ["Server’s", "café"]);
  assert.deepEqual(decodeText(new TextEncoder().encode("é–").buffer), { text: "é–", encoding: "utf-8" });
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00]).buffer).text, "A");
});

test("system name and ID come from title rows, in one cell or two", () => {
  assert.deepEqual(extractSystemInfo([["System Name: ALPHA"], ["eMASS System ID: 111"]]), { systemName: "ALPHA", systemId: "111", marking: "" });
  assert.deepEqual(extractSystemInfo([["System / Project Name:", "REAL SYS", "Exported By:", "J Doe", "System ID:", "4455"]]), { systemName: "REAL SYS", systemId: "4455", marking: "" });
  assert.deepEqual(extractSystemInfo([["System ID:", "", "System Name:", "FOO"]]), { systemName: "FOO", systemId: "", marking: "" });
  assert.deepEqual(extractSystemInfo([["System Name: FOO, System ID: 44"]]), { systemName: "FOO", systemId: "44", marking: "" });
  assert.deepEqual(extractSystemInfo([["***** UNCLASSIFIED//EXAMPLE *****"], ["DoD IT Registration No:", "", "", "5050"]]), { systemName: "", systemId: "5050", marking: "UNCLASSIFIED//EXAMPLE" });
  for (const word of MARKING_WORDS) assert.equal(extractSystemInfo([[`*** ${word} ***`]]).marking, word);
  assert.equal(extractSystemInfo([["Plan for an unclassified system"]]).marking, "");
  assert.deepEqual(extractSystemInfo([["POA&M"]]), { systemName: "", systemId: "", marking: "" });
});

test("viewer: an item with any open risk isn't shown as closed", () => {
  const risk = (uuid, status, deadline) => ({ uuid, status, deadline });
  const doc = { "plan-of-action-and-milestones": { risks: [risk("a", "closed", "2026-01-01T00:00:00Z"), risk("b", "open", "2020-01-01T00:00:00Z")], "poam-items": [{ title: "t", "related-risks": [{ "risk-uuid": "a" }, { "risk-uuid": "b" }] }] } };
  const [r] = summarizePoam(doc).rows;
  assert.equal(r.status, "open");
  assert.equal(r.overdue, true);
});

// ---------------------------------------------------------------- published layouts (made-up content)

// The eMASS import template: marking and title rows, a blank duplicate description column, and one row per
// milestone and per milestone change. Layout from the template in https://github.com/mitre/ckl2POAM.
const EMASS = ["Control Vulnerability Description", "POA&M Item ID", "Control Vulnerability Description", "Security Control Number (NC/NA controls only)", "Office/Org", "Security Checks", "Resources Required",
  "Scheduled Completion Date", "Milestone with Completion Dates", "Milestone Changes", "Source Identifying Vulnerability ", "Status", "Comments", " Raw Severity", "Mitigations", "Severity", "Relevance of Threat", "Likelihood", "Impact", "Impact Description", "Residual Risk Level", "Recommendations"];
const emassRow = cells => EMASS.map((_, i) => cells[i] ?? "");
const asCSV = rows => rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n");
function fromCSV(text) {
  const rows = parseCSV(text), h = findHeaderRow(rows), data = rows.slice(h + 1), map = autoMap(rows[h], data);
  const r = buildPoam(data, map, extractSystemInfo(rows.slice(0, h)), FIXED_NOW, h + 2, rows[h]);
  assert.ok(validate(r.doc), JSON.stringify(validate.errors));
  return { ...r, p: r.doc["plan-of-action-and-milestones"], rows: summarizePoam(r.doc).rows };
}

test("eMASS import template layout", () => {
  const { p, rows, warnings, stats } = fromCSV(asCSV([
    emassRow({ 0: "***** UNCLASSIFIED//EXAMPLE *****" }), emassRow({ 0: "Date Exported:", 3: "2/20/2026" }), emassRow({ 0: "Exported By:", 3: "Pat Example" }), emassRow({ 0: "DoD Component:" }),
    emassRow({ 0: "System / Project Name:", 3: "Example System", 9: "POC Phone:", 10: "555-0100" }), emassRow({ 0: "DoD IT Registration No:", 3: "4242" }), EMASS,
    emassRow({ 1: "1", 2: "Accounts not reviewed", 3: "AC-2", 7: "11/23/2026", 8: "Write procedure 10/25/2026", 9: "Moved to 10/30/2026", 11: "Ongoing" }),
    emassRow({ 8: "Train staff 10/31/2026", 9: "Moved to 11/10/2026" }), emassRow({ 8: "Review accounts 11/5/2026" }), emassRow({}), emassRow({}),
    emassRow({ 1: "2", 2: "No policy", 3: "SA-1.4", 11: "Risk Accepted 11/13/2026", 12: "Accepted by AO" }),
    emassRow({ 1: "3", 2: "System-level item", 8: "Done 10/17/2026", 11: "Completed 11/13/2026" })]));
  assert.deepEqual(rows.map(r => [r.id, r.controls.join(), r.status, r.milestones]), [["1", "AC-2", "remediating", 3], ["2", "SA-1", "deviation-approved", 0], ["3", "", "closed", 1]]);
  assert.deepEqual(p.risks[0].remediations[0].tasks.map(x => x.timing["on-date"].date.slice(0, 10)), ["2026-10-25", "2026-10-31", "2026-11-05"]);
  assert.equal(p.risks[0].remediations[0].remarks, "Milestone changes: Moved to 10/30/2026\nMoved to 11/10/2026");
  assert.deepEqual([p["system-id"].id, propsOf(p.metadata, "system-name")[0], propsOf(p.metadata, "marking")[0]], ["4242", "Example System", "UNCLASSIFIED//EXAMPLE"]);
  assert.equal(stats.skipped, 0);
  assert.deepEqual(warnings, ['Read as an eMASS assessment procedure, so the finding names its control (the full cell is kept): "SA-1.4" on row 13.']);
});

test("eMASS export layout as STIG Manager writes it: Milestone ID column, item cells repeated per milestone", () => {
  const h = ["POA&M Item ID", "Control Vulnerability Description", "Controls / APs", "Status", "Scheduled Completion Date", "Milestone ID", "Milestone with Completion Dates", "Predisposing Conditions", "Resulting Residual Risk after Proposed Mitigations"];
  const { p, rows, warnings } = fromCSV(asCSV([h,
    ["7", "Weak ciphers", "SC-8", "Ongoing", "12/31/2026", "71", "Test 11/1/2026", "Flat network", "Low"],
    ["7", "Weak ciphers", "SC-8", "Ongoing", "12/31/2026", "72", "Deploy 12/1/2026", "Flat network", "Low"],
    ["8", "Weak ciphers", "SC-8", "Ongoing", "12/31/2026", "81", "Deploy 12/1/2026", "", "Low"],
    ["", "Weak ciphers", "SC-8", "Ongoing", "12/31/2026", "", "Deploy 12/1/2026", "", "Low"]]));
  assert.deepEqual(rows.map(r => [r.id, r.milestones]), [["7", 2], ["8", 1], ["", 1]]); // same text without an ID is a separate item
  assert.deepEqual(propsOf(p["poam-items"][0], "column-milestone-id"), ["71", "72"]);
  assert.deepEqual(propsOf(p["poam-items"][0], "column-predisposing-conditions"), ["Flat network"]);
  assert.deepEqual(warnings.map(w => w.split(/[.:]/)[0]), ["No system ID", "Columns with no matching field, kept as extra properties"]);
});

const tasksByItem = p => Object.fromEntries(p["poam-items"].map(i => [i.title, (p.risks.find(r => r.uuid === i["related-risks"][0]["risk-uuid"]).remediations[0].tasks || []).map(x => x.description)]));

test("a stray note in the template's blank duplicate column changes nothing", () => {
  const items = Array.from({ length: 30 }, (_, i) => emassRow({ 1: `${i + 1}`, 2: `Weakness ${i + 1}`, 3: "AC-2", 11: "Ongoing" }));
  items[4][0] = "see ISSM";
  const { rows, p } = fromCSV(asCSV([EMASS, ...items, emassRow({ 0: "***** UNCLASSIFIED//EXAMPLE *****" })]));
  assert.equal(rows.length, 30);
  assert.equal(rows[4].title, "Weakness 5");
  assert.ok(JSON.stringify(p["poam-items"][4]).includes("see ISSM"));
});

test("column choice: a nearly empty column is passed over, and of two same-named columns the fuller wins", () => {
  const titles = Array.from({ length: 30 }, (_, i) => [i === 3 ? "stray" : "", `Weakness ${i}`]);
  assert.equal(autoMap(["Description", "Title"], titles).weakness, 1);
  assert.equal(autoMap(["Description", "Title"], titles.map(([, b]) => ["Full text", b])).weakness, 0);
  assert.equal(autoMap(["Status", "Status"], [["Ongoing", "Ongoing"], ["", "Completed"]]).status, 1);
});

test("a blank description falls back to the title, but a footer never becomes an item", () => {
  const rows = Array.from({ length: 20 }, (_, i) => [`${i + 1}`, `Title ${i + 1}`, i < 3 ? `Description ${i + 1}` : "", "Ongoing"]);
  const { p, warnings, stats } = convert(["ID", "Title", "Description", "Status"], [...rows, ["", "Total: 20", "", ""]]);
  assert.deepEqual([stats.items, stats.skipped], [20, 1]);
  assert.deepEqual([p["poam-items"][0].description, p["poam-items"][19].description], ["Description 1", "Title 20"]);
  assert.ok(warnings.some(w => w.startsWith("Description blank") && w.includes('"Title" on rows 5, 6') && w.includes("21")));
  for (const [h, row] of [[["ID", "Title", "Description", "Status"], ["Total:", "2", "", ""]], [["ID", "Title", "Description", "Status"], ["AC", "Access Control", "", ""]]])
    assert.equal(convert(h, [["1", "Old accounts", "Accounts are not reviewed", "Ongoing"], row]).stats.items, 1, row[0]);
  const ranked = convert(["ID", "Title", "Description", "Vulnerability Description", "Status"], [["1", "t", "full", "", "Ongoing"], ["2", "t", "full", "best", "Ongoing"]]);
  assert.deepEqual(ranked.p["poam-items"].map(i => i.description), ["full", "best"]);
  for (const h of [["Vuln ID", "Title", "Description", "Severity"], ["Due Date", "Title", "Description", "Comments"]]) // no ID, control or status column at all
    assert.equal(convert(h, Array.from({ length: 20 }, (_, i) => [`V-${i}`, `T${i}`, i < 3 ? "d" : "", "High"])).stats.items, 20, h[0]);
});

test("a column left out of the file is never used as the weakness", () => {
  const h = ["ID", "Title", "Description", "Status"], rows = [["1", "SENSITIVE ONE", "First description", "Ongoing"], ["2", "SENSITIVE TWO", "", "Ongoing"]];
  const { doc, warnings } = buildPoam(rows, autoMap(h, rows), { systemId: "1" }, FIXED_NOW, 2, h, false);
  assert.ok(!JSON.stringify(doc).includes("SENSITIVE"));
  assert.ok(warnings.includes("Skipped, no weakness description: row 3."), warnings.join("|"));
});

test("column choice looks only at rows that start an item", () => {
  const one = fromCSV(asCSV([EMASS, emassRow({ 1: "1", 2: "Real weakness", 3: "AC-2", 11: "Ongoing" }), emassRow({ 0: "***** UNCLASSIFIED//EXAMPLE *****" })]));
  assert.deepEqual(one.rows.map(r => r.title), ["Real weakness"]);
  const many = convert(["ID", "Weakness", "Status", "Scheduled Completion Date", "Milestones", "Completion Date"], Array.from({ length: 12 }, (_, i) => (i ? ["", "", "", "", `step ${i}`, `1/${i}/2027`] : ["1", "w", "Ongoing", "12/31/2027", "start", "1/1/2027"])));
  assert.equal(many.p.risks[0].deadline, "2027-12-31T00:00:00Z");
  assert.equal(many.p.risks[0].remediations[0].tasks.length, 12);
  const hosts = fromCSV(asCSV([EMASS, ...Array.from({ length: 10 }, (_, i) => emassRow({ 0: { 2: "see ISSM", 5: "ask Bob" }[i], 1: `${i}`, 2: "Missing patch", 3: "SI-2", 11: "Ongoing" }))]));
  assert.deepEqual(hosts.rows.map(r => r.title), Array(10).fill("Missing patch"));
  const basic = fromCSV(asCSV([EMASS, ...["a", "b", "c"].map((w, i) => emassRow({ 0: "Example marking", 1: `${i}`, 2: `Weakness ${w}`, 11: "Ongoing" }))]));
  assert.deepEqual(basic.rows.map(r => r.title), ["Weakness a", "Weakness b", "Weakness c"]);
  const gap = fromCSV(asCSV([EMASS, ...Array.from({ length: 12 }, (_, i) => emassRow({ 0: "Example marking", 1: `${i}`, 2: i === 5 ? "" : `Weakness ${i}`, 11: "Ongoing" }))])); // fuller, but says nothing
  assert.deepEqual([gap.stats.items, gap.rows[0].title], [11, "Weakness 0"]);
  const noted = fromCSV(asCSV([EMASS, emassRow({ 1: "1", 2: "Real weakness", 11: "Ongoing" }), emassRow({ 0: "see ISSM", 1: "2", 11: "Ongoing" })]));
  assert.deepEqual([noted.rows.map(r => r.title), noted.stats.skipped], [["Real weakness"], 1]); // a note beside a blank description isn't one
  const marked = fromCSV(asCSV([EMASS, ...["a", "b", "c"].map((w, i) => emassRow({ 0: "(MARKING)", 1: `${i}`, 2: `Weakness ${w}`, 11: "Ongoing" }))]));
  assert.deepEqual(marked.rows.map(r => r.title), ["Weakness a", "Weakness b", "Weakness c"]);
});

test("a due date beats an actual completion date, and a description beats a finding number", () => {
  const rows = Array.from({ length: 10 }, (_, i) => [`${i}`, `F-0${i}`, `Text ${i}`, "AC-2", i < 3 ? "Completed" : "Ongoing", `12/${i + 1}/2026`, i < 3 ? `10/${i + 1}/2026` : ""]);
  const { p, stats } = convert(["ID", "Finding", "Description", "Control", "Status", "Due Date", "Completion Date"], rows);
  const pick = (h, rows) => { const m = autoMap(h, rows); return [h[m.weakness], h[m.controls]]; };
  assert.deepEqual(pick(["ID", "Control", "Description", "Finding", "Status"], [["1", "AC-2", "The organization manages accounts", "Shared admin account in use", "Open"]]), ["Finding", "Control"]);
  assert.deepEqual(pick(["ID", "Security Control", "Control Number", "Weakness", "Status"], [["1", "Account Management", "AC-2", "Accounts not reviewed", "Open"]]), ["Weakness", "Control Number"]);
  assert.equal(stats.withDueDate, 10);
  assert.deepEqual([p.risks[0].deadline.slice(0, 10), p["poam-items"][0].description], ["2026-12-01", "Text 0"]);
});

test("rows that point to another item are never merged into the one above", () => {
  const ref = convert(["Ref #", "Weakness", "Control", "Status", "Milestones"], [["101", "A", "AC-2", "Ongoing", "a1"], ["102", "", "", "", "Fix 102 by 1/1/2027"]]);
  assert.deepEqual(tasksByItem(ref.p), { A: ["a1"] });
  assert.ok(ref.warnings.some(w => w.startsWith("Skipped") && w.includes("row 3")));
  const hosts = convert(["ID", "Weakness", "Control", "Status", "Milestones", "Hostname"], ["web01", "db01", "app01"].map((h, i) => ["V-1", "Missing patch", "SI-2", "Ongoing", `Patch ${i + 1}/1/2027`, h]));
  assert.deepEqual(hosts.p["poam-items"].map(i => propsOf(i, "column-hostname")[0]), ["web01", "db01", "app01"]);
  for (const h of ["Vuln ID", "Rule ID", "Plugin ID"]) {
    const v = convert([h, "Weakness", "Status", "Milestones"], [["V-100", "A", "Ongoing", "a1 1/1/2027"], ["V-200", "", "", "Fix V-200 2/1/2027"]]);
    assert.deepEqual(tasksByItem(v.p), { A: ["a1 1/1/2027"] }, h);
    assert.ok(v.warnings.some(w => w.startsWith("Skipped") && w.includes("row 3")), h);
  }
  for (const id of ["", "1"]) { // a Security Checks list that continues down the milestone rows
    const list = convert(["POA&M Item ID", "Weakness", "Control", "Security Checks", "Status", "Milestones"], [["1", "W", "AC-2", "SV-1", "Ongoing", "m1"], [id, "", "", "SV-2", "", "m2"], ["", "", "", "", "", "m3"]]);
    assert.deepEqual(tasksByItem(list.p), { "1: W": ["m1", "m2", "m3"] });
    assert.ok(JSON.stringify(list.p["poam-items"][0]).includes("SV-2"));
  }
  const shared = convert(["ID", "Weakness", "Status", "Milestones"], [["1", "a", "Ongoing", "x"], ["1", "b", "Ongoing", "y"]]);
  assert.deepEqual(tasksByItem(shared.p), { "1: a": ["x"], "1: b": ["y"] });
});

test("a milestone row with its own date or comment still joins, and the extra cell is kept and reported", () => {
  const { p, warnings } = convert(["ID", "Weakness", "Status", "Scheduled Completion Date", "Milestones", "Comments"], [["1", "a", "Ongoing", "12/31/2026", "Plan", "first"], ["", "", "", "11/1/2026", "Fix 11/1/2026", ""], ["", "", "", "", "Verify 12/1/2026", "ask Pat"], ["", "", "", "", "Close 12/2/2026", ""]]);
  assert.deepEqual(tasksByItem(p), { "1: a": ["Plan", "Fix 11/1/2026", "Verify 12/1/2026", "Close 12/2/2026"] });
  assert.equal(p.risks[0].deadline, "2026-12-31T00:00:00Z");
  assert.ok(JSON.stringify(p["poam-items"][0]).includes("ask Pat"));
  assert.ok(warnings.some(w => w.startsWith("Milestone row added") && w.includes("row 3") && w.includes("row 4")));
});

test("milestone rows under a skipped item are reported, not given to another item", () => {
  const { p, warnings } = convert(["ID", "Weakness", "Status", "Milestones"], [["1", "a", "Ongoing", "x 1/1/2027"], ["2", "", "Ongoing", "y 1/1/2027"], ["", "", "", "z 1/1/2027"], ["3", "c", "Ongoing", "w 1/1/2027"]]);
  assert.deepEqual(tasksByItem(p), { "1: a": ["x 1/1/2027"], "3: c": ["w 1/1/2027"] });
  assert.ok(warnings.some(w => w.startsWith("Skipped, no weakness description, but it has milestones") && w.includes("rows 3, 4")), warnings.join("|"));
});

test("FedRAMP template columns; no Status column is one note, not one per row", () => {
  const { p, warnings } = convert(["POAM ID", "Controls", "Weakness Name", "Weakness Description", "Weakness Detector Source", "Weakness Source Identifier", "Asset Identifier", "Point of Contact", "Remediation Plan", "Original Detection Date", "Scheduled Completion Date", "Original Risk Rating", "Adjusted Risk Rating", "CVE"],
    [["V-1", "RA-5, SC-13", "Old library", "The host runs an old library", "Nessus scan", "19506", "web01", "Pat", "Patch it", "11/11/2026", "12/31/2026", "High", "Moderate", "CVE-2026-0001"], ["V-2", "SI-2", "n", "d", "", "", "", "", "", "", "", "", "", ""]]);
  assert.equal(p["poam-items"][0].description, "The host runs an old library");
  assert.deepEqual([propsOf(p["poam-items"][0], "column-weakness-name"), propsOf(p.risks[0], "raw-severity"), propsOf(p.risks[0], "severity")], [["Old library"], ["High"], ["Moderate"]]);
  assert.equal(p.observations[0].collected, "2026-11-11T00:00:00Z");
  assert.equal(warnings[0], "No status column, so every item is set to open.");
  assert.ok(!warnings.some(w => w.startsWith("No status, set")));
});

test("Marine Corps MCCAST columns", () => {
  const map = autoMap(["Name", "Date Identified", "Source Identifying Weakness", "POAM Status", "Estimated Completion Date", "Vulnerability Library (Rule_ID)", "Allocated Control (Allocated Control ID)", "Weaknesses", "Mitigation", "Comments", "Affected Hardware"]);
  assert.deepEqual(map, { detected: 1, source: 2, status: 3, dueDate: 4, checks: 5, controls: 6, weakness: 7, mitigations: 8, comments: 9, devices: 10 });
});

// ---------------------------------------------------------------- exact output

// The schema accepts a file with missing or swapped fields, so compare the whole result to a checked copy.
// After an intended change: UPDATE_EXPECTED=1 npm test, then read the diff of tests/expected/ before committing.
const normalize = value => {
  const seen = new Map();
  return JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, u => {
    if (!seen.has(u)) seen.set(u, `uuid-${seen.size + 1}`);
    return seen.get(u);
  }));
};
function matchesExpected(name, value) {
  const file = new URL(`expected/${name}.json`, import.meta.url);
  if (process.env.UPDATE_EXPECTED) writeFileSync(file, JSON.stringify(normalize(value), null, 2) + "\n");
  assert.deepEqual(normalize(value), JSON.parse(readFileSync(file, "utf8")));
}

test("the sample converts to exactly the expected file", () => {
  const { doc, warnings, stats } = convertSample();
  matchesExpected("sample", { doc, warnings, stats });
});

test("every field lands in its own place", () => {
  const headers = FIELDS.map(f => f.aliases[0]);
  const special = { controls: "AC-2(1), SI-4", status: "Ongoing", dueDate: "12/31/2026", detected: "10/01/2026", milestones: "Milestone 1: first 11/15/2026\nMilestone 2: second 12/15/2026", source: "ACAS scan" };
  const row = FIELDS.map(f => special[f.key] ?? `value of ${f.key}`);
  const noMilestones = FIELDS.map(f => ({ ...special, milestones: "", source: "Interview", status: "Risk Accepted" })[f.key] ?? `second ${f.key}`);
  const { doc, warnings, stats } = convert(headers, [row, noMilestones], { systemName: "Sys", systemId: "42", organization: "Org", version: "2.0" });
  assert.deepEqual(warnings, []);
  const text = JSON.stringify(doc);
  for (const f of FIELDS) if (!special[f.key]) assert.ok(text.includes(`value of ${f.key}`), `${f.key} is missing from the output`);
  matchesExpected("all-fields", { doc, stats });
});

test("viewer rows: status, severity, deadline and overdue", () => {
  const { doc } = convert(["ID", "Weakness", "Status", "Severity", "Raw Severity", "Due Date"], [
    ["1", "late", "Ongoing", "High", "CAT I", "01/01/2020"], ["2", "late but closed", "Closed", "", "CAT II", "01/01/2020"], ["3", "future", "Not Started", "Low", "", "01/01/2099"]]);
  assert.deepEqual(summarizePoam(doc).rows.map(r => [r.id, r.status, r.severity, r.deadline, r.overdue]), [
    ["1", "remediating", "High", "2020-01-01", true], ["2", "closed", "CAT II", "2020-01-01", false], ["3", "open", "Low", "2099-01-01", false]]);
});

test("viewer survives malformed files", () => {
  const p = x => ({ "plan-of-action-and-milestones": x });
  for (const bad of [{}, { "poam-items": null }, { "poam-items": "x" }, { "poam-items": [null, 3, {}] }, { metadata: { title: 5, "last-modified": 7 }, "poam-items": [{ props: [{ name: "poam-item-id", value: 9 }], "related-risks": {} }] }, { risks: [{ uuid: "a", status: {}, deadline: 4, remediations: [null, { tasks: 1 }] }], "poam-items": [{ "related-risks": [{ "risk-uuid": "a" }] }] }])
    assert.doesNotThrow(() => summarizePoam(p(bad)), JSON.stringify(bad));
});

test("header row: found below long title blocks, not mistaken for a title row", () => {
  const h = ["ID", "Weakness", "Control", "Status"];
  assert.equal(findHeaderRow([...Array(9).fill(["Title"]), h, ["1", "x", "AC-1", "Open"]]), 9);
  assert.equal(findHeaderRow([["Status", "as of today"], h]), 1);
});
