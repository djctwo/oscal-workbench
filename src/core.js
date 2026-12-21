// OSCAL Workbench — core conversion logic (no DOM; imported by tests, inlined by the build).
// Spreadsheet POA&M rows -> OSCAL 1.2.3 plan-of-action-and-milestones.

export const OSCAL_VERSION = "1.2.3";
export const TOOL_VERSION = "0.1.0";
// Namespace for properties OSCAL has no native slot for. It is written into every generated file, so it must not change between versions.
export const NS = "https://github.com/djctwo/oscal-workbench/ns";

// ---------------------------------------------------------------- reading the file

// Excel's plain "CSV" option writes Windows-1252 on Windows and Mac OS Roman on a Mac; "CSV UTF-8" writes UTF-8 and
// "Unicode text" UTF-16. The two old ones share bytes, so the file counts as Windows unless clearly Mac: byte
// patterns that make sense in one and not the other are counted over the whole file. A byte that could be either
// ("client–server" or a Mac "señor") counts for neither. A Mac closing quote is a Windows "Ó", so quotes count in pairs.
const MAC_SIGNS = /[A-Za-z]\xd5[a-z]|(?:^|[\s("])\xd2\w[^\xd2\xd3]{0,200}\xd3|\s[\xd0\xd1](?=\s)|[a-z]\xc9(?=\s|$)|[a-z][\x81\x88-\x8a\x8c-\x90\x98\x9d\x9f]|[a-z]\xa7|\xdb(?=\d)|\s[\xb2\xb3](?=\s?\d)|\d ?\xa1(?=[CF]\b)/gm;
const WINDOWS_SIGNS = /[A-Za-z]\x92[a-z]|(?:^|[\s("])\x93(?=\w)|[\w.,!?)]\x94(?=[\s.,;:)"]|$)|\s[\x96\x97](?=\s)|[a-z]\x85(?=\s|$)|[a-z][\xdf-\xf6\xf8-\xff]|[\xe0-\xf6\xf8-\xff](?=[a-z])|(?:^|\s)[\xc0-\xc8\xca-\xcf\xd6\xd8-\xda\xdc-\xde](?=[a-z])|\d ?\xb0|\x80(?=\d)|\xa0|\xa7(?=\s?\d)|[A-Z][\xc0-\xc8\xca-\xcf\xd2-\xd4\xd6\xd8-\xde](?=[A-Z])/gm;
export function decodeText(buffer) {
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(b), encoding: "utf-16" };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(b), encoding: "utf-16" };
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), encoding: "utf-8" }; }
  catch (e) { /* one of the old ones */ }
  let bytes = "";
  for (let i = 0; i < b.length; i += 8192) bytes += String.fromCharCode(...b.subarray(i, i + 8192));
  const count = re => (bytes.match(re) || []).length;
  const oldMacLines = bytes.includes("\r") && !bytes.includes("\n"); // only Mac formats end lines this way
  const encoding = oldMacLines || count(MAC_SIGNS) > count(WINDOWS_SIGNS) ? "macintosh" : "windows-1252";
  const text = new TextDecoder(encoding).decode(b);
  return { text, encoding, sample: [...new Set(text.split(/[\s",;|]+/).filter(w => /[^\x00-\x7f]/.test(w)).map(w => w.slice(0, 30)))].slice(0, 4) };
}

// Returns an array of rows. rows.badQuoteLine is the line of a quote that never closes, or that closes
// with text right behind it. Both mean rows have probably been read into one cell.
export function parseCSV(text, delim) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!delim) {
    const sep = text.match(/^sep=(.)\r?\n/i); // Excel's delimiter hint
    if (sep) { delim = sep[1]; text = text.slice(sep[0].length); }
    else delim = sniffDelimiter(text);
  }
  const rows = [];
  let row = [], field = "", inQuotes = false, justClosed = false, line = 1, quoteLine = 0, badQuoteLine = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; justClosed = true; }
      } else field += c;
    } else if (c === '"' && field.trim() === "" && !justClosed) { inQuotes = true; field = ""; quoteLine = line; } // a quote inside text (19" rack) is just a character
    else if (c === delim) { row.push(field); field = ""; justClosed = false; }
    else if (c === "\n" || c === "\r") {
      justClosed = false;
      if (c === "\r" && text[i + 1] === "\n") { i++; line++; }
      row.push(field); rows.push(row); row = []; field = "";
    } else {
      if (justClosed && c.trim() && !badQuoteLine) badQuoteLine = quoteLine;
      field += c;
    }
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  if (inQuotes && !badQuoteLine) badQuoteLine = quoteLine;
  if (badQuoteLine) rows.badQuoteLine = badQuoteLine;
  return rows;
}

// Picks the delimiter that yields the most recognized column names; if none does, the most
// frequent one outside quotes.
function sniffDelimiter(text) {
  const head = text.slice(0, 20000);
  let best = ",", bestScore = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const score = Math.max(0, ...parseCSV(head, d).slice(0, 20).map(r => r.filter(c => matchField(c)).length));
    if (score > bestScore) { best = d; bestScore = score; }
  }
  if (bestScore >= 2) return best;
  const bare = head.replace(/"(?:[^"]|"")*"/g, "").split(/\r?\n/).slice(0, 15).join("\n");
  const count = d => bare.split(d).length - 1;
  return [",", ";", "\t", "|"].reduce((a, b) => (count(b) > count(a) ? b : a));
}

// Words that start a security marking line at the top of a spreadsheet, so the marking can be carried along.
export const MARKING_WORDS = ["UNCLASSIFIED", "CUI", "CONTROLLED", "FOR OFFICIAL USE ONLY", "FOUO", "CONFIDENTIAL", "SECRET", "TOP SECRET"];
const MARKING = new RegExp(`^(?:${MARKING_WORDS.join("|")})\\b`);

