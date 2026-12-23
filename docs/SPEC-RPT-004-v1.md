# SPEC-RPT-004: Item margin & markup report

**Status:** v1 DRAFT, not yet gated. Implements `docs/REQ-RPT-004-v6.md` (requirements-gate round 4: PASS; D1-D6 all decided, D6 = exclude Pro-forma by default, operator 2026-12-23). Next: `node scripts/check-req-citations.js docs/SPEC-RPT-004-v1.md`, then `spec-gate`.
**Version target:** v2.9.129. **Files touched:** `index.html`, `tests/run.js`, `.gitignore`, docs. **Schema impact:** none (nothing stored, nothing synced, no new `K` key, no `DB` entity, no Supabase). No `schema-migration-reviewer` pass needed (state this to the gate).
**Baseline:** working branch v2.9.128, `1484/1484`. Line numbers below were measured on that tree and **must be re-measured at build**.

---

## 1. Change list

| ID | What | Where (`index.html`) |
|---|---|---|
| C1 | Overlay `#ov-imr` (filters, summary banners, table, reconciliation, notes) | immediately after the `#ov-pl` block (starts line 1034) |
| C2 | "Item margin" button in the invoice toolbar Reports row | after the P&L button (line 324) |
| C3 | Pure helper layer (no DOM, no writes) | new block between `exportPLCSV()` (ends ~11221) and the `// ── BUYERS` banner |
| C4 | Renderer `renderItemMargin()`, opener `openItemMargin()`, handlers | same block, after C3 |
| C5 | Two CSV exporters `exportItemMarginItems()` / `exportItemMarginLines()` | same block |
| C6 | `.gitignore`: add `item-margin-*.csv` | `.gitignore` next to line 15 (`pl-report-*.csv`) |
| C7 | Version strings, in-app changelog, `AI_SYSTEM_PROMPT` paragraph, user guide, docs | per CLAUDE.md delivery list |

No existing function is modified except: nothing. C2 only adds a button. `invLineHasCostBasis()`, `cInv()`, `plInvCogs()`, `iCalc()`, `renderPLReport()` are **not touched** (a test asserts their source text is unchanged for the three that matter: see T-NOCHG).

## 2. Helper layer (C3), exact contracts

All helpers are plain `function` declarations (so the test harness sees them on `ctx`), no module state, no DOM access, no writes. Inputs are read, never mutated (a test deep-freezes the fixture).

```js
// REQ-RPT4-008 / B2. One currency normaliser.
function rptCurNorm(x) { var c = String(x || 'USD').trim().toUpperCase(); if (!c) c = 'USD'; return c === 'CNY' ? 'RMB' : c; }
```
(blank, null, undefined and `0` become `'USD'` through `x || 'USD'`; a whitespace-only string trims to `''` and is caught by the `if (!c)` line. Pinned by T-CUR.)

```js
// cInv()'s invoice-level cost gate (index.html 6488-6489), over EVERY line of every lineType.
function rptItemGate(inv) {
  var lis = inv.lineItems || [];
  var lid = lis.some(function(li){ return li.lid && DB.li.find(function(x){ return x.id === li.lid; }); });
  var exp = lis.some(function(li){ return li.unitCost !== undefined; });
  return !!(lid || exp);
}
```

