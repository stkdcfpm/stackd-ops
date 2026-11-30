# SPEC-INV-004: P&L report cost of goods through one helper

**Status:** v1 — DRAFT. Implements `docs/REQ-INV-004-v3.md` (requirements-gate PASS, round 3). Run `node scripts/check-req-citations.js docs/SPEC-INV-004-v1.md` before submission.
**Version target:** v2.9.110. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (read-only change; no localStorage key, entity, Supabase column, Sheets mapping or `calc_*` write). **GDPR / data flow:** none (no new data, no new storage, no transmission).
**Baseline:** main at v2.9.109, 1341/1341. Citations measured against that tree.

## 1. Change list

| ID | What | Where |
|---|---|---|
| C1 | New pure helper `plInvCogs(inv)` | `index.html`, immediately before `renderPLReport()` (`:10315`) |
| C2 | `renderPLReport()`: banner predicate and per-invoice cost use the helper | `:10329`, `:10357` |
| C3 | `exportPLCSV()`: per-invoice cost uses the helper | `:10421` |
| C4 | Tests: replace the four inline P&L tests with real-function tests | `tests/run.js:7243`–`:7306` |
| C5 | Documentation and housekeeping | below |

## 2. Detailed changes

### C1 — the helper
```js
// REQ-INV-004: the cost of goods the P&L report uses for one invoice. A stored calc_cogs counts only when it is a finite
// number > 0 ('0', 0, '', null, undefined, non-numeric strings and negatives are all "absent"); otherwise the live
// calculation. Deliberately NOT iCalc().cogs, whose truthy test keeps a stored string '0' as a real zero (saveInv() writes '0').
function plInvCogs(inv) {
  var s = parseFloat(inv.calc_cogs);
  if (isFinite(s) && s > 0) return s;
  var live = cInv(inv).cogs;
  return isFinite(live) ? live : 0;
}
```
Pure, no DOM, no writes, no rounding, defined once. `cInv()` builds cost from `(+r.cost||0)*(+li.qty||0)` / `(+li.unitCost||0)*(+li.qty||0)` so it cannot produce `NaN`; the `isFinite` guard is belt-and-braces (REQ-INV4-001).

### C2 — `renderPLReport()`
- Banner predicate (`:10329`): `var zeroCogs = invs.filter(function(inv){ return !(plInvCogs(inv) > 0); });` (replaces the stored-field-and-catalogue-link predicate). Banner text and show/hide logic unchanged (REQ-INV4-003, D2).
- Per invoice (`:10357`): `var cogs = plInvCogs(inv);` (replaces `+inv.calc_cogs || 0`). `groups[key].gp += (c.grand - cogs)` and `groups[key].np += c.np` unchanged.

### C3 — `exportPLCSV()`
Per invoice (`:10421`): `var cogs = plInvCogs(inv);` (replaces `+inv.calc_cogs||0`). Everything else (grouping, `csvSafe()`, rows) unchanged.

## 3. Data flow and state
Read-only. `plInvCogs()` reads `inv.calc_cogs`, `inv.lineItems`, `DB.li` (through `cInv()`); nothing is assigned. No new module-level state.

## 4. Test plan (`tests/run.js`)
**Harness.** A helper `plFx()` resets `DB` (`resetDB()`), `pl-dim` to `'buyer'`, `pl-from`/`pl-to` to `''`, `pl-warn` (`style.display = ''`, `innerHTML = ''`) and `pl-tbl` (`innerHTML = ''`); every new test calls it first **and** at the end (`mockElements` is module-level and never cleared). A helper `plRows()` parses `mockEl('pl-tbl').innerHTML` into `[label, revenue, cogs, gross, net, margin]` text rows (regex over `<tr>…</tr>` and `<td>`; `$` stripped). `plCsv(dim)` sets `pl-dim` and returns `csvCapture(() => ctx.exportPLCSV())` split into rows. Fixtures are synthetic: buyers `A`/`B`, dates in two months, a catalogue item with cost, no real names or amounts.

**Replaced tests.** The four inline tests at `:7243` (grouping), `:7268` (date filter), `:7283` (Cancelled filter) and `:7291` (zero-COGS warning) re-implement the logic over `ctx.DB` and never call the real functions; they are **replaced** by T-1..T-12 below (the grouping/date/Cancelled assertions are preserved, now through the real `renderPLReport()`). `:2416`/`:2440` (`SEC-GAP-026` CSV safety) already call the real `exportPLCSV()` and stay untouched.

