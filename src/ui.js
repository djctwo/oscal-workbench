// OSCAL Workbench — browser UI. Inlined by scripts/build.mjs after the validator and core.
// All user data is rendered with textContent, never innerHTML.

const $ = id => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return n;
}

const state = { fileName: "", rows: [], headerRow: 0, map: {}, fileNotes: [] };
const STEPS = ["card-map", "card-meta", "card-out"];

// ------------------------------------------------------------ theme + tabs

(function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem("ow-theme"); } catch (e) { /* storage blocked */ }
  if (saved) document.documentElement.dataset.theme = saved;
  $("theme-toggle").addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("ow-theme", next); } catch (e) { /* storage blocked */ }
  });
})();

function showTab(name) {
  for (const t of ["convert", "view"]) {
    $(`tab-${t}`).setAttribute("aria-selected", String(t === name));
    $(`tab-${t}`).tabIndex = t === name ? 0 : -1;
    $(`view-${t}`).hidden = t !== name;
  }
}
$("tab-convert").addEventListener("click", () => showTab("convert"));
$("tab-view").addEventListener("click", () => showTab("view"));
document.querySelector(".tabs").addEventListener("keydown", e => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const other = $("tab-convert").getAttribute("aria-selected") === "true" ? "view" : "convert";
  showTab(other);
  $(`tab-${other}`).focus();
});

// ------------------------------------------------------------ step 1: load

// An .xlsx is a zip, so reading it as text gives gibberish. Say what to do instead.
function openCSV(file) {
  if (/\.(xls[xmb]?|ods|numbers)$/i.test(file.name)) {
    failLoad(`${file.name} is a spreadsheet file, not a CSV. In Excel, use File → Save As → CSV UTF-8, then load that file here.`);
    return;
  }
  readFile(file, (text, encoding, sample) => loadCSV(text, file.name, encoding, sample), failLoad);
}

let latestRead = 0; // a big file that finishes late must not replace a newer one
function readFile(file, cb, fail) {
  const r = new FileReader(), mine = ++latestRead;
  r.onload = () => { if (mine !== latestRead) return; const d = decodeText(r.result); cb(d.text, d.encoding, d.sample); };
  r.onerror = () => mine === latestRead && fail(`Could not read ${file.name}.`);
  r.readAsArrayBuffer(file);
}

// The result must always match what's on screen, so any change clears it.
function clearResult() { $("result").hidden = true; $("result").replaceChildren(); $("announce").textContent = ""; }

// After a failed load nothing from the previous file may still be convertible.
function failLoad(message) {
  state.rows = [];
  state.map = {};
  clearResult();
  for (const id of STEPS) $(id).classList.add("disabled");
  for (const id of STEPS) $(id).inert = true;
  alertBox($("file-meta"), "bad", message);
}

function loadCSV(text, name, encoding, sample = []) {
  const rows = parseCSV(text);
  if (!rows.some(r => r.some(c => c.trim()))) { failLoad(`${name} is empty.`); return; }
  state.fileName = name;
  state.rows = rows;
  state.headerRow = findHeaderRow(rows);
  state.fileNotes = [];
  if (rows.badQuoteLine) state.fileNotes.push(`The quotation mark on line ${rows.badQuoteLine} isn't closed properly, so rows after it may have been read as one cell. Fix it in the spreadsheet and save the CSV again.`);
  if (encoding === "windows-1252" || encoding === "macintosh") state.fileNotes.push(`This file isn't UTF-8, so it was read as older ${encoding === "macintosh" ? "Mac" : "Windows"} text, for example: ${sample.join("  ")}. If that looks wrong, save it again as CSV UTF-8.`);
  // System details describe one system, so they never carry over to the next file.
  const info = extractSystemInfo(rows.slice(0, state.headerRow));
  // The exception is a corrected copy of the same file, recognized by its system ID.
  const sameSystem = info.systemId && info.systemId === $("m-sysid").value.trim();
  for (const id of ["m-org", "m-title", "m-version"]) if (!sameSystem) $(id).value = "";
  $("m-system").value = info.systemName;
  $("m-sysid").value = info.systemId;
  $("m-marking").value = info.marking;
  applyHeaderRow();
  for (const id of STEPS) { $(id).classList.remove("disabled"); $(id).inert = false; }
}

function applyHeaderRow() {
  state.map = autoMap(state.rows[state.headerRow] || [], dataRows());
  clearResult();
  renderFileMeta();
  renderMapping();
}

