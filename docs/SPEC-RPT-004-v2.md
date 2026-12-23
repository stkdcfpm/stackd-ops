# SPEC-RPT-004: Item margin & markup report

**Status:** v2. `spec-gate` round 1 on v1: CONDITIONAL PASS (B1, B2 blocking; advisories 1-11; map in §9); round 2 on v2: **PASS**, no blocking findings, advisories A1-A7 folded in (§9). Ready to build on the operator's go-ahead. Implements `docs/REQ-RPT-004-v6.md` (requirements-gate round 4: PASS; D1-D6 all decided, D6 = exclude Pro-forma by default, operator 2026-12-23). The SPEC cites code by bare line number (the citation script only matches `index.html:NNN`), so every line was hand-checked by `spec-gate`.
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

No existing function is modified; C2 only adds an HTML button. `invLineHasCostBasis()`, `cInv()`, `plInvCogs()`, `iCalc()`, `renderPLReport()` are **not touched** (T-NOCHG pins their source text as captured at build; it guards only against edits made during this change, not against earlier drift).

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
Notes the gate must check: (1) `lt` falsy (missing, `''`, `null`) falls through to product, matching `li.lineType||'product'`; (2) `+li.qty||0` makes `Infinity` stay `Infinity` (truthy), `NaN`/non-numeric become 0, exactly `cInv()`'s `liT` expression; (3) a non-finite `cu` on a line that is otherwise a product reaches the `nocost` step because `isFinite(cu)` is false, and the invoice is placed in exemption (ii) by `rptItemRows` (it tests `isFinite(model.cost)`); (4) the Unreadable branch zeroes `rev` and `cost` as REQ-RPT4-011 step 2 says; (5) for pass/charge/other lines `cost` stays `q*cu` (`cInv()`'s per-line cost) so the cost tie holds bucket by bucket; (6) the `li.lid ? find : null` guard is `hasLidMatches`'s, whereas `cInv()`'s `cogsLive` runs `find(x.id === li.lid)` even for an undefined `lid` (a malformed catalogue record with no `id` would match a lid-less line there); this only matters for malformed data and is covered by one fixture in T-COST; (7) `costOnInv` is `li.unitCost` as saved (or null when undefined), used only for the "catalogue cost changed" marker.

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
//      rows:[ {key,label,rec,notInCat,supId,noCostLines,noCostRev,noCostSubA,noCostSubC,mismatchLines,mismatchRev,excluded,qty,invCount,rev,cost,gp,margin,markup,lines,minLine,maxLine,belowCount,belowFloor,costChanged,costOnInvAvg,lineDetail:[...] } ],
//      summary:{ product:{rev,cost}, nocost:{n,rev,subA,subC}, curmismatch:{n,rev}, pass:{rev,cost}, charge:{rev,cost}, other:{rev,cost}, returns:{rev,cost}, unreadable:{n} },
//      recon:{ revTie:{sumBuckets,sumLiT,diff,ok}, costTie:{sumBuckets,sumCogs,diff,ok},
//              lists:{ storedTotal:[], unreadable:[], nonFinite:[], gateStoredCost:[], plDiffers:[], untied:[] },   // excluded lines live on rows[].excluded and flat in the lines CSV
//              creditNotes:n, notItemised:{n,grand} } }
```
`sumRev` and `sumCost` in step 1 are the **raw** sums, taken before any zeroing; step 2's non-finite test reads those raw values, and only afterwards are non-finite line figures replaced by 0 for the accumulators. Algorithm, per currency partition (`rptCurNorm(inv.cur)`):
1. For each itemised invoice: `gate = rptItemGate(inv)`; `c = cInv(inv)`; map every line through `rptItemLineModel`; `sumRev = Σ m.rev`; `sumCost = Σ m.cost`.
2. **Exemption (ii)** if any line is `unreadable`, **or `!isFinite(sumRev)`, or `!isFinite(c.liT)` (this covers a pass-through, charge or other line whose `qty` or `up` is ±Infinity, which REQ-RPT4-011 step 1 never sends to Unreadable but which still makes `cInv().liT` non-finite)**, or `!isFinite(sumCost)`, or `!isFinite(c.cogs)`: push to `lists.unreadable` (an unreadable line present) or `lists.nonFinite` (any other non-finite figure); skip the revenue tie, the cost tie and the P&L row for this invoice. **A non-finite line's `rev` and `cost` are replaced by 0 in every bucket accumulator, row and summary (so no `Infinity`/`NaN` can poison a total).** **SPEC decision (the REQ is silent):** such an invoice's other, finite lines still appear in item rows and summary buckets (their revenue and cost are real); only the non-finite line itself is shown as 0. State this on screen in the exemption list heading.
3. **Revenue tie:** mirror `cInv()`'s own fallback condition (lines 6461-6463) once: `fallback = ((gLive === 0 || sumRev === 0) && +inv.calc_grandTotal > 0)`, where `gLive = sumRev + sumRev*(+inv.taxRate||0) + chgs` and `chgs = (+inv.lf||0)+(+inv.ins||0)+(+inv.leg||0)+(+inv.isp||0)+(+inv.oth||0)`, coerced exactly as `cInv()` does at 6442-6446 (live `liT` there is `sumRev` because both are `Σ (+qty||0)*(+up||0)`). If `fallback`: push to `lists.storedTotal`, exempt from the revenue tie. Else add to the tie: `revTie.sumBuckets += sumRev`, `revTie.sumLiT += c.liT`. After the loop `ok = |diff| < 0.005`. Any non-exempt invoice for which `!fallback` and `!(|sumRev − c.liT| < 0.005)` is pushed to `lists.untied` (**must always be empty in tests**; if non-empty on screen the report prints "reconciliation does not tie" with the list).
4. **Cost tie:** if `!gate && inv.calc_cogs && +inv.calc_cogs > 0` (REQ exemption (i), `cInv()`'s own read of the stored value, lines 6492-6494): push to `lists.gateStoredCost`, exempt. Else add `sumCost` to `costTie.sumBuckets` and `c.cogs` to `costTie.sumCogs`; `ok = |diff| < 0.005`.
5. **P&L differs row:** for every itemised invoice **not** in exemption (ii): if `|plInvCogs(inv) − sumCost| > 0.005` push `{num, plCogs, reportCost:sumCost, diff}`. (A gate-failing invoice with stored cost lands here **and** in `gateStoredCost`; that is intended, they are different statements.)
6. **Rows are built from every line of buckets `product`, `nocost` and `curmismatch`, grouped by `rptItemKey`.** A row's quantity, revenue, cost, gross profit, margin, markup, min/max and `invCount` come from its **product-bucket lines only**. Each row also carries `noCostLines` (count), `noCostRev`, `noCostSubA`, `noCostSubC`, `mismatchLines`, `mismatchRev`, and `excluded:[line details with bucket and sub-reason]`. **An item whose lines are all no-usable-cost or mismatch still gets a row**: product figures show `n/a`, the Flags cell shows `n lines no usable cost (a/c)` and/or `n lines cost-currency mismatch`, so the data-quality problem is visible per item. The on-screen reconciliation heading reads "over non-exempt invoices" because bucket summaries include the finite lines of an exempt invoice while the tie sums do not. The "Product lines (with cost basis)" totals row sums product-bucket lines only. The row filter `imr-nocost` shows rows with `noCostLines + mismatchLines > 0`. The expanded view lists **all** the row's lines (product and excluded) with the bucket/sub-reason column, so excluded lines are listed for correction (REQ-RPT4-005). Row accumulation for product lines: `rev, cost, qty += `; `lines++`; per-line margin `rptMarginPct(m.rev, m.cost)` enters min/max only when `m.rev > 0`; invoice ids kept in a `Set`-like object so `invCount` is distinct invoices; `costChanged = (m.rec && m.costOnInv !== null && isFinite(m.costOnInv) && Math.abs(m.costOnInv − m.cu) > 0.005)` for at least one line; row `gp = rev − cost`, `margin = rptMarginPct(rev,cost)`, `markup = rptMarkupPct(rev,cost)` (so a product row whose lines all have `up = 0` shows `margin n/a`, `markup −100%`); `belowFloor = rptBelowFloor(margin)`; `belowCount = lines whose own margin is below floor`.
7. Summary buckets accumulate `rev`/`cost`/counts; `nocost.subA`/`subC` count by sub-reason; `curmismatch` counts lines. Pass/charge/other/returns revenue and cost shown; `unreadable` count only.
8. Currency list and default currency: counts of itemised invoices per `rptCurNorm(inv.cur)`; default = highest count, ties alphabetical; `opts.cur` overrides when present in the list.

`rptItemRows` returns data for **one** currency (the selected one) plus the list of currencies; it never sums across currencies (AC-5/AC-16). Its sort is not applied here; sorting is a pure `rptItemSort(rows, key, dir)` where `null`/`n/a` values sort lowest (ascending: first; descending: last) and ties fall back to label.

## 3. Screen (C1, C4)

**Overlay markup** (`#ov-imr`, modal max-width 1100px, scroll body). Controls: From / To (`imr-from`, `imr-to`, default current year as `openPLReport()`), status checkboxes `imr-st-Sent|Partially Paid|Paid|Pro-forma|Draft|other` (default checked: Sent, Partially Paid, Paid; **Pro-forma, Draft and other/blank unchecked**, D6), Buyer select (`imr-buyer`, built from distinct `inv.buyer`), Currency select (`imr-cur`, visible only when more than one currency), Supplier select (`imr-sup`, row filter), Search input (`imr-q`, row filter: description, SKU, LI num, case-insensitive substring), three row-filter checkboxes (`imr-below`, `imr-nocost`, `imr-notcat`), `Export items CSV`, `Export lines CSV`, Close. Controls call `renderItemMargin()` on change/input (a text search uses `oninput`).