// Title rows above the header: "System Name: X" in one cell, or the label and value in neighboring cells,
// and the security marking line.
export function extractSystemInfo(preRows) {
  const out = { systemName: "", systemId: "", marking: "" };
  const labels = [["systemName", /^(?:emass\s+)?system(?:\s*\/\s*project)?\s+name\s*:\s*(.*)$/i], ["systemId", /^(?:(?:emass\s+)?system\s+id|dod\s+it\s+registration\s+no\.?)\s*:\s*(.*)$/i]];
  const apart = /\r?\n|[,;|]\s*(?=(?:emass\s+)?system(?:\s*\/\s*project)?\s+(?:name|id)\s*:)/i;
  for (const row of preRows) row.forEach((cell, i) => {
    const mark = oneLine(cell).replace(/^[\s*]+|[\s*]+$/g, "");
    if (!out.marking && mark.length < 120 && MARKING.test(mark)) out.marking = mark;
    for (const part of String(cell).slice(0, 2000).split(apart)) for (const [key, re] of labels) {
      const m = part.trim().match(re);
      if (!m || out[key]) continue;
      const next = String(row.slice(i + 1).find(c => String(c).trim()) || "").trim();
      out[key] = m[1].trim() || (next.includes(":") ? "" : next); // a neighbor with a colon is another label
    }
  });
  return out;
}

// ---------------------------------------------------------------- column mapping

// Target fields. Aliases are matched against normalized header text; the eMASS POA&M
// export column names come first in each list.
export const FIELDS = [
  { key: "itemId", label: "POA&M item ID", aliases: ["poa&m item id", "poam item id", "poa&m id", "poam id", "item id", "weakness id", "id"] },
  { key: "weakness", label: "Weakness description", required: true, aliases: ["control vulnerability description", "vulnerability description", "weakness description", "weakness", "finding description", "weaknesses", "finding", "description", "title"] },
  { key: "controls", label: "Security control(s)", aliases: ["security control number (nc/na controls only)", "security control number", "security control", "control number", "control id", "allocated control (allocated control id)", "controls", "control", "controls/aps"] },
  { key: "org", label: "Office / org (POC)", aliases: ["office/org", "office / org", "point of contact", "poc", "organization", "owner"] },
  { key: "checks", label: "Security checks", aliases: ["security checks", "security check", "vuln id", "rule id", "stig id", "plugin id", "check id", "vulnerability library (rule_id)", "weakness source identifier"] },
  { key: "resources", label: "Resources required", aliases: ["resources required", "resources"] },
  { key: "dueDate", label: "Scheduled completion date", aliases: ["scheduled completion date", "scheduled completion", "estimated completion date", "due date", "deadline", "completion date"] },
  { key: "milestones", label: "Milestones", aliases: ["milestone with completion dates", "milestones with completion dates", "planned milestones", "milestones", "milestone"] },
  { key: "milestoneChanges", label: "Milestone changes", aliases: ["milestone changes"] },
  { key: "source", label: "Source identifying vulnerability", aliases: ["source identifying vulnerability", "source identifying weakness", "source identifying control vulnerability", "weakness source", "weakness detector source", "source"] },
  { key: "status", label: "Status", aliases: ["status", "poa&m status", "poam status", "current status"] },
  { key: "comments", label: "Comments", aliases: ["comments", "comment", "remarks", "notes"] },
  { key: "rawSeverity", label: "Raw severity", aliases: ["raw severity", "raw severity value", "original risk rating", "cat", "category"] },
  { key: "devices", label: "Devices affected", aliases: ["devices affected", "affected devices", "affected assets", "asset identifier", "affected hardware", "assets", "hosts"] },
  { key: "mitigations", label: "Mitigations", aliases: ["mitigations", "mitigation"], prefix: "mitigation" },
  { key: "severity", label: "Severity", aliases: ["severity", "severity value", "vulnerability severity value", "adjusted risk rating"] },
  { key: "relevance", label: "Relevance of threat", aliases: ["relevance of threat"] },
  { key: "threat", label: "Threat description", aliases: ["threat description"] },
  { key: "likelihood", label: "Likelihood", aliases: ["likelihood"] },
  { key: "impact", label: "Impact", aliases: ["impact"] },
  { key: "impactDescription", label: "Impact description", aliases: ["impact description"] },
  { key: "residualRisk", label: "Residual risk level", aliases: ["residual risk level", "residual risk", "resulting residual risk after proposed mitigations"] },
  { key: "recommendations", label: "Recommendations", aliases: ["recommendations", "recommendation", "recomendations", "overall remediation plan", "remediation plan"] },
  { key: "detected", label: "Date found", aliases: ["original detection date", "detection date", "date identified", "date found", "date discovered"] },
];

export function normalizeHeader(h) {
  return String(h || "").slice(0, 300).toLowerCase().replace(/\s+/g, " ").replace(/\s*([/()&])\s*/g, "$1").trim()
    .replace(/[:*]+$/, "");
}

const ALIAS_INDEX = (() => {
  const m = new Map();
  for (const f of FIELDS) for (const a of f.aliases) {
    const n = normalizeHeader(a);
    if (!m.has(n)) m.set(n, f.key);
  }
  return m;
})();

function matchField(header) {
  const n = normalizeHeader(header);
  if (!n) return null;
  if (ALIAS_INDEX.has(n)) return ALIAS_INDEX.get(n);
  for (const f of FIELDS) if (f.prefix && n.startsWith(f.prefix)) return f.key;
  return null;
}

// eMASS exports put title/system rows above the real header. Pick the first row
// (within the first 20) that matches at least 3 known column names.
export function findHeaderRow(rows) {
  let best = 0, bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const score = rows[i].filter(c => matchField(c)).length;
    if (score >= 3 && score > bestScore) { best = i; bestScore = score; }
    if (bestScore >= 3 && score < bestScore && i > best) break;
  }
  return best;
}

// Returns { fieldKey: columnIndex }. When several columns could fill one field, the more specific name wins
// (aliases are listed best first, so "Description" beats "Title"), then the fuller one, then the one with more varied text. Nearly empty columns
// are passed over: the eMASS template has a second "Control Vulnerability Description" that should be blank,
// and one stray note in it must not take over the file.
export function autoMap(headers, rows = []) {
  const found = {};
  headers.forEach((h, index) => {
    const key = matchField(h);
    if (!key) return;
    const at = FIELDS.find(f => f.key === key).aliases.findIndex(a => normalizeHeader(a) === normalizeHeader(h));
    (found[key] ??= []).push({ index, rank: at < 0 ? 500 : at });
  });
  // Count only rows that start an item, so footers and milestone rows don't sway the choice.
  const marks = ["itemId", "controls", "status"].flatMap(k => found[k] || []).map(c => c.index);
  const starts = rows.filter(r => marks.some(i => clean(r[i]))), counted = starts.length ? starts : rows;
  // A name can mislead: "Finding" may hold F-01 and "Security Control" a control's title. Such columns go last.
  const fits = { weakness: v => /\s/.test(v), controls: v => parseControls(v).length > 0 };
  for (const [key, c] of Object.entries(found).flatMap(([k, list]) => list.map(x => [k, x]))) {
    const values = counted.map(r => clean(r[c.index])).filter(Boolean);
    c.filled = values.length;
    if (fits[key] && values.length && !values.some(fits[key])) c.rank += 400;
    c.distinct = new Set(values).size; // the same marking on every row says less than real descriptions
  }
  const map = {};
  for (const [key, columns] of Object.entries(found)) {
    const most = Math.max(...columns.map(c => c.filled));
    const usable = columns.filter(c => c.filled >= most / 10), rank = Math.min(...usable.map(c => c.rank));
    const named = usable.filter(c => c.rank === rank), fullest = Math.max(...named.map(c => c.filled));
    map[key] = named.filter(c => c.filled >= fullest * 0.9).sort((a, b) => b.distinct - a.distinct || b.filled - a.filled || b.index - a.index)[0].index; // on a tie the later one, as in the template
  }
  return map;
}