```js
// REQ-RPT4-011: classify ONE line. First match wins. Pure.
// returns {bucket, sub, rev, cost, qty, up, cu, rec, costOnInv, key, label}
function rptItemLineModel(inv, li, gate) {
  var q = +li.qty || 0, u = +li.up || 0;
  var rec = li.lid ? DB.li.find(function(x){ return x.id === li.lid; }) : null;
  var cu = rec ? (+rec.cost || 0) : (gate ? (+li.unitCost || 0) : 0);
  var out = { bucket:'', sub:'', rev:q*u, cost:q*cu, qty:q, up:u, cu:cu, rec:rec||null,
              costOnInv: (li.unitCost !== undefined ? +li.unitCost || 0 : null) };
  var lt = li.lineType;
  if (lt === 'pass-through') { out.bucket = 'pass'; return out; }
  if (lt === 'charge')       { out.bucket = 'charge'; return out; }
  if (lt && lt !== 'product'){ out.bucket = 'other'; return out; }
  if (!isFinite(q) || !isFinite(u)) { out.bucket = 'unreadable'; out.rev = 0; out.cost = 0; return out; }
  if (q <= 0)                { out.bucket = 'returns'; return out; }
  if (!(isFinite(cu) && cu > 0)) { out.bucket = 'nocost'; out.sub = rec ? 'c' : 'a'; return out; }
  if (rec && rptCurNorm(rec.cur) !== rptCurNorm(inv.cur)) { out.bucket = 'curmismatch'; return out; }
  out.bucket = 'product';
  return out;
}
```
Notes the gate must check: (1) `lt` falsy (missing, `''`, `null`) falls through to product, matching `li.lineType||'product'`; (2) `+li.qty||0` makes `Infinity` stay `Infinity` (truthy), `NaN`/non-numeric become 0, exactly `cInv()`'s `liT` expression; (3) a non-finite `cu` on a line that is otherwise a product reaches the `nocost` step because `isFinite(cu)` is false, and the invoice is placed in exemption (ii) by `rptItemRows` (it tests `isFinite(model.cost)`); (4) the Unreadable branch zeroes `rev` and `cost` as REQ-RPT4-011 step 2 says; (5) for pass/charge/other lines `cost` stays `q*cu` (`cInv()`'s per-line cost) so the cost tie holds bucket by bucket; (6) `costOnInv` is `li.unitCost` as saved (or null when undefined), used only for the "catalogue cost changed" marker.

```js
// Row key and label (REQ-RPT4-002). Pure.
function rptItemKey(li, m) {
  if (m.rec) return 'L:' + m.rec.id;
  var d = String(li.desc || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return 'D:' + d + '|' + String(li.supId || '');
}
```
A line with a dangling `lid` has `m.rec === null`, so it keys on description + `supId` (never dropped, REQ-RPT4-002). The label is `rec.num + ' ' + rec.desc` for catalogue rows, else the trimmed original description with a "not in catalogue" tag.

```js
// Weighted figures. null = n/a. Pure.
function rptMarginPct(rev, cost) { return rev > 0 ? (rev - cost) / rev * 100 : null; }
function rptMarkupPct(rev, cost) { return cost > 0 ? (rev - cost) / cost * 100 : null; }
```
Both are the only margin/markup formulas in the report (REQ-RPT4-011). `qteLineMargin()` is not used. The floor test is `m !== null && m < qteMinMargin() - 1e-5` (same constant and tolerance as `qteLineFlag()`), in one helper `rptBelowFloor(m)` so the table, expanded view, CSV and filter agree.

```js
// Invoice-level filtering (REQ-RPT4-001). opts = {from,to,statuses:{Sent:1,...,other:0/1},buyer,cur}
function rptItemInvoices(opts)  // -> { invs:[...], excl:{unreadableDate:n, noReadableDate:n}, statusCounts:{...}, otherBlank:n, noItems:{n,grand} }
```
Filtering order: (1) drop credit notes/goodwill/`isCN` and `inv.status === 'Cancelled'` (exact, as the P&L); (2) date via `invInDateRange(inv, from, to)`: when a range is set and the date is unreadable the invoice is counted in `unreadableDate` and dropped; when no range is set, unreadable-date invoices are kept and counted in `noReadableDate`; (3) status: `STATUS_ORDER` minus Cancelled gives five selectable values; a status that is blank or not one of the five maps to the choice `other`; (4) buyer: exact `inv.buyer` string equals the selection (blank selection = all); (5) currency is **not** filtered here (it is a per-currency partition, REQ-RPT4-008). Invoices with no `lineItems` (or empty) are removed from the itemised set and counted in `noItems` with `cInv(inv).grand` (REQ-RPT4-006 "not itemised").