function renderFileMeta() {
  const box = $("file-meta");
  box.hidden = false;
  box.replaceChildren();
  const dataRows = state.rows.slice(state.headerRow + 1).filter(r => r.some(c => String(c).trim())).length;
  const headerInput = el("input", { type: "number", class: "num", min: 1, max: Math.min(state.rows.length, 50), value: state.headerRow + 1, "aria-label": "Row with the column names" });
  headerInput.addEventListener("change", () => {
    const v = Math.max(1, Math.min(state.rows.length, parseInt(headerInput.value, 10) || 1));
    state.headerRow = v - 1;
    applyHeaderRow();
  });
  box.append(
    el("div", {}, el("strong", { text: state.fileName }), ` · ${dataRows} data row${dataRows === 1 ? "" : "s"}`),
    el("div", { class: "row", style: "margin-top:6px" }, "Column names are on row", headerInput,
      el("span", { class: "muted", text: "(found automatically; change it if the matches below look wrong)" })),
    ...state.fileNotes.map(n => el("div", { class: "banner warn", style: "margin:10px 0 0", text: n })),
  );
}

const drop = $("drop");
drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", e => {
  e.preventDefault();
  drop.classList.remove("over");
  const f = e.dataTransfer.files[0];
  if (f) openCSV(f);
});
$("csv-input").addEventListener("change", e => {
  const f = e.target.files[0];
  if (f) openCSV(f);
  e.target.value = "";
});
$("use-sample").addEventListener("click", () => loadCSV($("sample-csv").textContent.replace(/^\n/, ""), "sample-emass-poam.csv (fake data)"));
for (const id of ["m-system", "m-sysid", "m-org", "m-title", "m-version", "m-marking"]) $(id).addEventListener("input", clearResult);
$("keep-extras").addEventListener("change", clearResult);

// ------------------------------------------------------------ step 2: mapping

function firstValue(col) {
  for (const r of state.rows.slice(state.headerRow + 1)) {
    const v = String(r[col] ?? "").trim();
    if (v) return v.replace(/\s+/g, " ");
  }
  return "";
}

function renderMapping() {
  const headers = state.rows[state.headerRow] || [];
  const body = $("map-body");
  body.replaceChildren();
  for (const f of FIELDS) {
    const sel = el("select", { "aria-label": f.label });
    sel.append(el("option", { value: "", text: "— no match —" }));
    headers.forEach((h, i) => {
      const label = String(h).trim() || `(column ${i + 1}, no name)`;
      sel.append(el("option", { value: i, text: label, selected: state.map[f.key] === i }));
    });
    const sample = el("td", { class: "sample" });
    const update = () => {
      if (sel.value === "") delete state.map[f.key]; else state.map[f.key] = Number(sel.value);
      sample.textContent = sel.value === "" ? "" : firstValue(Number(sel.value));
      sample.title = sample.textContent;
      tr.classList.toggle("unmapped", sel.value === "");
    };
    sel.addEventListener("change", () => { update(); clearResult(); renderUnused(); });
    const tr = el("tr", {}, el("td", {}, f.label, f.required ? el("span", { class: "req", text: "*", title: "required" }) : null), el("td", {}, sel), sample);
    body.append(tr);
    update();
  }
  renderUnused();
}

const dataRows = () => state.rows.slice(state.headerRow + 1);

function renderUnused() {
  const extra = unusedColumns(state.rows[state.headerRow] || [], state.map, dataRows());
  const box = $("unused");
  box.hidden = !extra.length;
  $("unused-names").textContent = extra.map(x => x.name).join(", ");
}

// ------------------------------------------------------------ step 4: generate

function alertBox(target, kind, title, items) {
  const box = el("div", { class: `banner ${kind}` }, el("strong", { text: title }));
  if (items && items.length) box.append(el("ul", {}, items.map(t => el("li", { text: t }))));
  if (kind === "bad") box.setAttribute("role", "alert");
  target.replaceChildren(box);
  target.hidden = false;
  return box;
}