**Invoice filters vs row filters (a deliberate reading of REQ-RPT4-007, which lists all filters together: filters that decide which *invoices* exist feed the reconciliation, filters that only choose which *rows* to look at do not, so the reconciliation can never be made to tie by hiding rows).** Date, status, buyer and currency decide which invoices exist and therefore the reconciliation. Supplier, search and the three row checkboxes only hide **rows** after the model is built; the reconciliation and bucket summaries are never narrowed by them (stated on screen: "Reconciliation covers the invoices selected above, not the row filters").

**Layout, top to bottom:** (1) amber banners (built with `rptCurWarnBox()` and `san()`): other currencies present and their counts; unreadable-date excluded/no-readable-date; "(other / blank) status: N invoices not shown"; "N invoices not itemised (revenue X): not in this report"; the No-usable-cost banner (REQ-RPT4-005); demo notice when the filtered set is empty and `DB.inv.some(acctIsDemo)` (the existing helper, which also recognises the `demo-` id prefix that survives a Cloud Data refresh): "No invoices match the status filter; demo data is Pro-forma"; (2) the product table, header cells clickable to sort (default revenue descending), columns: Item, Qty, Lines, Invoices, Revenue, Cost, Gross profit, Margin %, Markup %, Min line %, Max line %, Flags (below floor, `cost changed`, `n lines no cost`); the totals row is labelled **"Product lines (with cost basis)"**, never "Total"; (3) summary rows (No usable cost, Cost currency mismatch, Pass-through, Charges, Other line types, Returns/zero-quantity, Unreadable); (4) reconciliation block (revenue tie, cost tie, the lists of REQ-RPT4-006 with invoice numbers escaped by `san()`, credit-note total, P&L-differs table); (5) the honesty note of REQ-RPT4-010 (verbatim list: margin on selling price, ex tax, product lines only, cost basis, exclusions, status filter, invoiced margin not cash, returns not netted).