// Every column that could hold the weakness, best name first.
function weaknessColumns(headers) {
  const { aliases } = FIELDS.find(f => f.key === "weakness");
  return headers.map((name, index) => ({ name: oneLine(name), index, rank: aliases.indexOf(normalizeHeader(name)) })).filter(c => c.rank >= 0).sort((a, b) => a.rank - b.rank);
}

// Columns that hold data but aren't matched to a field: [{ index, name }].
export function unusedColumns(headers, map, rows) {
  const used = new Set(Object.values(map).map(Number)), filled = new Set();
  for (const r of rows) r.forEach((c, i) => { if (c !== "" && !used.has(i) && !filled.has(i) && clean(c)) filled.add(i); });
  const out = [...filled].sort((a, b) => a - b).map(i => ({ index: i, name: oneLine(headers[i]) || `Column ${i + 1}` }));
  return out;
}

// ---------------------------------------------------------------- value helpers

const clean = v => String(v ?? "").replace(/\r\n?/g, "\n").trim();
// OSCAL string/line datatypes: no leading/trailing whitespace, single line.
const oneLine = v => clean(v).replace(/\s+/g, " ");
const shorten = (v, n) => { const s = oneLine(v); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };

export function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
function monthNumber(name) {
  const n = name.toLowerCase();
  if (n === "sept") return 9;
  return n.length < 3 ? 0 : MONTH_NAMES.findIndex(m => m.startsWith(n)) + 1;
}

// Returns "YYYY-MM-DD" or null. Slashes and dashes are read US style (month first), dots day first.
// Also ISO, 15-Mar-2027, 31DEC2026, "March 15, 2027" and Excel serial numbers.
export function parseDate(v) {
  const s = clean(v);
  if (!s) return null;
  let y, m, d, r;
  if ((r = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/))) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/))) [m, d, y] = [+r[1], +r[3], +r[4]];
  else if ((r = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/))) [d, m, y] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})[- ]?([A-Za-z]{3,9})\.?[- ,]*(\d{4}|\d{2})(?!\d)/))) [d, m, y] = [+r[1], monthNumber(r[2]), +r[3]];
  else if ((r = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?!\d)/))) [m, d, y] = [monthNumber(r[1]), +r[2], +r[3]];
  else if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20000 && +s < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 86400000);
    [y, m, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  } else return null;
  if (y < 100) y += 2000;
  if (!m || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // e.g. 2/30
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Of several dates, the one that holds now: the latest, not counting a date introduced as the old one ("was 10/1/2026").
function currentDate(s, dates) {
  const old = d => /\b(?:was|from|previously|originally|formerly|orig|old)\W*$/i.test(s.slice(Math.max(0, d.index - 20), d.index));
  const live = dates.filter(d => !old(d));
  return (live.length ? live : dates).reduce((a, b) => (b.date > a.date ? b : a));
}

// A date cell may hold more than a date. plain is false when it does, so the text is kept and reported.
function readDateCell(v) {
  const s = clean(v);
  if (!s) return { date: null, plain: true };
  const dates = datesInText(s, true), whole = parseDate(s);
  if (whole && dates.length < 2 && /^(?:[\w/.-]+|[\w.]+[- ][\w,]+[- ,]+\d+)(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?: ?[AP]M|Z)?)?$/i.test(s)) return { date: whole, plain: true };
  return { date: dates.length ? currentDate(s, dates).date : whole, plain: false };
}

const toDateTime = ymd => `${ymd}T00:00:00Z`;

// Every real date inside free text, in order: [{ index, date }]. Dotted dates only count in date cells: "Java 8.1.2021".
function datesInText(s, dotted = false) {
  const patterns = [...(dotted ? [/\b\d{1,2}\.\d{1,2}\.\d{4}\b/g] : []), /\b\d{4}([-/])\d{1,2}\1\d{1,2}\b/g, /\b\d{1,2}([/-])\d{1,2}\1(?:\d{4}|\d{2})\b/g,
    /\b\d{1,2}[- ]?[A-Za-z]{3,9}\.?[- ,]{0,2}\d{4}\b/g, /\b[A-Za-z]{3,9}\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}\b/g];
  const found = new Map();
  for (const p of patterns) for (const r of s.matchAll(p)) {
    const date = parseDate(r[0]);
    if (date && !found.has(r.index)) found.set(r.index, date);
  }
  return [...found].map(([index, date]) => ({ index, date })).sort((a, b) => a.index - b.index);
}

// A milestone with several dates gets the latest. That's reported unless the text ends by naming it as the finish.
function milestoneDate(text) {
  const dates = datesInText(text);
  if (!dates.length) return { date: null, ambiguous: false };
  const pick = currentDate(text, dates), before = text.slice(0, pick.index);
  const named = pick === dates[dates.length - 1] && /\b(?:complet\w*|due|finish\w*|end(?:s|ing)?|no later than|nlt)(?:\s+(?:date|by|on))*\W*$/i.test(before);
  return { date: pick.date, ambiguous: new Set(dates.map(d => d.date)).size > 1 && !named };
}