```js
// Whole-report model. opts as above plus {cur}. Pure.
function rptItemRows(invs, opts)
// -> { cur: 'USD', currencies:[{cur,count}], 
//      rows:[ {key,label,rec,notInCat,supId,qty,invCount,rev,cost,gp,margin,markup,lines,minLine,maxLine,belowCount,belowFloor,costChanged,costOnInvAvg,lineDetail:[...] } ],
//      summary:{ product:{rev,cost}, nocost:{n,rev,subA,subC}, curmismatch:{n,rev}, pass:{rev,cost}, charge:{rev,cost}, other:{rev,cost}, returns:{rev,cost}, unreadable:{n} },
//      recon:{ revTie:{sumBuckets,sumLiT,diff,ok}, costTie:{sumBuckets,sumCogs,diff,ok},
//              lists:{ storedTotal:[], unreadable:[], nonFinite:[], gateStoredCost:[], plDiffers:[], untied:[] },
//              creditNotes:n, notItemised:{n,grand} } }
```
Algorithm, per currency partition (`rptCurNorm(inv.cur)`):
1. For each itemised invoice: `gate = rptItemGate(inv)`; `c = cInv(inv)`; map every line through `rptItemLineModel`; `sumRev = Σ m.rev`; `sumCost = Σ m.cost`.
2. **Exemption (ii)** if any line is `unreadable`, or `!isFinite(sumCost)`, or `!isFinite(c.cogs)`: push to `lists.unreadable` (if an unreadable line) or `lists.nonFinite`; skip both ties and the P&L row for this invoice; its lines still contribute to row figures when classified `product` (their revenue is real) **except** that an invoice with an unreadable line contributes only its non-unreadable lines.
3. **Revenue tie:** mirror `cInv()`'s own fallback condition (lines 6461-6463) once: `fallback = ((gLive === 0 || sumRev === 0) && +inv.calc_grandTotal > 0)`, where `gLive = sumRev + sumRev*(+inv.taxRate||0) + chgs` and `chgs = (+inv.lf||0)+(+inv.ins||0)+(+inv.leg||0)+(+inv.isp||0)+(+inv.oth||0)`, coerced exactly as `cInv()` does at 6442-6446 (live `liT` there is `sumRev` because both are `Σ (+qty||0)*(+up||0)`). If `fallback`: push to `lists.storedTotal`, exempt from the revenue tie. Else add to the tie: `revTie.sumBuckets += sumRev`, `revTie.sumLiT += c.liT`. After the loop `ok = |diff| < 0.005`. Any invoice for which `!fallback` and `|sumRev − c.liT| ≥ 0.005` is pushed to `lists.untied` (**must always be empty in tests**; if non-empty on screen the report prints "reconciliation does not tie" with the list).
4. **Cost tie:** if `!gate && inv.calc_cogs && +inv.calc_cogs > 0` (REQ exemption (i), `cInv()`'s own read of the stored value, lines 6492-6494): push to `lists.gateStoredCost`, exempt. Else add `sumCost` to `costTie.sumBuckets` and `c.cogs` to `costTie.sumCogs`; `ok = |diff| < 0.005`.
5. **P&L differs row:** for every itemised invoice **not** in exemption (ii): if `|plInvCogs(inv) − sumCost| > 0.005` push `{num, plCogs, reportCost:sumCost, diff}`. (A gate-failing invoice with stored cost lands here **and** in `gateStoredCost`; that is intended, they are different statements.)
6. Row accumulation for `product` lines only: `rev, cost, qty += `; `lines++`; per-line margin `rptMarginPct(m.rev, m.cost)` enters min/max only when `m.rev > 0`; invoice ids kept in a `Set`-like object so `invCount` is distinct invoices; `costChanged = (m.rec && m.costOnInv !== null && isFinite(m.costOnInv) && Math.abs(m.costOnInv − m.cu) > 0.005)` for at least one line; row `gp = rev − cost`, `margin = rptMarginPct(rev,cost)`, `markup = rptMarkupPct(rev,cost)` (so a product row whose lines all have `up = 0` shows `margin n/a`, `markup −100%`); `belowFloor = rptBelowFloor(margin)`; `belowCount = lines whose own margin is below floor`.
7. Summary buckets accumulate `rev`/`cost`/counts; `nocost.subA`/`subC` count by sub-reason; `curmismatch` counts lines. Pass/charge/other/returns revenue and cost shown; `unreadable` count only.
8. Currency list and default currency: counts of itemised invoices per `rptCurNorm(inv.cur)`; default = highest count, ties alphabetical; `opts.cur` overrides when present in the list.

`rptItemRows` returns data for **one** currency (the selected one) plus the list of currencies; it never sums across currencies (AC-5/AC-16). Its sort is not applied here; sorting is a pure `rptItemSort(rows, key, dir)` where `null`/`n/a` values sort lowest (ascending: first; descending: last) and ties fall back to label.

## 3. Screen (C1, C4)

**Overlay markup** (`#ov-imr`, modal max-width 1100px, scroll body). Controls: From / To (`imr-from`, `imr-to`, default current year as `openPLReport()`), status checkboxes `imr-st-Sent|Partially Paid|Paid|Pro-forma|Draft|other` (default checked: Sent, Partially Paid, Paid; **Pro-forma, Draft and other/blank unchecked**, D6), Buyer select (`imr-buyer`, built from distinct `inv.buyer`), Currency select (`imr-cur`, visible only when more than one currency), Supplier select (`imr-sup`, row filter), Search input (`imr-q`, row filter: description, SKU, LI num, case-insensitive substring), three row-filter checkboxes (`imr-below`, `imr-nocost`, `imr-notcat`), `Export items CSV`, `Export lines CSV`, Close. Controls call `renderItemMargin()` on change/input (a text search uses `oninput`).

**Invoice filters vs row filters.** Date, status, buyer and currency decide which invoices exist and therefore the reconciliation. Supplier, search and the three row checkboxes only hide **rows** after the model is built; the reconciliation and bucket summaries are never narrowed by them (stated on screen: "Reconciliation covers the invoices selected above, not the row filters").

**Layout, top to bottom:** (1) amber banners (built with `rptCurWarnBox()` and `san()`): other currencies present and their counts; unreadable-date excluded/no-readable-date; "(other / blank) status: N invoices not shown"; "N invoices not itemised (revenue X): not in this report"; the No-usable-cost banner (REQ-RPT4-005); demo notice when the filtered set is empty and `DB.inv.some(function(i){return i._demo===true;})`: "No invoices match the status filter; demo data is Pro-forma"; (2) the product table, header cells clickable to sort (default revenue descending), columns: Item, Qty, Lines, Invoices, Revenue, Cost, Gross profit, Margin %, Markup %, Min line %, Max line %, Flags (below floor, `cost changed`, `n lines no cost`); the totals row is labelled **"Product lines (with cost basis)"**, never "Total"; (3) summary rows (No usable cost, Cost currency mismatch, Pass-through, Charges, Other line types, Returns/zero-quantity, Unreadable); (4) reconciliation block (revenue tie, cost tie, the lists of REQ-RPT4-006 with invoice numbers escaped by `san()`, credit-note total, P&L-differs table); (5) the honesty note of REQ-RPT4-010 (verbatim list: margin on selling price, ex tax, product lines only, cost basis, exclusions, status filter, invoiced margin not cash, returns not netted).

**Expand:** clicking a row toggles `_imrOpen[key]` (a module-level object; it is UI state like `cRfqEditId`, not `DB`; `resetDB()` does not clear it, tests reset it) and renders a nested table of `lineDetail` (invoice number, date, buyer, qty, sell, cost used, cost on invoice, margin, markup, status). A catalogue row also gets a "History" link `openLIHist(rec.id)`. Every string interpolated (desc, SKU, buyer, supplier name, invoice number, label) goes through `san()`; the row key is **never** interpolated into an inline handler: rows use `data-k` plus a delegated handler on the table body reading `event.target.closest('tr[data-k]')` (avoids the `SEC-GAP-028` class for a new surface). A test plants `"'><img>` in a description and asserts it is escaped and the handler works.

**Opener** `openItemMargin()`: sets defaults only when empty (as `openPLReport()`), resets `_imrOpen = {}` and sort state, calls `renderItemMargin()`, then `G('ov-imr').classList.add('on')`. Re-opening keeps filter inputs (they are DOM values), like the P&L.

## 4. Export (C5)

Both exporters call the same `rptItemRows()` with the **current** filter state (row filters applied identically on screen and in CSV) and build text with `csvRow()` (so `csvSafe()` applies), prefix `\uFEFF`, and download through `dlText(name, text, 'text/csv')`. Filenames: `item-margin-items-<YYYY-MM-DD>.csv`, `item-margin-lines-<YYYY-MM-DD>.csv` (date from `today()`). First rows are `['Filter','From',v]`, `['Filter','To',v]`, `['Filter','Statuses',list]`, `['Filter','Buyer',v]`, `['Filter','Currency',v]`, `['Filter','Search',v]`, a blank row, then the header and data. Items mode columns: Item, SKU, Supplier, In catalogue, Qty, Lines, Invoices, Currency, Revenue, Cost, Gross profit, Margin %, Markup %, Min line %, Max line %, Below floor, Cost changed since invoicing, Lines with no usable cost. Lines mode: Invoice, Date, Buyer, Status, Item, SKU, Supplier, Bucket, Sub-reason, Qty, Unit price, Unit cost used, Unit cost on invoice, Revenue, Cost, Line margin %, Line markup %, Currency. `n/a` prints as the empty string, never `0` or `Infinity`. The lines exporter calls `toast('Line-level export contains buyer names (personal data for sole traders); keep it out of the repository')` **after** the download is triggered. No network, no storage, no `DB` write.

## 5. Tests (`tests/run.js`)

Placement: pure/sync `test()` blocks go **before** the first `testAsync` that relies on shared mock state (per the REQ-QTE-008 harness rule); all tests here are synchronous. A fixture factory `imFx()` calls `resetDB()`, sets `ctx.DB.li = []`, `ctx.DB.sup = []`, resets `_imrOpen`, and sets every `imr-*` mock element to its default (**including a reset of any value a previous test left**; the module-level `mockElements` leak is the known hazard) and `imInv()`/`imLine()` build synthetic invoices (fictional names only: `Example Buyer Ltd`, `Sample Widget`). The `qteMinMargin()` value is pinned per test via `AS.minMarginPct` and restored in `finally`.

| ID | Covers | Assertions |
|---|---|---|
| T-CUR | AC-15, rptCurNorm | blank/null/undefined/`'  '`/`0` → USD; `'usd '` = `'USD'`; `CNY` = `RMB`; `GBP` ≠ `USD` |
| T-GATE | REQ-004 | gate true via one resolvable `lid`; true via `unitCost: null` and `unitCost: 0` on a **charge** line; false when no lid resolves and every `unitCost` undefined |
| T-CLS | AC-18/18b, 011 | one assertion per step and per precedence pair: pass/charge/other ignore qty; `'service'` with `qty ≤ 0` → other; `Infinity` `up` with `qty` 0 → unreadable; `qty ≤ 0` + GBP-costed link on USD invoice → returns; zero-cost link + mismatch → nocost sub `c`; dangling lid with `unitCost` > 0 → product (own cost); dangling lid with `unitCost` 0 → nocost sub `a`; `lineType ''`/missing → product |
| T-MATH | AC-1, AC-6 | hand-computed weighted margin/markup for a 3-invoice item; min/max line margin; `up = 0` line `n/a` and excluded from min/max; revenue 0 and cost 0 give `null`, never `NaN`/`Infinity`; same lid twice on one invoice counts `invCount` once |
| T-NOCOST | AC-2, AC-14 | line with no basis and zero-cost linked line excluded from margin, counted with revenue and sub-reasons; `invLineHasCostBasis()` still true for the zero-cost link (helper unchanged) |
| T-CURMM | AC-15 | `rec.cur='GBP'` on USD invoice → `curmismatch`; same on GBP invoice → product; blank/null `rec.cur` on GBP invoice → mismatch; a fixture using `currency` instead of `cur` does **not** fire |
| T-RECON | AC-3, AC-16 | revenue tie across all buckets within 0.005; fallback invoice (every `up` 0, stored `calc_liTotal`, positive `calc_grandTotal`) listed under `storedTotal`, same without `calc_grandTotal` is not listed and ties; negative qty and `qty` 0 tie; non-numeric string `qty` coerces to 0; `Infinity` invoice listed/exempt; `lists.untied` empty in every fixture; two currencies give two independent ties |
| T-COST | AC-13, AC-4 | gate-passing invoice: Σ cost over every bucket equals `cInv().cogs` (include a pass-through whose lid resolves, a charge with `unitCost`, a negative catalogue cost, a mismatch line); no stored cost → also equals `plInvCogs()`; gate-failing with stored `calc_cogs` > 0 → listed in `gateStoredCost` **and** `plDiffers`, report cost 0; stale stored `calc_cogs` on an itemised invoice → `plDiffers` with both figures; no stored cost → not in `plDiffers`; non-finite cost invoice listed only under `nonFinite`, not in `plDiffers`; a stored `"12abc"` follows the parse rule (REQ §exemption) |
| T-CHG | AC-4 | changing a catalogue cost after invoicing changes cost used (live) and sets `costChanged` with both figures |
| T-FILT | AC-7, 19, 20 | default statuses; Draft/Pro-forma only when checked; Cancelled never offered and never present (also `'cancelled'` lower-case lands in other/blank); blank/unknown status only under other/blank with count; date-range unreadable date excluded + counted, cleared range included + counted; buyer filter; credit notes excluded; row filters (supplier, search over desc/SKU/LI num, below-floor, no-usable-cost, not-in-catalogue) hide rows but leave the reconciliation unchanged |
| T-FLOOR | AC-8 | row flagged at `margin < floor − 1e-5`; changing `AS.minMarginPct` moves the flag; an invalid stored value resolves to 10; a row exactly at the floor is not flagged |
| T-SORT | REQ-007 | every column sorts; `n/a` is lowest (first ascending, last descending); ties fall back to label |
| T-CUR2 | AC-5 | mixed currencies: separate rows per currency, default currency = most common (tie alphabetical), nothing summed across, banner names the others |
| T-DEMO | A5 | demo-only (`_demo`) Pro-forma data with default filter → empty table and the demo notice text |
| T-XSS | AC-12 | `"'><img src=x onerror=1>` in description, supplier, buyer and invoice number is escaped in table, expanded view, banners and reconciliation lists; row click toggles without an inline-handler key |
| T-CSV | AC-9, 21 | both modes start with `\uFEFF`; filter rows present; a description starting `=` is neutralised (`'=`); `n/a` prints empty; column count equals header count on every row; filenames `item-margin-items-`/`item-margin-lines-`; toast text only on the lines export; `.gitignore` contains `item-margin-*.csv` (read the file in the test) |
| T-NOWRITE | AC-10 | `DB` (JSON) and `localStorage` mock are byte-identical before and after open, every filter change, expand, sort and both exports |
| T-NOCHG | process | the source text of `plInvCogs`, `invLineHasCostBasis` and `cInv` equals the pinned text captured at build (guards "report only", the `T-18` pattern) |
| T-VER | housekeeping | the three version strings read v2.9.129 |

Expected suite delta: about 20 new tests, `1484 → ~1504`; retargeted tests: none expected (no shipped behaviour changes). The gate should check this claim against the final run.

## 6. Mutation tests (each reverted in a scratch copy, the predicted test must fail)

| # | Mutation | Must fail |
|---|---|---|
| M1 | `rptItemLineModel` uses `invLineHasCostBasis()` instead of `cu > 0` (zero-cost link counted as basis) | T-NOCOST |
| M2 | drop the `rptCurNorm` comparison (always product) | T-CURMM |
| M3 | read `rec.currency` instead of `rec.cur` | T-CURMM (fixture with `cur`) |
| M4 | swap steps 3 and 5 (currency before returns) | T-CLS |
| M5 | classify `lineType` unknown as product | T-CLS |
| M6 | use `qty*up` without `+x||0` coercion | T-RECON (non-numeric qty) |
| M7 | `invCount` counts lines | T-MATH |
| M8 | include `up=0` lines in min/max | T-MATH |
| M9 | revenue tie ignores the `calc_grandTotal > 0` clause | T-RECON |
| M10 | P&L differs compares with `cInv().cogs` instead of the report sum | T-COST |
| M11 | gate evaluated over product lines only | T-GATE |
| M12 | cancelled match case-insensitive | T-FILT |
| M13 | row filters narrow the reconciliation | T-FILT |
| M14 | `n/a` sorts highest | T-SORT |
| M15 | skip `san()` on description in the expanded view | T-XSS |
| M16 | CSV uses `JSON.stringify` quoting instead of `csvRow()` | T-CSV |
| M17 | exporter writes `localStorage` | T-NOWRITE |
| M18 | default status set includes Pro-forma | T-FILT |
| M19 | floor uses `<=` / no tolerance | T-FLOOR |
| M20 | default currency picks the first alphabetical | T-CUR2 |

## 7. Documentation and delivery

Version v2.9.129 (title, nav badge, `AI_SYSTEM_PROMPT` self-description line, and the `## Tools and data (v2.9.129)` heading), in-app changelog block, **`AI_SYSTEM_PROMPT` paragraph** (what the report is, where it opens, default statuses, the exclusions, the live-over-saved cost rule, per-currency rows, the "No usable cost" bucket, that it is read-only and that cost data is not sent anywhere; no apostrophes in the single-quoted string), `docs/user-guide.md` section with a worked example and the data-quality warning, `docs/version-history.md`, `docs/known-gaps.md` (RPT-GAP-005..: P&L still prefers a stored `calc_cogs`; catalogue currency mismatch also affects the P&L; no quote-stage margin report; no FX history so no conversion; CSV line mode contains buyer names), `STACKD_CONTEXT.md` backlog, `docs/requirements-tracker.md`, `CLAUDE.md` paragraph and test count, `.gitignore`, Notion tracker (aggregate wording only). Real-browser check on a scratch copy (login overlay neutralised, never guessed): open the report on synthetic data, change each filter, expand a row, export both CSVs, compare the P&L total revenue/cost for a fully itemised fixture.

## 8. Gate notes and known risks

- **No schema change** and **no write path**; the only new persisted artefact is a downloaded file covered by the new `.gitignore` line.
- **Live-cost restatement:** the report's headline cost is the live catalogue cost (D2); disclosed on screen and in the guide.
- **First look will be unflattering** (earlier data check: 4 of 10 invoices had COGS 0). Do not tune the report to hide it.
- **Performance:** one pass over `DB.inv` lines with `DB.li.find` per line, O(lines × catalogue). Fine for the current size (tens of invoices); if the catalogue grows beyond ~5000 items, build an id→record map once per render (a one-line change inside `rptItemRows`); logged, not built.
- **Two behaviours deliberately stricter than the P&L:** zero-cost catalogue links and currency-mismatched costs are excluded from margin, not counted at 100% or mixed.
- **Process:** self-reviewed build, independent `spec-gate` then `build-gate`; `security-gate` lighter (read-only; CSV export surface and the escaping of imported strings).