**Expand:** clicking a row toggles `_imrOpen[key]` (a module-level object; it is UI state like `cRfqEditId`, not `DB`; `resetDB()` does not clear it, tests reset it). New sync tests are inserted **directly after the existing P&L tests** (the block starting at `plFx()`, `tests/run.js:7326`), before any `testAsync`, and the 1484 baseline is re-run before the first new test is added and renders a nested table of `lineDetail` (invoice number, date, buyer, qty, sell, cost used, cost on invoice, margin, markup, status). A catalogue row also gets a "History" link `openLIHist(rec.id)`. Every string interpolated (desc, SKU, buyer, supplier name, invoice number, label) goes through `san()`; the row key is **never** interpolated into an inline handler: rows carry `data-k="…"` (the key passed through `san()`) and the table body has one delegated `onclick="rptItemClick(event)"` and the `<thead>` has the same attribute (sort headers sit outside the tbody), which reads `event.target.closest('tr[data-k]')` and calls the **named, directly testable** `rptItemToggle(key)`; sortable headers carry `data-sort` and the same delegate calls `rptItemSortBy(sortKey)`. Tests call `rptItemToggle(key)` / `rptItemSortBy(k)` directly (the mock DOM has no real `closest()`); one test calls `rptItemClick` with a hand-built event stub. Both named functions re-render through `renderItemMargin()`. Sort state is the module-level pair `_imrSortKey` (default `'rev'`) and `_imrSortDir` (default `'desc'`), reset by `openItemMargin()` with `_imrOpen`. The expanded-detail `<tr>` has no `data-k` (clicking it does nothing); the History link calls `event.stopPropagation()` before `openLIHist()`. The totals row **follows the row filters** (it sums the visible rows' product figures) and says so in its label suffix "(filtered)" when any row filter is active; the reconciliation and bucket summaries never do. This avoids interpolating a key into an inline handler (the `SEC-GAP-028` class). A test plants `"'><img>` in a description and asserts it is escaped and the handler works.

**Opener** `openItemMargin()`: sets defaults only when empty (as `openPLReport()`), resets `_imrOpen = {}` and sort state, calls `renderItemMargin()`, then `G('ov-imr').classList.add('on')`. Re-opening keeps filter inputs (they are DOM values), like the P&L.

## 4. Export (C5)

Both exporters call the same `rptItemRows()` with the **current** filter state (row filters applied identically on screen and in CSV) and build text with `csvRow()` (so `csvSafe()` applies), prefix `\uFEFF`, and download through `dlText(name, text, 'text/csv')`. Filenames: `item-margin-items-<YYYY-MM-DD>.csv`, `item-margin-lines-<YYYY-MM-DD>.csv` (date from the global `today()` arrow function at line 3621; the new block declares no local `today` variable, unlike the aging and statement functions that do). First rows are `['Filter','From',v]`, `['Filter','To',v]`, `['Filter','Statuses',list]`, `['Filter','Buyer',v]`, `['Filter','Currency',v]`, `['Filter','Search',v]`, a blank row, then the header and data. Items mode columns: Item, SKU, Supplier, In catalogue, Qty, Lines, Invoices, Currency, Revenue, Cost, Gross profit, Margin %, Markup %, Min line %, Max line %, Below floor, Cost changed since invoicing, Lines with no usable cost, Lines with cost-currency mismatch, Excluded revenue (no usable cost + mismatch). Lines mode: Invoice, Date, Buyer, Status, Item, SKU, Supplier, Bucket, Sub-reason, Qty, Unit price, Unit cost used, Unit cost on invoice, Revenue, Cost, Line margin %, Line markup %, Currency. `n/a` prints as the empty string, never `0` or `Infinity`. The lines exporter calls `toast('Line-level export contains buyer names (personal data for sole traders); keep it out of the repository')` **after** the download is triggered. No network, no storage, no `DB` write.

## 5. Tests (`tests/run.js`)

Placement: pure/sync `test()` blocks go **before** the first `testAsync` that relies on shared mock state (per the REQ-QTE-008 harness rule); all tests here are synchronous. A fixture factory `imFx()` calls `resetDB()`, sets `ctx.DB.li = []`, `ctx.DB.sup = []`, resets `_imrOpen`, and sets every `imr-*` mock element to its default (**the mock defaults `checked` to false, so the status checkboxes are set explicitly: Sent, Partially Paid, Paid true, Pro-forma, Draft, other false, and `imr-below/nocost/notcat` false**; also a reset of any value a previous test left; the module-level `mockElements` leak is the known hazard) and `imInv()`/`imLine()` build synthetic invoices (fictional names only: `Example Buyer Ltd`, `Sample Widget`). The `qteMinMargin()` value is pinned per test via `AS.minMarginPct` and restored in `finally`.

| ID | Covers | Assertions |
|---|---|---|
| T-CUR | AC-15, rptCurNorm | blank/null/undefined/`'  '`/`0` → USD; `'usd '` = `'USD'`; `CNY` = `RMB`; `GBP` ≠ `USD` |
| T-GATE | REQ-004 | gate true via one resolvable `lid`; true via `unitCost: null` and `unitCost: 0` on a **charge** line; false when no lid resolves and every `unitCost` undefined |
| T-CLS | AC-18/18b, 011 | one assertion per step and per precedence pair: pass/charge/other ignore qty; `'service'` with `qty ≤ 0` → other; `Infinity` `up` with `qty` 0 → unreadable; `qty ≤ 0` + GBP-costed link on USD invoice → returns; zero-cost link + mismatch → nocost sub `c`; dangling lid with `unitCost` > 0 → product (own cost); dangling lid with `unitCost` 0 → nocost sub `a`; `lineType ''`/missing → product |
| T-MATH | AC-1, AC-6 | hand-computed weighted margin/markup for a 3-invoice item; min/max line margin; `up = 0` line `n/a` and excluded from min/max; revenue 0 and cost 0 give `null`, never `NaN`/`Infinity`; same lid twice on one invoice counts `invCount` once |
| T-NOCOST | AC-2, AC-14 | line with no basis and zero-cost linked line excluded from margin, counted with revenue and sub-reasons; `invLineHasCostBasis()` still true for the zero-cost link (helper unchanged) |
| T-CURMM | AC-15 | `rec.cur='GBP'` on USD invoice → `curmismatch`; same on GBP invoice → product; blank/null `rec.cur` on GBP invoice → mismatch; a fixture using `currency` instead of `cur` does **not** fire |
| T-RECON | AC-3, AC-16 | revenue tie across all buckets within 0.005; fallback invoice (every `up` 0, stored `calc_liTotal`, positive `calc_grandTotal`) listed under `storedTotal`, same without `calc_grandTotal` is not listed and ties; negative qty and `qty` 0 tie; non-numeric string `qty` coerces to 0; `Infinity` invoice listed/exempt; `lists.untied` empty in every fixture, and the `untied` test uses `!(Math.abs(d) < 0.005)` so a `NaN` difference is listed rather than silently passing; two currencies give two independent ties |
| T-COST | AC-13, AC-4 | gate-passing invoice: Σ cost over every bucket equals `cInv().cogs` (include a pass-through whose lid resolves, a charge with `unitCost`, a negative catalogue cost, a mismatch line); no stored cost → also equals `plInvCogs()`; gate-failing with stored `calc_cogs` > 0 → listed in `gateStoredCost` **and** `plDiffers`, report cost 0; stale stored `calc_cogs` on an itemised invoice → `plDiffers` with both figures; no stored cost → not in `plDiffers`; non-finite cost invoice listed only under `nonFinite`, not in `plDiffers`; a stored `"12abc"` follows the parse rule (REQ §exemption) |
| T-CHG | AC-4 | changing a catalogue cost after invoicing changes cost used (live) and sets `costChanged` with both figures; **a second fixture with catalogue cost differing from the invoice cost by 0.003 does not set `costChanged`** (kills the tolerance half of M25) |
| T-FILT | AC-7, 19, 20 | default statuses; Draft/Pro-forma only when checked; Cancelled never offered and never present (also `'cancelled'` lower-case lands in other/blank); blank/unknown status only under other/blank with count; date-range unreadable date excluded + counted, cleared range included + counted; buyer filter; credit notes excluded; row filters (supplier, search over desc/SKU/LI num, below-floor, no-usable-cost, not-in-catalogue) hide rows but leave the reconciliation unchanged |
| T-FLOOR | AC-8 | row flagged at `margin < floor − 1e-5`; changing `AS.minMarginPct` moves the flag; an invalid stored value resolves to 10; a row exactly at the floor is not flagged |
| T-SORT | REQ-007 | every column sorts; `n/a` is lowest (first ascending, last descending); ties fall back to label |
| T-CUR2 | AC-5 | mixed currencies: separate rows per currency, default currency = most common (tie alphabetical), nothing summed across, banner names the others |
| T-DEMO | A5 | demo-only (`_demo`) Pro-forma data with default filter → empty table and the demo notice text |
| T-XSS | AC-12 | `"'><img src=x onerror=1>` in description, supplier, buyer and invoice number is escaped in table, expanded view, banners and reconciliation lists; row click toggles without an inline-handler key |
| T-CSV | AC-9, 21 | both modes start with `\uFEFF`; filter rows present; a description starting `=` is neutralised (`'=`); `n/a` prints empty; column count equals header count on every row; filenames `item-margin-items-`/`item-margin-lines-`; toast text only on the lines export (captured with the test's own `toast` override, because `csvCapture()` stubs `toast` to a no-op); `.gitignore` contains `item-margin-*.csv` (read the file in the test) |
| T-RECON2 | spec-gate B1 | a **charge**, a pass-through and an other-type line with `up = Infinity` and finite cost: invoice listed under `nonFinite`, exempt from the revenue tie, `untied` empty, the line's revenue is 0 in every accumulator, finite lines still in rows, no total is `Infinity`/`NaN` |
| T-EXCL | spec-gate B2, AC-2, AC-14 | an item with only zero-cost-link lines gets a row with product figures `n/a`, `noCostLines`, sub-reason counts and a flag; an item with a mix has product figures from product lines only and the exclusion counts; `imr-nocost` keeps exactly those rows; the expanded view lists excluded lines with bucket and sub-reason; the banner total equals Σ of excluded revenue; the totals row sums product lines only and is labelled "Product lines (with cost basis)" |
| T-LINK | AC-11 | a catalogue-linked line and an unlinked line with the same description are two rows; a dangling `lid` is a "not in catalogue" row, never dropped |
| T-NOTE | REQ-RPT4-010 | the honesty note text contains each of: margin on selling price, ex tax, product lines, no usable cost, status filter, not cash, returns not netted |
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
| M9 | revenue-tie fallback ignores the `calc_grandTotal > 0` clause (M21 in the earlier draft was the same mutation; merged) | T-RECON |
| M10 | P&L differs compares with `cInv().cogs` instead of the report sum | T-COST |
| M11 | gate evaluated over product lines only | T-GATE |
| M12 | cancelled match case-insensitive | T-FILT |
| M13 | row filters narrow the reconciliation | T-FILT |
| M14 | `n/a` sorts highest | T-SORT |
| M15 | skip `san()` on description in the expanded view | T-XSS |
| M16 | CSV uses `JSON.stringify` quoting instead of `csvRow()` | T-CSV |
| M17 | exporter writes `localStorage` | T-NOWRITE |
| M18 | default status set includes Pro-forma | T-FILT |
| M19a | floor uses `<=` | **accepted as equivalent** for a margin exactly at the floor (both forms return false there); only a margin of exactly `floor − 1e-5` distinguishes them and that is float-fragile (spec-gate A2). Not run |
| M19b | floor tolerance removed | T-FLOOR with a fixture whose margin is the float `floor − 1e-7` (not flagged with the tolerance, flagged without it) |
| M20 | default currency picks the first alphabetical | T-CUR2 |
| M22 | cost-tie exemption (i) removed | T-COST |
| M23 | exemption (ii) tests only unreadable lines (spec-gate B1 form) | T-RECON2 |
| M24 | `cu` for an unresolved line ignores the gate | **equivalent mutant, not run**: the gate is false only when every line has `unitCost === undefined`, so `+undefined||0` is already 0 (spec-gate A1). The line model never reads stored `calc_cogs`; that case is covered by exemption (i) and M22 |
| M25 | `costChanged` removed, or its 0.005 tolerance set to 0 | T-CHG |
| M26 | excluded lines not grouped into a row (B2 regression) | T-EXCL |

## 7. Documentation and delivery

Version v2.9.129 (title, nav badge, `AI_SYSTEM_PROMPT` self-description line, and the `## Tools and data (v2.9.129)` heading), in-app changelog block, **`AI_SYSTEM_PROMPT` paragraph** (what the report is, where it opens, default statuses, the exclusions, the live-over-saved cost rule, per-currency rows, the "No usable cost" bucket, that it is read-only and that cost data is not sent anywhere; no apostrophes in the single-quoted string), `docs/user-guide.md` section with a worked example and the data-quality warning, `docs/version-history.md`, `docs/known-gaps.md` (RPT-GAP-005..: P&L still prefers a stored `calc_cogs`; catalogue currency mismatch also affects the P&L; no quote-stage margin report; no FX history so no conversion; CSV line mode contains buyer names), `STACKD_CONTEXT.md` backlog, `docs/requirements-tracker.md`, `CLAUDE.md` paragraph and test count, `.gitignore`, Notion tracker (aggregate wording only). Real-browser check on a scratch copy (login overlay neutralised, never guessed): open the report on synthetic data, change each filter, expand a row, export both CSVs, compare the P&L total revenue/cost for a fully itemised fixture.

## 8. Gate notes and known risks

- **No schema change** and **no write path**; the only new persisted artefact is a downloaded file covered by the new `.gitignore` line.
- **Live-cost restatement:** the report's headline cost is the live catalogue cost (D2); disclosed on screen and in the guide.
- **First look will be unflattering** (earlier data check: 4 of 10 invoices had COGS 0). Do not tune the report to hide it.
- **Performance:** one pass over `DB.inv` lines with `DB.li.find` per line, O(lines × catalogue). Fine for the current size (tens of invoices); if the catalogue grows beyond ~5000 items, build an id→record map once per render (a one-line change inside `rptItemRows`); logged, not built.
- **Two behaviours deliberately stricter than the P&L:** zero-cost catalogue links and currency-mismatched costs are excluded from margin, not counted at 100% or mixed.
- **Process:** self-reviewed build, independent `spec-gate` then `build-gate`; `security-gate` lighter (read-only; CSV export surface and the escaping of imported strings).

## 9. v1 -> v2 change map (spec-gate round 1 on v1: CONDITIONAL PASS)
- **B1** (non-finite revenue on a non-product line): exemption (ii) now also tests `!isFinite(sumRev)` and `!isFinite(c.liT)`; non-finite line figures are zeroed in every accumulator; `untied` is NaN-safe; T-RECON2, M23.
- **B2** (no-usable-cost and mismatch lines had no per-row representation): rows are built from product, nocost and curmismatch lines; product figures from product lines only; flags, counts, sub-reasons, expanded listing and row filter defined; T-EXCL, M26.
- **Adv 1** `cInv()` vs SPEC `lid` guard noted. **Adv 3** unreadable-invoice rule stated as a SPEC decision. **Adv 4** filter split stated as a deliberate reading; `acctIsDemo()` reused. **Adv 5** handlers named (`rptItemClick`, `rptItemToggle`, `rptItemSortBy`). **Adv 7** T-LINK, T-NOTE, T-EXCL cover AC-11, the honesty note, the totals label and the banner total. **Adv 8** M19 split, M21-M26 added. **Adv 9** checkbox defaults and test placement stated. **Adv 10** T-NOCHG scope stated. **Adv 11** wording; `csvCapture` toast and `today` shadow notes.
- Advisories 2 and 6 confirmed correct, no change.

## 11. Build deviations (build-gate, v2.9.129)
Disclosed, accepted: (1) status checkbox ids are `imr-st-sent`, `imr-st-pp`, `imr-st-paid`, `imr-st-pro`, `imr-st-draft`, `imr-st-other` (the SPEC's `imr-st-Partially Paid` style ids contain a space); (2) the demo notice reads "No invoices match the filters. The status filter excludes Pro-forma by default, and demo data is Pro-forma: tick Pro-forma to see it."; (3) the CSV filter rows also carry Supplier, Below floor only, No usable cost only and Not in catalogue only; (4) the History link appears only when the item has price history (`openLIHist()` is a silent no-op otherwise); (5) the not-itemised banner total is labelled "all currencies, not converted"; (6) the new tests sit just before the `saveInv creates invoice_created event` test, still after the P&L tests, all synchronous; (7) one consolidated `RPT-GAP-005` entry in `docs/known-gaps.md`.

## 10. v2 round-2 advisories (spec-gate: PASS)
A1 M24 marked equivalent. A2 M19a marked equivalent. A3 M9/M21 merged. A4 raw sums stated. A5 reconciliation heading wording and two extra items-CSV columns. A6 thead delegate, sort-state variables, expanded-row and History-link rules, totals row follows row filters. A7 0.003 fixture added to T-CHG.