| Test | Covers | Assertions |
|---|---|---|
| T-1 | AC-1 | catalogue-linked line, no `calc_cogs`: COGS cell = `item.cost × qty`; gross = grand − that; banner hidden |
| T-2 | AC-2 | explicit line `unitCost`, no link, no `calc_cogs`: COGS = live cost; not counted by the banner |
| T-3 | AC-3 | legacy: no link/`unitCost`, stored `calc_cogs` 600: COGS 600 |
| T-4 | AC-4 | no cost data → COGS 0 and counted; **plus** a Charge-only invoice → COGS 0 and counted (accepted false positive pinned) |
| T-5 | AC-5a/5b | stored 500 with lines whose live cost is 300 → 500; the same invoice with `calc_*` deleted → 300 |
| T-6 | AC-5c | stored `'0'`, `0`, `''`, `'abc'`, `-5`, `null` each beside a linked line → live cost; no `NaN` in the table or CSV; totals finite |
| T-7 | AC-6 | mix across two buyers and two months: for each of `buyer`, `month`, `quarter` the table rows (incl. TOTAL) equal the CSV rows for COGS, gross, net |
| T-8 | AC-7 | class (no stored `calc_netProfit`, `calc_cogs`; stored `calc_grandTotal` absent), with and without `chargesIncluded === false`: gross − net = tax (+ charges when false) within 0.005 |
| T-9 | AC-8 | deep-compare `DB.inv` (JSON) and every `localStorage` value before vs after `renderPLReport()` and `exportPLCSV()` |
| T-10 | AC-9 + filters | credit notes and Cancelled excluded; date range excludes out-of-range invoices (real function) |
| T-11 | AC-10 | a fixture where the old predicate and the new differ: linked-line invoice (old: not counted… new: not counted; **explicit-cost no-link invoice: old counted, new not**) — asserts the new banner count |
| T-12 | `plInvCogs` unit | table of inputs → outputs incl. negative, `NaN`, missing `lineItems`; never `NaN` |
| T-13 | AC-11 | `AI_SYSTEM_PROMPT` contains the cost rule sentence; `docs/user-guide.md` has the P&L section and the before/after snippet |

**Mutation tests (each reverted in a scratch copy, the predicted test must fail, then restore).** M1 table call site back to `+inv.calc_cogs\|\|0` (T-1, T-2, T-7) · M2 CSV call site back (T-7) · M3 banner predicate back to the old one (T-4, T-11) · M4 helper uses `iCalc(inv).cogs` (T-6) · M5 helper guard accepts `0` (T-6, T-12) · M6 helper returns `parseFloat` unguarded (`NaN` for `'abc'`) (T-6, T-12) · M7 helper uses `cInv(inv).cogs` unconditionally (T-5a) · M8 helper writes a `calc_*` field (T-9) · M9 banner drops the `> 0` (T-4) · M10 the CSV call site uses the helper but the table uses a different cost (T-7).

## 5. C5 — documentation and housekeeping (standing checklist)
- **`AI_SYSTEM_PROMPT`**: the P&L sentence (`index.html:13199`) gains one sentence: cost of goods is the stored figure when it is a positive number, otherwise the live line cost; the warning counts invoices with no usable cost; the report prints `$` and does not convert currencies. No apostrophes in single-quoted strings.
- **`docs/user-guide.md`**: **new** P&L report section (none exists): cost rule, banner meaning, unconverted-currency caveat, the before/after console snippet, and a line that reported gross profit and margin for already-reported periods may drop.
- **In-app changelog**: v2.9.110 block (including the "reported gross profit may drop" line). The three hardcoded version strings → v2.9.110 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description). `docs/version-history.md`, `CLAUDE.md` (version, test count, a short paragraph, sprint row), `STACKD_CONTEXT.md` backlog rows, `docs/known-gaps.md` (`INV-GAP-013` part 2 closed; `RPT-GAP-003`/`004` remain), `docs/requirements-tracker.md`, the Notion mirror (aggregate wording).
- **Before/after snippet (for the user guide and the operator):**
```js
(()=>{const live=DB.inv.filter(i=>i.status!=='Cancelled'&&i.type!=='credit_note'&&i.type!=='goodwill_credit'&&!isCN(i.num)).map(i=>{const s=parseFloat(i.calc_cogs),nu=(isFinite(s)&&s>0)?s:cInv(i).cogs;return nu-(+i.calc_cogs||0)}).filter(d=>Math.abs(d)>0.005);return{invoicesChanged:live.length,totalCostAdded:Math.round(live.reduce((a,b)=>a+b,0))}})()
```
- Real-browser check on a scratch copy with the `#auth-gate` overlay bypassed (never guess the password): open Invoices → P&L with seeded synthetic invoices and read the table and warning.

## 6. Risks and rollback
Rollback is a revert; no data to undo. Risk: reported gross profit and margin for already-reported periods drop (disclosed in the changelog and guide; the operator runs the snippet first). Residuals unchanged and disclosed: stored-cost vs live-cost divergence on hand-stamped invoices (`REQ-INV4-002`), `RPT-GAP-003`, `RPT-GAP-004`.

## 7. Self-review (author — NOT independent)
Verified against the live file: `renderPLReport` `:10315`, banner predicate `:10329`, per-invoice cost `:10357`, `exportPLCSV` `:10398`, its cost line `:10421`, `iCalc` `:5893`, `cInv` `:5740`, `saveInv` carry-forward `:9201`–`:9209`. Not verified: that the mock DOM renders `pl-tbl` rows in the shape `plRows()` parses (the build-time run is the check).