// Every control in NIST SP 800-53 Rev 5.2.0, withdrawn ones included. One list per family: position is the
// control number, value its highest enhancement. Generated by scripts/control-table.mjs.
const CONTROLS = {
  ac: [0, 13, 15, 32, 0, 10, 4, 0, 4, 0, 1, 3, 0, 1, 0, 10, 10, 5, 5, 5, 2, 0, 0, 2, 0],
  at: [0, 6, 5, 0, 0, 0],
  au: [0, 4, 3, 1, 5, 10, 2, 2, 7, 5, 1, 4, 3, 3, 0, 3],
  ca: [0, 3, 7, 0, 1, 2, 6, 3, 1],
  cm: [0, 7, 8, 2, 7, 4, 9, 9, 1, 1, 3, 1, 0, 0],
  cp: [0, 8, 2, 5, 0, 3, 6, 5, 8, 6, 0, 0, 0],
  ia: [0, 13, 4, 9, 18, 0, 0, 6, 2, 0, 0, 6, 3],
  ir: [0, 3, 3, 15, 1, 3, 2, 1, 4, 0],
  ma: [0, 2, 6, 7, 5, 3, 0],
  mp: [0, 2, 0, 2, 4, 8, 2, 4],
  pe: [0, 3, 8, 0, 3, 4, 0, 3, 2, 1, 2, 1, 4, 2, 1, 0, 0, 1, 1, 0, 0, 0, 0],
  pl: [0, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0],
  pm: [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0],
  ps: [0, 0, 4, 2, 0, 3, 0, 0, 0],
  pt: [0, 2, 2, 3, 2, 2, 2, 0],
  ra: [0, 1, 4, 0, 11, 0, 0, 0, 0, 0],
  sa: [0, 0, 3, 12, 5, 0, 0, 33, 8, 7, 9, 15, 0, 1, 13, 0, 9, 2, 4, 0, 1, 1, 0, 0],
  sc: [0, 2, 5, 2, 3, 0, 29, 5, 0, 0, 1, 6, 4, 0, 4, 3, 0, 5, 0, 2, 1, 0, 5, 0, 0, 1, 0, 3, 1, 5, 3, 1, 0, 3, 0, 2, 1, 0, 2, 4, 0, 5, 0, 0, 2, 0, 0, 1, 0, 0, 0],
  si: [0, 7, 10, 25, 1, 3, 17, 3, 0, 6, 0, 3, 5, 3, 0, 0, 0, 5, 8, 0, 0, 0, 0],
  sr: [0, 1, 3, 4, 2, 1, 0, 0, 1, 0, 3, 0],
};
// In the catalog but withdrawn in Rev 5, so they have no objectives to link to.
const WITHDRAWN = new Set(`
  ac-2.10 ac-3.1 ac-3.6 ac-4.16 ac-4.18 ac-7.1 ac-13 ac-14.1 ac-15 ac-17.5 ac-17.7 ac-17.8 ac-18.2 ac-19.1 ac-19.2 ac-19.3 at-3.4 at-5 au-2.1 au-2.2
  au-2.3 au-2.4 au-3.2 au-6.2 au-6.10 au-7.2 au-8.1 au-8.2 au-10.5 au-14.2 au-15 ca-3.1 ca-3.2 ca-3.3 ca-3.4 ca-3.5 ca-4 ca-7.2 cm-2.1 cm-2.4 cm-2.5
  cm-5.2 cm-5.3 cm-5.7 cm-6.3 cm-6.4 cm-8.5 cm-11.1 cp-2.4 cp-5 cp-7.5 cp-9.4 cp-10.1 cp-10.3 cp-10.5 ia-2.3 ia-2.4 ia-2.7 ia-2.9 ia-2.11 ia-3.2 ia-4.2
  ia-4.3 ia-4.7 ia-5.3 ia-5.4 ia-5.11 ia-8.3 ia-9.1 ia-9.2 ir-9.1 ir-10 ma-2.1 ma-4.2 mp-2.1 mp-2.2 mp-4.1 mp-5.1 mp-5.2 mp-5.4 mp-6.4 mp-6.5 mp-6.6
  mp-7.1 pe-3.6 pe-5.1 pe-5.3 pe-7 pe-8.2 pe-10.1 pe-13.3 pe-18.1 pl-2.1 pl-2.2 pl-2.3 pl-3 pl-5 pl-6 ps-6.1 ra-4 ra-5.1 ra-5.7 ra-5.9 sa-4.4 sa-5.1
  sa-5.2 sa-5.3 sa-5.4 sa-5.5 sa-6 sa-7 sa-12 sa-12.1 sa-12.2 sa-12.3 sa-12.4 sa-12.5 sa-12.6 sa-12.7 sa-12.8 sa-12.9 sa-12.10 sa-12.11 sa-12.12
  sa-12.13 sa-12.14 sa-12.15 sa-13 sa-14 sa-14.1 sa-15.4 sa-15.9 sa-18 sa-18.1 sa-18.2 sa-19 sa-19.1 sa-19.2 sa-19.3 sa-19.4 sa-21.1 sa-22.1 sc-4.1
  sc-7.1 sc-7.2 sc-7.6 sc-9 sc-12.4 sc-12.5 sc-13.1 sc-13.2 sc-13.3 sc-13.4 sc-14 sc-15.2 sc-19 sc-20.1 sc-21.1 sc-23.2 sc-23.4 sc-26.1 sc-30.1 sc-33
  sc-34.3 sc-42.3 si-2.1 si-3.1 si-3.2 si-3.3 si-3.5 si-3.7 si-3.9 si-4.6 si-4.8 si-6.1 si-7.4 si-7.11 si-7.13 si-7.14 si-8.1 si-9 si-13.2`.trim().split(/\s+/));
const isControl = (fam, num, enh = 0) => num >= 1 && num <= (CONTROLS[fam] || []).length && enh <= CONTROLS[fam][num - 1];

