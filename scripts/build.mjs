// Builds dist/oscal-workbench.html: one self-contained file, no network, no eval.
// The NIST schema is compiled ahead of time into plain JS (Ajv standalone), so the page
// never needs `unsafe-eval`. Third-party notices go in too, because people download just this file.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { OSCAL_VERSION, TOOL_VERSION } from "../src/core.js";

const require = createRequire(import.meta.url);
const Ajv = require("ajv");
const standalone = require("ajv/dist/standalone").default;

const root = new URL("..", import.meta.url);
const read = p => readFileSync(new URL(p, root), "utf8");

const schema = JSON.parse(read("vendor/oscal_poam_schema.json"));
if (!schema.$id.includes(`/${OSCAL_VERSION}/`)) throw new Error(`schema ${schema.$id} does not match OSCAL_VERSION ${OSCAL_VERSION}`);
// allErrors would let a small broken file freeze the tab (error handling is quadratic), so stop at the first.
const ajv = new Ajv({ allErrors: false, strict: false, validateFormats: false, code: { source: true, lines: false } });
const validatorCode = standalone(ajv, ajv.compile(schema));
if (/\brequire\(/.test(validatorCode)) throw new Error("standalone validator still has require() calls; inline them before shipping");
if (/new Function|\beval\(/.test(validatorCode)) throw new Error("standalone validator uses eval; the CSP would block it");

const validator = `const validatePoam = (function () { const module = { exports: {} }; const exports = module.exports;\n${validatorCode}\nreturn module.exports.default || module.exports; })();`;
const core = read("src/core.js").replace(/^export\s+/gm, "");
const ui = read("src/ui.js");
const sample = read("samples/sample-emass-poam.csv");
if (/<\/script/i.test(sample + core + ui)) throw new Error("a source file contains </script and would break the page");

const notices = `${read("NOTICE")}\n${read("THIRD_PARTY_NOTICES.md")}`;
if (notices.includes("--")) throw new Error("notices contain --, which would end the HTML comment");

const html = read("src/template.html")
  .replace("/*@@NOTICES@@*/", () => notices)
  .replace("/*@@STYLES@@*/", () => read("src/styles.css"))
  .replace("/*@@VALIDATOR@@*/", () => validator)
  .replace("/*@@CORE@@*/", () => core)
  .replace("/*@@UI@@*/", () => ui)
  .replace("/*@@SAMPLE@@*/", () => "\n" + sample)
  .replaceAll("/*@@VERSION@@*/", TOOL_VERSION)
  .replaceAll("/*@@OSCAL@@*/", OSCAL_VERSION);

if (/\/\*@@[A-Z]+@@\*\//.test(html)) throw new Error("unreplaced placeholder in template");
mkdirSync(new URL("dist/", root), { recursive: true });
const target = process.argv[2] || new URL("dist/oscal-workbench.html", root); // a path argument builds elsewhere, for the tests
writeFileSync(target, html);
console.log(`dist/oscal-workbench.html  ${(html.length / 1024).toFixed(0)} KB  (OSCAL ${OSCAL_VERSION}, tool ${TOOL_VERSION})`);