// Ajv errors -> short readable lines ("poam-items[3].title: must match pattern …").
function describeErrors(errors) {
  const seen = new Set(), out = [];
  for (const e of errors || []) {
    if (e.keyword === "anyOf" || e.keyword === "allOf" || e.keyword === "enum" && errors.length > 1) continue;
    const path = (e.instancePath || "").replace(/^\/plan-of-action-and-milestones\/?/, "").replace(/\/(\d+)/g, "[$1]").replace(/\//g, ".") || "(document root)";
    let msg = e.message || e.keyword;
    if (e.keyword === "additionalProperties") msg = `unexpected field "${e.params.additionalProperty}"`;
    if (e.keyword === "required") msg = `missing required field "${e.params.missingProperty}"`;
    const line = `${path}: ${msg}`;
    if (!seen.has(line)) { seen.add(line); out.push(line); }
    if (out.length >= 25) break;
  }
  if (!out.length && errors?.length) out.push(`${errors[0].instancePath || "(document root)"}: not in the format the schema allows`);
  return out;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const slug = s => String(s || "poam").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "poam";

$("generate").addEventListener("click", () => {
  const out = $("result");
  if (state.map.weakness === undefined) {
    alertBox(out, "bad", "Pick the column that holds the weakness description (step 2). It's the one field OSCAL can't do without.");
    return;
  }
  const meta = { systemName: $("m-system").value, systemId: $("m-sysid").value, organization: $("m-org").value, title: $("m-title").value, version: $("m-version").value, marking: $("m-marking").value };
  const { doc, warnings, stats } = buildPoam(dataRows(), state.map, meta, new Date(), state.headerRow + 2, state.rows[state.headerRow] || [], $("keep-extras").checked);
  if (state.rows.badQuoteLine) warnings.unshift(state.fileNotes[0]);
  const json = JSON.stringify(doc, null, 2);
  const valid = validatePoam(doc);
  const name = `${slug(meta.systemName || meta.title).replace(/-?poam$/, "") || "system"}-poam.oscal.json`;

  out.replaceChildren();
  out.hidden = false;
  if (!stats.items) {
    alertBox(out, "bad", "No POA&M items were produced: every row was empty or had no weakness description.", warnings.slice(0, 10));
    return;
  }
  const banner = el("div");
  out.append(banner);
  if (valid) alertBox(banner, "ok", `Valid OSCAL ${OSCAL_VERSION} POA&M: passes the NIST JSON schema.`, warnings.length ? ["The schema checks the file's format, not its meaning. Read the notes below before you use it."] : []);
  else alertBox(banner, "bad", "The generated file does not pass the NIST schema. Please report this. The details:", describeErrors(validatePoam.errors));

  $("announce").textContent = `${valid ? "Valid OSCAL file" : "The file is not valid"}: ${stats.items} items, ${warnings.length} things to check.`;
  out.append(el("div", { class: "stats" },
    stat(stats.items, "POA&M items"),
    stat(stats.controls, "control findings"),
    stat(stats.milestones, "milestones"),
    stat(stats.withDueDate, "with a due date"),
    stats.skipped ? stat(stats.skipped, "rows skipped") : null,
  ));
  if (warnings.length) {
    out.append(el("details", { open: warnings.length <= 12 },
      el("summary", { text: `${warnings.length} thing${warnings.length === 1 ? "" : "s"} to check` }),
      el("ul", {}, warnings.map(w => el("li", { text: w })))));
  }
  out.append(el("div", { class: "row" },
    el("button", { class: "btn primary", text: `Download ${name}`, onclick: () => download(name, json) }),
    el("button", { class: "btn", text: "Open in viewer", onclick: () => { renderViewer(doc, "generated just now"); showTab("view"); } }),
    el("button", { class: "btn", text: "Copy JSON", onclick: e => copy(json, e.target) }),
  ));
  const preview = json.split("\n");
  out.append(el("pre", { class: "json", tabindex: 0, role: "region", "aria-label": "Start of the OSCAL file", text: preview.slice(0, 400).join("\n") + (preview.length > 400 ? `\n… ${preview.length - 400} more lines in the download` : "") }));
});

function stat(n, label) { return el("div", { class: "stat" }, el("b", { text: String(n) }), el("span", { text: label })); }

function copy(text, btn) {
  const done = () => { const t = btn.textContent; btn.textContent = "Copied"; setTimeout(() => { btn.textContent = t; }, 1200); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = el("textarea", { style: "position:fixed;opacity:0" });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  try { document.execCommand("copy"); done(); } catch (e) { /* ignore */ }
  ta.remove();
}

// ------------------------------------------------------------ viewer

$("json-input").addEventListener("change", e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  readFile(f, text => {
    $("view-source").textContent = f.name;
    let doc;
    try { doc = JSON.parse(text); }
    catch (err) { alertBox($("viewer"), "bad", `${f.name} is not valid JSON.`, [err.message]); return; }
    renderViewer(doc, f.name);
  }, message => alertBox($("viewer"), "bad", message));
});

function renderViewer(doc, source) {
  try { drawViewer(doc, source); }
  catch (err) { alertBox($("viewer"), "bad", "This file couldn't be shown. It may be damaged or nested too deeply.", [err.message]); }
}

function drawViewer(doc, source) {
  const box = $("viewer");
  $("view-source").textContent = source;
  box.replaceChildren();
  let s;
  try { s = summarizePoam(doc); }
  catch (err) { alertBox(box, "bad", err.message); return; }

  const valid = validatePoam(doc);
  const banner = el("div");
  box.append(banner);
  if (valid) alertBox(banner, "ok", `Passes the NIST OSCAL ${OSCAL_VERSION} POA&M schema.`);
  else alertBox(banner, "warn", `Readable, but does not pass the OSCAL ${OSCAL_VERSION} POA&M schema${s.oscalVersion && s.oscalVersion !== OSCAL_VERSION ? ` (file says OSCAL ${s.oscalVersion})` : ""}. First problem found:`, describeErrors(validatePoam.errors));

  const counts = new Map();
  for (const r of s.rows) counts.set(r.status || "none", (counts.get(r.status || "none") || 0) + 1);
  const overdue = s.rows.filter(r => r.overdue).length;

  const card = el("div", { class: "card" });
  const body = el("div", { class: "card-body" });
  card.append(el("div", { class: "card-head" }, el("h2", { text: s.title })), body);
  body.append(el("div", { class: "meta-line" },
    s.systemId ? el("span", { text: `System ID ${s.systemId}` }) : null,
    s.version ? el("span", { text: `Version ${s.version}` }) : null,
    s.oscalVersion ? el("span", { text: `OSCAL ${s.oscalVersion}` }) : null,
    s.lastModified ? el("span", { text: `Modified ${s.lastModified.slice(0, 10)}` }) : null));
  body.append(el("div", { class: "stats" },
    stat(s.rows.length, "items"),
    ...[...counts].map(([k, n]) => stat(n, k)),
    stat(overdue, "past due, not closed")));

  const q = el("input", { type: "search", placeholder: "Filter by text, control or ID…", "aria-label": "Filter" });
  const st = el("select", { "aria-label": "Status" }, el("option", { value: "", text: "All statuses" }),
    [...counts.keys()].map(k => el("option", { value: k, text: k })));
  const tbody = el("tbody");
  const draw = () => {
    const needle = q.value.trim().toLowerCase();
    tbody.replaceChildren();
    const shown = s.rows.filter(r => (!st.value || (r.status || "none") === st.value) &&
      (!needle || [r.id, r.title, r.controls.join(" "), r.severity].join(" ").toLowerCase().includes(needle)));
    for (const r of shown) {
      tbody.append(el("tr", {},
        el("td", { class: "mono", text: r.id || "—" }),
        el("td", { text: r.title }),
        el("td", { class: "mono" }, r.controls.length ? r.controls.flatMap((c, i) => [i ? ", " : null, el("span", { class: "nowrap", text: c })]) : "—"),
        el("td", {}, el("span", { class: `pill ${r.status}`, text: r.status || "—" })),
        el("td", { text: r.severity || "—" }),
        el("td", { class: r.overdue ? "mono nowrap overdue" : "mono nowrap", text: r.deadline || "—", title: r.overdue ? "Past due and not closed" : null }),
        el("td", { class: "mono", text: String(r.milestones) })));
    }
    if (!shown.length) tbody.append(el("tr", {}, el("td", { colspan: 7, class: "muted", text: "Nothing matches the filter." })));
  };
  q.addEventListener("input", draw);
  st.addEventListener("change", draw);
  body.append(el("div", { class: "filters" }, q, st));
  body.append(el("div", { class: "table-wrap", tabindex: 0, role: "region", "aria-label": "POA&M items" }, el("table", {},
    el("thead", {}, el("tr", {}, ["ID", "Title", "Controls", "Status", "Severity", "Deadline", "Milestones"].map(h => el("th", { text: h })))),
    tbody)));
  box.append(card);
  draw();
}