// "AC-2(1)(a), SI-2; CM-6 a" -> { controls: ["ac-2.1", "si-2", "cm-6"], leftover: "" }.
// Only real 800-53 controls count: "SRG-OS-000480" or "WN10-CC-000050" must not turn into one.
// "AC-1.1" counts as AC-1, because eMASS writes assessment procedures that way ("AC-3.1"). It is not AC-1(1).
// DISA's "AU-7 a 1" or "AU-7a" names a part of AU-7, so the part is dropped from the finding (the cell is kept).
// leftover is whatever still holds a number (a CCI, "3.1.5", the 4 in "AC-2, 4"), so nothing is lost quietly.
export function parseControlCell(v) {
  const s = oneLine(v), controls = [], odd = [], procedures = [];
  const add = id => { if (!controls.includes(id)) controls.push(id); };
  const re = /(^|[^A-Za-z0-9-])([A-Za-z]{2})-0*(\d{1,2})(?![\d-])((?:\.\d+)?)((?:\s*(?:,|&|and)?\s*\(\s*(?:\d{1,2}|[a-z])\s*\))*)((?:\.\d+)?)(?!\.?\d)(?:\s*[a-z](?:\s*\d{1,2})?\.?(?![\w(-]))?/gi;
  let leftover = s.replace(re, (all, pre, F, num, dot, parens, endDot) => {
    const fam = F.toLowerCase(), n = +num;
    if (!isControl(fam, n)) return all;
    const enh = [];
    let part = false; // in "IA-5(2)(b)(1)" the 1 is a step of part b, not enhancement 1; a comma starts over
    for (const [, sep, x] of parens.matchAll(/(,|&|and)?\s*\(\s*(\w{1,2})\s*\)/gi)) {
      if (sep) part = false;
      if (/[a-z]/i.test(x)) part = true; else if (!part && +x > 0) enh.push(+x);
    }
    const real = enh.filter(e => isControl(fam, n, e));
    if (real.length < enh.length) odd.push(all.slice(pre.length).trim());
    else if (dot || endDot) procedures.push(all.slice(pre.length).trim());
    if (real.length) real.forEach(e => add(`${fam}-${n}.${e}`)); else add(`${fam}-${n}`);
    return `${pre} `;
  });
  leftover = leftover.replace(/\b(?:NIST\s*)?(?:SP[\s-]*)?800-53[AB]?\b|\bRev(?:ision)?\.?\s*\d\b/gi, " ").replace(/[\s,;&/]+/g, m => m.trim()[0] ? `${m.trim()[0]} ` : " ").replace(/^[\s,;&/]+/, "").replace(/[,;&/]? $/, "");
  if (/[A-Z]{2}-\d+(?:\s*\(\d{1,2}\))*\s*(?:through|thru|to|[-–—])\s*(?:[A-Z]{2}-)?\d/i.test(s)) odd.push(s); // a range names controls it doesn't list
  else if (/\d/.test(leftover)) odd.push(leftover);
  return { controls, leftover: odd.join("; "), procedures };
}
export const parseControls = v => parseControlCell(v).controls;
export const displayControl = id => id.replace(/^([a-z]{2})-(\d+)(?:\.(\d+))?$/, (_, f, n, e) => `${f.toUpperCase()}-${n}${e ? `(${e})` : ""}`);

// POA&M status -> OSCAL risk-status token, after dates are removed. Wording on these lists is certain.
const STATUS_WORDS = {
  closed: ["complete", "completed", "closed", "resolved", "fixed", "remediated", "done", "risk closed", "item closed", "finding closed", "weakness closed", "poa&m closed",
    "100% complete", "remediation complete", "remediation completed", "closed verified", "completed verified", "completed closed", "verified closed"],
  "deviation-approved": ["risk accepted", "accepted", "accepted risk", "risk accepted by ao", "ao accepted risk", "risk acceptance approved", "deviation approved", "approved deviation",
    "waiver approved", "waiver granted", "waived", "false positive approved", "risk accepted until", "risk accepted through", "risk accepted expires", "risk accepted until next review",
    "waiver approved until", "waiver approved expires", "non compliant risk accepted", "risk accepted not remediated"],
  "deviation-requested": ["risk acceptance requested", "risk acceptance pending", "risk acceptance under review", "deviation requested", "deviation pending", "deviation pending approval",
    "waiver requested", "waiver pending", "pending risk acceptance"],
  investigating: ["investigating", "under investigation"],
  remediating: ["ongoing", "on going", "in progress", "remediating", "remediation in progress", "remediation ongoing", "remediation underway", "underway", "partially complete", "partially completed", "incomplete", "started"],
  open: ["open", "new", "not started", "planned", "pending", "delayed", "draft", "active", "identified", "overdue", "reopened", "re opened", "unresolved", "not complete", "not completed", "not closed",
    "not fixed", "not resolved", "not remediated", "not accepted", "risk not accepted", "deviation denied", "deviation rejected", "waiver denied", "waiver rejected", "risk acceptance denied"],
};
const STATUS_INDEX = new Map(Object.entries(STATUS_WORDS).flatMap(([k, words]) => words.map(w => [w, k])));

// Returns { status, known, text }. Other wording gets a cautious guess with known: false, so the caller can
// list it. A guess is never "closed" or "deviation-approved": both tell a reader to stop worrying.
export function readStatus(v) {
  let s = oneLine(v).toLowerCase();
  for (const d of s.match(/\b\d{1,4}[/-](?:\d{1,2}|[a-z]{3})[/-]\d{2,4}\b|\b[a-z]{3,9} \d{1,2}, \d{4}\b|\b\d{1,2}[a-z]{3}\d{4}\b/g) || []) if (datesInText(d).length || parseDate(d)) s = s.replace(d, " ");
  const text = s.replace(/[-–—/:;,.()]+/g, " ").replace(/\s+/g, " ").trim().replace(/ on$/, "");
  if (STATUS_INDEX.has(text)) return { status: STATUS_INDEX.get(text), known: true, text };
  if (/^[1-9]\d?% (?:complete|completed|done)$/.test(text)) return { status: "remediating", known: true, text };
  const guess = status => ({ status, known: false, text });
  if (/accept|waive|deviation|exception|exemption|false positive/.test(text)) {
    if (/\b(?:not|never|no longer|cannot|hasn'?t|isn'?t)\s+(?:\w+\s+){0,2}(?:accept|approv|grant|waiv)|\bunaccept|den(?:y|ied)|reject|disapprov|revoke|withdr|rescind|expired/.test(text)) return guess("open");
    return guess(/previous|former|lapsed|now open/.test(text) ? "open" : "deviation-requested");
  }
  if (/\b(?:not|never|no)\b/.test(text)) return guess("open");
  if (/\b(?:in progress|ongoing|on going|underway|under way|remediating|partial\w*|incomplete)\b|\b[1-9]\d?%/.test(text)) return guess("remediating");
  return guess("open");
}
export const mapStatus = v => readStatus(v).status;

// Splits a milestone cell into milestones. New ones start at "Milestone N:", "N)" or a bullet when the
// cell uses those; otherwise at each line. A "Completion Date:" line belongs to the milestone above it.
export function parseMilestones(v) {
  const s = clean(v);
  if (!s) return [];
  const named = /^milestone\s{0,3}#?\s{0,3}\d+\b/i;
  const dateLine = /^(?:(?:scheduled|estimated|planned|actual)\s+)?(?:(?:completion|due|finish|end|start)\s+)?date\s*:|^(?:due|completed?|completion|ecd)\s*:/i;
  const pieces = s.split("\n").flatMap(l => l.split(/(?=\bmilestone\s{0,3}#?\s{0,3}\d+\s{0,3}[:.)\-–])|[;,]\s+(?=\d{1,2}\)\s)/i)).map(x => x.trim()).filter(Boolean);
  const marker = pieces.some(x => named.test(x)) ? named : /^(?:\d{1,2}[).]\s|[-*•]\s)/; // bullets under "Milestone 1" are its steps
  const marked = pieces.some(x => marker.test(x));
  const parts = [];
  for (const x of pieces) {
    const continues = parts.length && !marker.test(x) && (marked || dateLine.test(x) || readDateCell(x).plain);
    if (continues) parts[parts.length - 1] += `\n${x}`; else parts.push(x);
  }
  return parts.map(text => ({ text, ...milestoneDate(text) }));
}

const prop = (name, value) => {
  const v = oneLine(value);
  return v ? { name, value: v, ns: NS } : null;
};
// A column with no OSCAL field: kept under a name made from its header, with the exact header in remarks.
const extraProp = (header, value) => {
  const p = prop(`column-${header.toLowerCase().replace(/^column /, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "unnamed"}`, value);
  return p && { ...p, remarks: header };
};

function guessMethods(source, checks) {
  const s = `${source} ${checks}`.toLowerCase();
  if (/scan|acas|nessus|tenable|scap|stig|vuln|plugin|evaluate-stig|qualys/.test(s)) return ["TEST"];
  if (/interview/.test(s)) return ["INTERVIEW"];
  if (/review|assess|audit|inspect|examin|\bsca\b|ccri|cyber readiness/.test(s)) return ["EXAMINE"];
  return ["UNKNOWN"];
}

// ---------------------------------------------------------------- conversion

// Most important first. true = name every row, because the user has to fix or check each one.
const NOTES = [
  ["skipped", "Skipped, no weakness description:", true],
  ["skippedMilestones", "Skipped, no weakness description, but it has milestones, so check which item they belong to:", true],
  ["status", "Status wording this tool isn't sure about, with what it was set to:", true],
  ["noStatus", "No status, set to open:", true],
  ["noDate", "Completion date not readable, so no deadline (the text is kept):"],
  ["dateCheck", "Completion date cell says more than a date, so check the one used (the text is kept):", true],
  ["partControl", "Part of the control cell isn't a control in NIST SP 800-53 (the full cell is kept):"],
  ["noControl", "No NIST SP 800-53 control found, so no finding (the cell is kept):"],
  ["withdrawn", "Control withdrawn in NIST SP 800-53 Rev 5, so the link in the finding won't resolve there:"],
  ["milestoneDates", "Milestone with more than one date, so the latest one was used:"],
  ["undated", "Milestone with no readable date (the text is kept):"],
  ["otherColumn", "Description blank, so the weakness came from another column:", true],
  ["aside", "Milestone row added to the item above, with another cell filled in (kept as an extra property):"],
  ["procedure", "Read as an eMASS assessment procedure, so the finding names its control (the full cell is kept):"],
  ["noFoundDate", "Date found not readable (the text is kept):"],
];

// Map of detail -> row numbers, as text: `"TBD" on rows 3, 5; "Q4" on row 9.` Long lists are cut with a count.
function listRows(byDetail, full) {
  const max = full ? Infinity : 6;
  const rowsText = ls => { const u = [...new Set(ls)]; return `row${u.length > 1 ? "s" : ""} ${u.slice(0, max).join(", ")}${u.length > max ? ` and ${u.length - max} more` : ""}`; };
  const all = [...byDetail], shown = all.slice(0, max), rest = all.slice(max).reduce((n, [, ls]) => n + ls.length, 0);
  return `${shown.map(([d, ls]) => (d ? `"${d}" on ${rowsText(ls)}` : rowsText(ls))).join("; ")}${rest ? `; and ${rest} more row${rest > 1 ? "s" : ""}` : ""}.`;
}

/**
 * @param rows     data rows (arrays of cells), header row excluded
 * @param map      { fieldKey: columnIndex }
 * @param meta     { title, systemName, systemId, organization, version, marking }
 * @param now      Date (injectable for tests)
 * @param firstRow spreadsheet row number of rows[0], so warnings point at the row the user sees
 * @param headers  column names, so columns with no match can be kept and reported
 * @param keepExtras  false leaves unmatched columns out of the file
 * @returns { doc, warnings, stats }
 */
export function buildPoam(rows, map, meta = {}, now = new Date(), firstRow = 1, headers = [], keepExtras = true) {
  // One line per kind of problem, not per row: 200 rows with the same habit must not bury the one that matters.
  const notes = new Map(NOTES.map(([kind]) => [kind, new Map()]));
  const note = (kind, line, detail = "") => {
    const m = notes.get(kind), d = shorten(detail, 50);
    m.set(d, [...(m.get(d) || []), line]);
  };
  const get = (row, key) => (map[key] === undefined || map[key] === null || map[key] === "" ? "" : clean(row[map[key]]));
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, "Z");

  const observations = [], risks = [], findings = [], items = [];
  const extras = unusedColumns(headers, map, rows);
  const stats = { rows: 0, items: 0, skipped: 0, controls: 0, withDueDate: 0, milestones: 0, byStatus: {} };

  // eMASS puts each further milestone, and each milestone change, on its own row under the item. Some exports
  // repeat the item's other cells on those rows. A row joins the item above only if nothing in it points to
  // another item: no different ID, weakness, control, status, security check or unmatched column (a host name, say).
  // "Description" is blank but "Title" isn't: use it, if the row is clearly an item and not a footer. Not when
  // unmatched columns are to be left out, because the title is one of them.
  const spare = keepExtras ? weaknessColumns(headers).filter(c => c.index !== map.weakness && normalizeHeader(c.name) !== normalizeHeader(headers[map.weakness])) : [];
  const telling = map.controls === undefined && map.status === undefined ? FIELDS.map(f => f.key).filter(k => !["itemId", "weakness", "milestones", "milestoneChanges"].includes(k)) : ["controls", "status"];
  const fallback = row => (!get(row, "weakness") && telling.some(k => get(row, k)) && spare.find(c => clean(row[c.index]))) || null;
  const weaknessOf = row => get(row, "weakness") || clean(row[fallback(row)?.index]);
  const groups = [];
  let item = null;
  const own = extras.filter(x => !/milestone|\bdate\b/i.test(x.name)); // a milestone row has its own ID and dates
  const joins = row => {
    if (!item || !(get(row, "milestones") || get(row, "milestoneChanges"))) return false;
    const same = k => get(row, k) === get(item.row, k);
    if (own.some(x => clean(row[x.index]) && clean(row[x.index]) !== clean(item.row[x.index]))) return false;
    const bare = ["weakness", "controls", "status"].every(k => !get(row, k));
    if (!get(row, "itemId")) return bare && (!get(row, "checks") || !!get(item.row, "itemId")); // a Vuln ID may be the only ID there is
    if (bare) return same("itemId");
    return FIELDS.every(({ key: k }) => k === "milestones" || k === "milestoneChanges" || !get(row, k) || same(k));
  };
  rows.forEach((row, i) => {
    if (!row.some(c => clean(c))) return; // blank line
    stats.rows++;
    if (joins(row)) { item.more.push({ row, line: i + firstRow }); return; }
    groups.push(item = { row, line: i + firstRow, more: [] });
    if (!weaknessOf(row)) item = null;
  });

  groups.forEach(({ row, line, more }) => {
    const all = [row, ...more.map(m => m.row)];
    // Anything else on a joined row (its own date or comment) has no place of its own, so keep it as a property.
    const asides = more.flatMap(m => FIELDS.filter(({ key: k }) => k !== "milestones" && k !== "milestoneChanges" && get(m.row, k) && get(m.row, k) !== get(row, k))
      .map(({ key: k, label }) => { note("aside", m.line, label); return extraProp(`milestone row ${label}`, get(m.row, k)); }));
    const weakness = weaknessOf(row);
    if (fallback(row)) note("otherColumn", line, fallback(row).name);
    if (!weakness) {
      stats.skipped++;
      note(get(row, "milestones") ? "skippedMilestones" : "skipped", line);
      return;
    }
    const itemId = get(row, "itemId");
    const rawStatus = get(row, "status"), { status, known } = readStatus(rawStatus);
    if (!rawStatus) { if (map.status !== undefined) note("noStatus", line); }
    else if (!known) note("status", line, `${shorten(rawStatus, 34)} → ${status}`);
    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;

    const rawDue = get(row, "dueDate");
    const dueCell = readDateCell(rawDue), due = dueCell.date;
    if (rawDue && !due) note("noDate", line, rawDue);
    else if (!dueCell.plain) note("dateCheck", line, `${shorten(rawDue, 36)} → ${due}`);
    if (due) stats.withDueDate++;

    // Observation: what was seen, and where it came from.
    const obsUuid = uuid();
    const source = get(row, "source"), checks = get(row, "checks"), devices = get(row, "devices");
    const rawFound = get(row, "detected"), foundCell = readDateCell(rawFound), found = foundCell.date;
    if (rawFound && !found) note("noFoundDate", line, rawFound);
    observations.push(stripEmpty({
      uuid: obsUuid,
      title: shorten(checks || source || "Source observation", 200),
      description: weakness,
      props: [prop("source-identifying-vulnerability", source), prop("security-checks", checks), prop("devices-affected", devices), foundCell.plain ? null : prop("source-date-found", rawFound)].filter(Boolean),
      methods: guessMethods(source, checks),
      collected: found ? toDateTime(found) : nowIso,
      remarks: found ? undefined : "The source gives no collection date. \"collected\" is the time this file was generated.",
    }));

    // Risk: the weakness, its rating, and the remediation plan.
    const riskUuid = uuid();
    const milestones = all.flatMap(r => parseMilestones(get(r, "milestones")));
    const changes = all.map(r => get(r, "milestoneChanges")).filter(Boolean).join("\n");
    for (const m of milestones) {
      if (!m.date) note("undated", line);
      else if (m.ambiguous) note("milestoneDates", line, m.text);
    }
    const tasks = milestones.map((m, mi) => stripEmpty({
      uuid: uuid(),
      type: "milestone",
      title: shorten(m.text, 200) || `Milestone ${mi + 1}`,
      description: m.text,
      timing: m.date ? { "on-date": { date: toDateTime(m.date) } } : undefined,
    }));
    if (!tasks.length && due) tasks.push({ uuid: uuid(), type: "milestone", title: "Scheduled completion", timing: { "on-date": { date: toDateTime(due) } } });
    stats.milestones += tasks.length;

    const recommendations = get(row, "recommendations"), resources = get(row, "resources");
    const remediation = stripEmpty({
      uuid: uuid(),
      lifecycle: status === "closed" ? "completed" : "planned",
      title: "Remediation plan",
      description: recommendations || "Remediation plan as tracked in the source POA&M milestones.",
      props: [prop("resources-required", resources)].filter(Boolean),
      tasks: tasks.length ? tasks : undefined,
      remarks: changes ? `Milestone changes: ${changes}` : undefined,
    });

    const mitigations = get(row, "mitigations");
    risks.push(stripEmpty({
      uuid: riskUuid,
      title: shorten(weakness, 200),
      description: weakness,
      statement: [get(row, "impactDescription"), get(row, "threat") && `Threat: ${get(row, "threat")}`].filter(Boolean).join("\n\n") || "Impact not documented in the source POA&M.",
      props: [
        prop("raw-severity", get(row, "rawSeverity")),
        prop("severity", get(row, "severity")),
        prop("relevance-of-threat", get(row, "relevance")),
        prop("likelihood", get(row, "likelihood")),
        prop("impact", get(row, "impact")),
        prop("residual-risk-level", get(row, "residualRisk")),
      ].filter(Boolean),
      status,
      "mitigating-factors": mitigations ? [{ uuid: uuid(), description: mitigations }] : undefined,
      deadline: due ? toDateTime(due) : undefined,
      remediations: [remediation],
      "related-observations": [{ "observation-uuid": obsUuid }],
    }));

    // Findings: one per control the item maps to. A finding says "not satisfied" as of now, so a closed
    // item gets none; its controls stay in the control-reference property.
    const rawControls = get(row, "controls");
    const { controls, leftover, procedures } = parseControlCell(rawControls);
    if (procedures.length) note("procedure", line, procedures.join(", "));
    if (rawControls && !controls.length) note("noControl", line, rawControls);
    else if (leftover) note("partControl", line, leftover);
    const withdrawn = controls.filter(c => WITHDRAWN.has(c));
    if (withdrawn.length && status !== "closed") note("withdrawn", line, withdrawn.map(displayControl).join(", "));
    const findingUuids = (status === "closed" ? [] : controls).map(ctl => {
      const fUuid = uuid();
      findings.push({
        uuid: fUuid,
        title: `${displayControl(ctl)} not satisfied`,
        description: weakness,
        target: { type: "objective-id", "target-id": `${ctl}_obj`, status: { state: "not-satisfied" } },
        "related-observations": [{ "observation-uuid": obsUuid }],
        "related-risks": [{ "risk-uuid": riskUuid }],
      });
      return fUuid;
    });
    stats.controls += findingUuids.length;

    items.push(stripEmpty({
      uuid: uuid(),
      title: shorten(itemId ? `${itemId}: ${weakness}` : weakness, 200),
      description: weakness,
      props: [
        prop("poam-item-id", itemId),
        prop("source-status", rawStatus),
        dueCell.plain ? null : prop("source-completion-date", rawDue),
        prop("office-org", get(row, "org")),
        prop("control-reference", rawControls),
        ...(keepExtras ? extras : []).flatMap(x => [...new Set(all.map(r => clean(r[x.index])))].map(v => extraProp(x.name, v))),
        ...asides,
      ].filter(Boolean),
      "related-findings": findingUuids.length ? findingUuids.map(u => ({ "finding-uuid": u })) : undefined,
      "related-observations": [{ "observation-uuid": obsUuid }],
      "related-risks": [{ "risk-uuid": riskUuid }],
      remarks: get(row, "comments") || undefined,
    }));
    stats.items++;
  });

  const warnings = [];
  if (!oneLine(meta.systemId)) warnings.push("No system ID. NIST expects a POA&M to name its system by ID (or import an SSP), and the JSON schema doesn't check that. Add one in step 3.");
  for (const [kind, text, full] of NOTES) if (notes.get(kind).size) warnings.push(`${text} ${listRows(notes.get(kind), full)}`);
  if (map.status === undefined && stats.items) warnings.push("No status column, so every item is set to open.");
  if (extras.length) warnings.push(`Columns with no matching field, ${keepExtras ? "kept as extra properties" : "left out of the file"}: ${extras.map(x => x.name).join(", ")}.`);

  const party = oneLine(meta.organization) ? { uuid: uuid(), type: "organization", name: oneLine(meta.organization) } : null;
  const doc = {
    "plan-of-action-and-milestones": stripEmpty({
      uuid: uuid(),
      metadata: stripEmpty({
        title: oneLine(meta.title) || `${oneLine(meta.systemName) || "System"} POA&M`,
        "last-modified": nowIso,
        version: oneLine(meta.version) || "1.0",
        "oscal-version": OSCAL_VERSION,
        props: [oneLine(meta.marking) ? { name: "marking", value: oneLine(meta.marking) } : null, prop("system-name", meta.systemName), prop("generated-by", `OSCAL Workbench ${TOOL_VERSION}`)].filter(Boolean),
        parties: party ? [party] : undefined,
      }),
      "system-id": oneLine(meta.systemId) ? { "identifier-type": `${NS}/system-id`, id: oneLine(meta.systemId) } : undefined,
      observations: observations.length ? observations : undefined,
      risks: risks.length ? risks : undefined,
      findings: findings.length ? findings : undefined,
      "poam-items": items,
    }),
  };
  return { doc, warnings, stats };
}

// Drops undefined values and empty arrays (OSCAL arrays are minItems: 1).
function stripEmpty(o) {
  for (const k of Object.keys(o)) {
    if (o[k] === undefined || o[k] === null || (Array.isArray(o[k]) && o[k].length === 0)) delete o[k];
  }
  return o;
}

// ---------------------------------------------------------------- reading OSCAL back

// Flattens an OSCAL POA&M into table rows for the viewer.
export function summarizePoam(doc) {
  const p = doc && doc["plan-of-action-and-milestones"];
  if (!p) throw new Error("Not an OSCAL POA&M: missing \"plan-of-action-and-milestones\".");
  // Files from elsewhere can hold anything, so never assume a type.
  const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === "object") : []);
  const str = v => (typeof v === "string" ? v : v === undefined || v === null || typeof v === "object" ? "" : String(v));
  const byUuid = v => new Map(list(v).map(x => [x.uuid, x]));
  const risks = byUuid(p.risks), findings = byUuid(p.findings);
  const propOf = (obj, name) => str(list(obj?.props).find(x => x.name === name)?.value);
  const today = new Date().toISOString().slice(0, 10);
  const rows = list(p["poam-items"]).map(item => {
    const linked = list(item["related-risks"]).map(r => risks.get(r["risk-uuid"])).filter(Boolean);
    const risk = linked.find(r => r.status !== "closed") || linked[0]; // an item is only closed when all its risks are
    const ctls = list(item["related-findings"]).map(f => findings.get(f["finding-uuid"]))
      .filter(Boolean).map(f => displayControl(String(f.target?.["target-id"] || "").replace(/_(obj|smt)$/, "")));
    if (!ctls.length) ctls.push(...parseControls(propOf(item, "control-reference")).map(displayControl)); // closed items carry no findings
    const tasks = list(risk?.remediations).flatMap(r => list(r.tasks));
    const deadline = str(risk?.deadline).slice(0, 10);
    const status = str(risk?.status), title = str(item.title) || "(no title)";
    const id = propOf(item, "poam-item-id");
    return {
      id,
      title: id && title.startsWith(`${id}: `) ? title.slice(id.length + 2) : title,
      controls: ctls,
      status,
      severity: propOf(risk, "severity") || propOf(risk, "raw-severity"),
      deadline,
      overdue: !!deadline && deadline < today && status !== "closed",
      milestones: tasks.length,
    };
  });
  return {
    title: str(p.metadata?.title) || "(untitled)",
    version: str(p.metadata?.version),
    oscalVersion: str(p.metadata?.["oscal-version"]),
    lastModified: str(p.metadata?.["last-modified"]),
    systemId: str(p["system-id"]?.id),
    rows,
  };
}
