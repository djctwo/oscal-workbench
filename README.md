# OSCAL Workbench

Turn a spreadsheet POA&M (for example an eMASS export saved as CSV) into an
[OSCAL](https://pages.nist.gov/OSCAL/) 1.2.3 Plan of Action and Milestones, validated against NIST's
official JSON schema. Then open any OSCAL POA&M and read it as a table.

**[Try it in your browser](https://djctwo.github.io/oscal-workbench/)** with the built-in sample (fake data).

![OSCAL Workbench: a spreadsheet POA&M converted and validated against the NIST schema (built-in fake sample)](docs/screenshot.png)

**One HTML file. Works offline. Your files are never uploaded.** The page makes no network requests. A
Content-Security-Policy backs that up by blocking fetches, images, outside scripts, forms and WebSockets. The only
links that leave the page are the ones to this repository. The schema validator is compiled ahead of time, so the page needs no `eval`.

## Use it
1. Download [`dist/oscal-workbench.html`](dist/oscal-workbench.html) and open it in a browser (double-click works; no server, no install).
2. Drop in a CSV. Title rows above the header are fine; the header row is found automatically.
3. Check the column matches (eMASS POA&M column names are recognized), add system details, generate.
4. Download the `.oscal.json` file. It's already checked against the NIST schema.

Try it with **"try the built-in sample"**. The sample is synthetic data.

**Working with real system data?** Use the downloaded file on a computer approved for that data, not the web page.
Please don't attach real POA&M data to a GitHub issue.

## How spreadsheet columns map to OSCAL
| Spreadsheet | OSCAL |
|---|---|
| Each row | one `poam-item`, with its own `risk` and `observation` |
| Control vulnerability description | item/risk/observation description. If it's blank, another description or title column is used and the row is listed |
| Security control number(s) | one `finding` per 800-53 control (`target-id` like `ac-2.1_obj`, not-satisfied). Closed items get no finding. The full cell is always kept as a property |
| Status | `risk.status` (`open`, `remediating`, `closed`, `deviation-approved`, …) |
| Scheduled completion date | `risk.deadline` |
| Date found | `observation.collected` (if missing, the time of conversion, with a remark that says so) |
| Security marking line above the column names | `metadata` property `marking` |
| Milestones with completion dates | `remediations[].tasks[]` of type `milestone`, dated when a date is in the text |
| Mitigations | `risk.mitigating-factors` |
| Severity, raw severity, likelihood, impact, residual risk | `risk.props` |
| Source, security checks, devices affected | `observation.props` |
| Comments | `poam-item.remarks` |
| Impact and threat descriptions | `risk.statement` |
| Any other column | a property on the `poam-item` named `column-…`, unless you turn that off in step 2 |

Ratings and other fields without a direct match are kept as properties in this project's namespace (`NS` in `src/core.js`).
Rows the tool can't use are listed with their spreadsheet row number, never dropped silently.

### What to check
"Valid" means the file passes NIST's JSON schema. It doesn't mean the content is right, so read the notes shown with the result.
- **Status:** common wording such as "Ongoing", "Completed" or "Risk Accepted" is matched exactly. Anything else gets a
  cautious guess and is listed for you to check. A guess is never `closed` or `deviation-approved`.
- **Dates:** `05/06/2026` is read US style, as May 6. `05.06.2026` is read as 5 June.
  If a cell holds several dates, the latest is used and the row is listed.
- **Controls:** only controls in the NIST SP 800-53 Rev 5 catalog. Ones Rev 5 withdrew, such as SA-12, are kept and listed. CCIs, STIG IDs and 800-171 numbers are kept as text.
  `AC-2.1` counts as AC-2, because eMASS writes assessment procedures that way. Write enhancements as `AC-2(1)`.
- **Extra rows:** eMASS puts each further milestone on its own row. Those rows are added to the item above.
- **Ranges** like "AC-1 through AC-6" aren't filled in. List each control.

## Tested with
- **Layouts:** the eMASS import template, a POA&M made by MITRE's `saf` tool from STIG checklists (438 items), FedRAMP's template, and the
  column names used by STIG Manager and MCCAST. All with public or made-up content.
- **OSCAL rules:** `oscal-cli` 3.2.0, which checks more of NIST's rules than the JSON schema does.
- **Excel for Mac:** each of its CSV formats. **Browsers:** Chrome, Firefox and WebKit (Safari's engine) on a Mac.

**Not tested:** an export from a live eMASS system, Windows, and importing the result into eMASS or another compliance tool.
Some locked-down computers block scripts in HTML files opened from disk; the tool won't run there.
If something looks wrong, please open an issue with a made-up row that shows it.

## Develop
```
npm install        # Ajv, build/test only
npm test           # conversion tests, random messy files, and the built page in Chrome (skipped if Chrome isn't installed)
npm run build      # writes dist/oscal-workbench.html
```
`src/core.js` holds the conversion logic (no DOM), `src/ui.js` the page, `scripts/build.mjs` inlines
everything into one file.

## Roadmap
- SSP (system security plan) conversion from control-implementation spreadsheets
- `.xlsx` input without a CSV step
- Scan results (ACAS/Nessus, STIG checklists) → OSCAL assessment results

## Who made this
Douglas Cleary. I work in information security and compliance. I design and direct this project and build it with Claude Code.

## License
Apache-2.0. Copyright 2026 Douglas Cleary. See `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`.
