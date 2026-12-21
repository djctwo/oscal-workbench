// Drives the built file in real headless Chrome, opened from disk as a user would. No extra dependencies:
// it talks to Chrome over the DevTools protocol. Set CHROME to use another Chromium browser.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const dist = new URL("../dist/oscal-workbench.html", import.meta.url);
const chrome = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find(p => p && existsSync(p));
const skip = chrome ? false : "Chrome not found";
const dir = mkdtempSync(join(tmpdir(), "oscal-workbench-"));
const Ajv = createRequire(import.meta.url)("ajv");
const validate = new Ajv({ strict: false, validateFormats: false }).compile(JSON.parse(readFileSync(new URL("../vendor/oscal_poam_schema.json", import.meta.url))));

let proc, ws, nextId = 0;
const waiting = new Map(), problems = [], requests = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, what) { for (let i = 0; i < 200; i++) { const v = await check(); if (v) return v; await sleep(50); } throw new Error(`timed out waiting for ${what}`); }
async function run(expression) {
  const r = await send("Runtime.evaluate", { expression: `(() => { const $ = id => document.getElementById(id), click = t => [...document.querySelectorAll("button")].find(b => b.textContent.includes(t)).click(); ${expression} })()`, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function choose(input, name, content) { // the real file picker route
  const path = join(dir, name);
  writeFileSync(path, content);
  const { root } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: `#${input}` });
  await send("DOM.setFileInputFiles", { files: [path], nodeId });
}
const loadCSV = async (name, content) => { await choose("csv-input", name, content); await until(() => run(`return $("file-meta").textContent.includes(${JSON.stringify(name)})`), name); };
const generate = () => run(`$("generate").click(); return { banner: $("result").querySelector(".banner")?.textContent || "", notes: [...$("result").querySelectorAll("details li")].map(l => l.textContent) }`);
const CSV = "System Name: ALPHA\nSystem ID: 111\nID,Weakness,Control,Status,Location\n1,Old patches,SI-2,Ongoing,Building 5\n";

before(async () => {
  if (skip) return;
  proc = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
  const portFile = join(dir, "profile", "DevToolsActivePort");
  const port = await until(() => existsSync(portFile) && readFileSync(portFile, "utf8").split("\n")[0], "Chrome to start");
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"), "a tab");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
    else if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") problems.push(m.params.entry.text);
    else if (m.method === "Network.requestWillBeSent" && !/^(file|blob|data):/.test(m.params.request.url)) requests.push(m.params.request.url);
  };
  for (const d of ["Runtime", "Page", "DOM", "Log", "Network"]) await send(`${d}.enable`);
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
});
after(async () => {
  ws?.close();
  if (proc) { const gone = new Promise(r => proc.once("exit", r)); proc.kill(); await gone; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
beforeEach(async () => {
  if (skip) return;
  await send("Emulation.clearDeviceMetricsOverride");
  await send("Page.navigate", { url: dist.href });
  await until(() => run(`return document.readyState === "complete" && !!$("generate")`), "the page");
});

test("dist matches the source", () => {
  const out = join(dir, "built.html");
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/build.mjs", import.meta.url)), out]);
  assert.ok(readFileSync(out).equals(readFileSync(dist)), "run npm run build");
});

test("sample: generate, download, open in the viewer, filter", { skip }, async () => {
  assert.equal(await run(`return $("card-out").inert`), true); // nothing to generate yet
  await run(`$("use-sample").click()`);
  assert.match((await generate()).banner, /^Valid OSCAL 1\.2\.3/);
  await run(`click("Download ")`);
  const name = "sample-fake-system-synthetic-data-not-a-real-system-poam.oscal.json";
  await until(() => readdirSync(dir).includes(name), "the download");
  const doc = JSON.parse(readFileSync(join(dir, name), "utf8"));
  assert.ok(validate(doc));
  assert.equal(doc["plan-of-action-and-milestones"]["poam-items"].length, 6);
  await run(`click("Open in viewer")`);
  assert.equal(await run(`return $("view-convert").hidden && !$("view-view").hidden && document.querySelectorAll("#viewer tbody tr").length`), 6);
  const filtered = await run(`const q = document.querySelector("#viewer input[type=search]"), s = document.querySelector("#viewer select"); const n = () => document.querySelectorAll("#viewer tbody tr").length;
    q.value = "ac-2"; q.dispatchEvent(new Event("input")); const byText = n(); q.value = ""; s.value = "closed"; s.dispatchEvent(new Event("change")); return [byText, n()]`);
  assert.deepEqual(filtered, [1, 1]);
  await choose("json-input", "again.json", JSON.stringify(doc)); // and the downloaded file opens again
  await until(() => run(`return $("view-source").textContent === "again.json" && document.querySelectorAll("#viewer tbody tr").length === 6`), "the reopened file");
});

test("file picker: one system's details never reach the next system's file", { skip }, async () => {
  await loadCSV("alpha.csv", CSV);
  assert.deepEqual(await run(`$("m-org").value = "Org A"; return [$("m-system").value, $("m-sysid").value]`), ["ALPHA", "111"]);
  await loadCSV("alpha-fixed.csv", CSV);
  assert.equal(await run(`return $("m-org").value`), "Org A"); // same system ID, so typed details stay
  await loadCSV("bravo.csv", CSV.replace("ALPHA", "BRAVO").replace("111", "222"));
  assert.deepEqual(await run(`return [$("m-system").value, $("m-sysid").value, $("m-org").value]`), ["BRAVO", "222", ""]);
  await loadCSV("plain.csv", "ID,Weakness,Status\n1,x,Ongoing\n");
  assert.deepEqual(await run(`return [$("m-system").value, $("m-sysid").value]`), ["", ""]);
});

test("any change clears the old result; failed loads lock the later steps", { skip }, async () => {
  const shown = () => run(`return !$("result").hidden`);
  for (const change of [`$("m-sysid").value = "9"; $("m-sysid").dispatchEvent(new Event("input"))`, `$("keep-extras").click()`, `const s = document.querySelector("#map-body select"); s.value = ""; s.dispatchEvent(new Event("change"))`,
    `const n = document.querySelector("#file-meta input"); n.value = 2; n.dispatchEvent(new Event("change"))`]) {
    await loadCSV("a.csv", CSV); await generate(); assert.ok(await shown(), change);
    await run(change); assert.ok(!(await shown()), change);
  }
  for (const [name, content, message] of [["book.xlsx", "PK", /not a CSV/], ["empty.csv", "", /is empty/]]) {
    await loadCSV("a.csv", CSV); await generate();
    await choose("csv-input", name, content);
    await until(() => run(`return $("file-meta").textContent.includes(${JSON.stringify(name)})`), name);
    assert.match(await run(`return $("file-meta").textContent`), message);
    assert.deepEqual(await run(`return [$("result").hidden, $("card-map").inert, $("card-meta").inert, $("card-out").inert]`), [true, true, true, true]);
  }
});

test("unmatched columns: kept by default, left out on request; a missing description column stops it", { skip }, async () => {
  await loadCSV("a.csv", CSV);
  assert.equal(await run(`return $("unused-names").textContent`), "Location");
  await generate();
  assert.ok(await run(`return document.querySelector("pre.json").textContent.includes("Building 5")`));
  await run(`$("keep-extras").click()`);
  assert.ok((await generate()).notes.some(n => n.includes("left out of the file: Location")));
  assert.ok(!(await run(`return document.querySelector("pre.json").textContent.includes("Building 5")`)));
  await run(`const s = document.querySelector('select[aria-label="Weakness description"]'); s.value = ""; s.dispatchEvent(new Event("change"))`);
  assert.match((await generate()).banner, /Pick the column/);
});

test("odd encodings and broken quotes are announced", { skip }, async () => {
  await loadCSV("win.csv", Buffer.from("ID,Weakness,Status\n1,Server\x92s banner,Ongoing\n", "latin1"));
  assert.match(await run(`return $("file-meta").textContent + $("map-body").textContent`), /isn't UTF-8[\s\S]*Server’s banner/);
  await loadCSV("quote.csv", 'ID,Weakness,Status\n1,"never closed,Ongoing\n2,b,Ongoing\n');
  assert.ok((await generate()).notes.some(n => n.includes("line 2")));
});

test("hostile text is shown as text", { skip }, async () => {
  const evil = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
  const cell = `"${evil.replace(/"/g, '""')}"`;
  await loadCSV("evil.csv", `System Name: ${evil}\nID,Weakness,Control,Status,${cell}\n${cell},${cell},${cell},${cell},${cell}\n`);
  await generate();
  await run(`click("Open in viewer")`);
  await sleep(100);
  assert.deepEqual(await run(`return [window.pwned ?? null, document.querySelectorAll("main img, main script").length]`), [null, 0]);
});

test("viewer: bad files get a message, never a blank page", { skip }, async () => {
  await run(`$("tab-view").click()`);
  const nested = `{"plan-of-action-and-milestones":${'{"x":['.repeat(3000)}1${"]}".repeat(3000)}}`;
  for (const [name, content, message] of [["notjson.json", "{oops", /not valid JSON/], ["other.json", '{"catalog":{}}', /Not an OSCAL POA&M/], ["nested.json", nested, /couldn't be shown|does not pass/], ["odd.json", '{"plan-of-action-and-milestones":{"poam-items":[null,{}],"metadata":{"last-modified":7}}}', /does not pass/]]) {
    await choose("json-input", name, content);
    await until(() => run(`return $("view-source").textContent === ${JSON.stringify(name)} && $("viewer").textContent.length > 0`), name);
    assert.match(await run(`return $("viewer").textContent`), message, name);
  }
});

test("marking above the column names reaches the file, and can be edited", { skip }, async () => {
  await loadCSV("marked.csv", "***** UNCLASSIFIED//EXAMPLE *****\n" + CSV);
  assert.equal(await run(`return $("m-marking").value`), "UNCLASSIFIED//EXAMPLE");
  await generate();
  assert.ok(await run(`return /"name": "marking",\\s+"value": "UNCLASSIFIED\\/\\/EXAMPLE"/.test(document.querySelector("pre.json").textContent)`));
  await loadCSV("plain.csv", CSV);
  assert.equal(await run(`return $("m-marking").value`), "");
});

test("keyboard only: every control can be reached, shows focus and has a name", { skip }, async () => {
  const key = async (k, code) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }); };
  await run(`$("use-sample").click()`); await generate();
  await run(`document.activeElement.blur(); scrollTo(0, 0)`);
  const seen = [];
  for (let i = 0; i < 60; i++) {
    await key("Tab", 9);
    const at = await run(`const e = document.activeElement; if (e === document.body) return null; const ring = e.matches(".picker") ? e.nextElementSibling : e;
      return { id: e.id || e.textContent.trim().slice(0, 20), ring: getComputedStyle(ring).outlineStyle !== "none", name: !!(e.getAttribute("aria-label") || e.labels?.length || e.textContent.trim()) }`);
    if (!at || seen.some(s => s.id === at.id && at.id === "tab-convert")) break;
    seen.push(at);
  }
  for (const id of ["tab-convert", "theme-toggle", "csv-input", "use-sample", "m-sysid", "generate"]) assert.ok(seen.some(s => s.id === id), `${id} not reached: ${seen.map(s => s.id)}`);
  assert.deepEqual(seen.filter(s => !s.ring || !s.name), []);
  await run(`$("tab-convert").focus()`);
  await key("ArrowRight", 39);
  assert.deepEqual(await run(`return [document.activeElement.id, $("view-view").hidden]`), ["tab-view", false]);
  assert.match(await run(`return $("announce").textContent`), /^Valid OSCAL file: 6 items, 3 things to check/);
});

test("tabs, theme and phone width", { skip }, async () => {
  assert.equal(await run(`const before = getComputedStyle(document.body).backgroundColor; $("theme-toggle").click(); return getComputedStyle(document.body).backgroundColor !== before`), true);
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const fits = () => run(`return document.documentElement.scrollWidth <= innerWidth`);
  await run(`$("use-sample").click()`); await generate();
  assert.ok(await fits(), "convert view");
  await run(`click("Open in viewer")`);
  assert.ok(await fits(), "viewer");
});

test("5,000 rows convert in a few seconds", { skip }, async () => {
  await loadCSV("big.csv", "ID,Weakness,Control,Status,Due Date\n" + Array.from({ length: 5000 }, (_, i) => `${i},Weakness ${i},AC-2,Ongoing,12/31/2026`).join("\n"));
  const start = Date.now();
  assert.match((await generate()).banner, /^Valid/);
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});

test("the page made no network requests and logged no errors in any test above", { skip }, () => {
  assert.deepEqual(requests, []);
  assert.deepEqual(problems, []);
});
