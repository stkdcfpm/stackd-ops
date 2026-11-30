# SPEC-INV-004: P&L report cost of goods through one helper

**Status:** v2 — DRAFT. Spec-gate round 1 on v1: CONDITIONAL PASS, 2 blocking (B1, B2) and 7 advisory (A1–A7), verified against the code and dispositioned in §8. Implements `docs/REQ-INV-004-v3.md` (requirements-gate PASS, round 3). Run `node scripts/check-req-citations.js docs/SPEC-INV-004-v1.md` before submission.
**Version target:** v2.9.110. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (read-only change; no localStorage key, entity, Supabase column, Sheets mapping or `calc_*` write). **GDPR / data flow:** none (no new data, no new storage, no transmission).
**Baseline:** main at v2.9.109, 1341/1341. Citations measured against that tree.

## 1. Change list

| ID | What | Where |
|---|---|---|
| C1 | New pure helper `plInvCogs(inv)` | `index.html`, immediately before `renderPLReport()` (`:10315`) |
| C2 | `renderPLReport()`: banner predicate and per-invoice cost use the helper | `:10328`–`:10331`, `:10357` |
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
- Banner predicate (the multi-line statement at `:10328`–`:10331`): `var zeroCogs = invs.filter(function(inv){ return !(plInvCogs(inv) > 0); });` (replaces the stored-field-and-catalogue-link predicate). Banner text and show/hide logic unchanged (REQ-INV4-003, D2).
- Per invoice (`:10357`): `var cogs = plInvCogs(inv);` (replaces `+inv.calc_cogs || 0`). `groups[key].gp += (c.grand - cogs)` and `groups[key].np += c.np` unchanged.

### C3 — `exportPLCSV()`
Per invoice (`:10421`): `var cogs = plInvCogs(inv);` (replaces `+inv.calc_cogs||0`). Everything else (grouping, `csvSafe()`, rows) unchanged.

## 3. Data flow and state
Read-only. `plInvCogs()` reads `inv.calc_cogs`, `inv.lineItems`, `DB.li` (through `cInv()`); nothing is assigned. No new module-level state.

## 4. Test plan (`tests/run.js`)
**Harness.** All tests are synchronous `test()` (both report functions are sync) and **replace the four old tests in place, mid-file**, so the state the later `testAsync` tests rely on is undisturbed (CLAUDE.md, v2.9.109 harness note). A helper `plFx()` resets `DB` (`resetDB()`), `pl-dim` to `'buyer'`, `pl-from`/`pl-to` to `''`, `pl-warn` (`style.display = ''`, `innerHTML = ''`) and `pl-tbl` (`innerHTML = ''`); every new test calls it first **and** at the end (`mockElements` is module-level and never cleared). A helper `plRows()` parses `mockEl('pl-tbl').innerHTML` (body `<tr>…</tr>` rows only — it **skips the header row**, which uses `<th>`; fixtures contain no `&`, `<` or quotes because `san()` escapes labels) into `[label, revenue, cogs, gross, net, margin]` text rows (regex over `<tr>…</tr>` and `<td>`; `$` stripped). `plCsv(dim)` sets `pl-dim` and returns `csvCapture(() => ctx.exportPLCSV())` (which stubs `toast`) split into rows. The nothing-written test (T-9) reads the module-level `mockStorage` object directly (precedent: the `REQ-RPT-003` AC19 test, `tests/run.js:2276`). Fixtures are synthetic: buyers `A`/`B`, dates in two months, a catalogue item with cost, no real names or amounts.

**Replaced tests.** The four inline tests at `:7243` (grouping), `:7268` (date filter), `:7283` (Cancelled filter) and `:7291` (zero-COGS warning) re-implement the logic over `ctx.DB` and never call the real functions; they are **replaced** by T-1..T-12 below (the grouping/date/Cancelled assertions are preserved, now through the real `renderPLReport()`). `:2416`/`:2440` (`SEC-GAP-026` CSV safety) already call the real `exportPLCSV()` and stay untouched.

| Test | Covers | Assertions |
|---|---|---|
| T-1 | AC-1 | catalogue-linked line, no `calc_cogs`: COGS cell = `item.cost × qty`; gross = grand − that; banner hidden |
| T-2 | AC-2 | explicit line `unitCost`, no link, no `calc_cogs`: COGS = live cost; not counted by the banner |
| T-3 | AC-3 | legacy: no link/`unitCost`, stored `calc_cogs` 600: COGS 600 |
| T-4 | AC-4 | no cost data → COGS 0 and counted; a Charge-only invoice → COGS 0 and counted (accepted false positive pinned); **an invoice whose only line has `unitCost` −5 (live cost −5, not > 0) → counted** (kills M9) |
| T-5 | AC-5a/5b | stored 500 with lines whose live cost is 300 → 500; the same invoice with `calc_*` deleted → 300 |
| T-6 | AC-5c | stored `'0'`, `0`, `''`, `'abc'`, `-5`, `null` each beside a linked line → live cost; no `NaN` in the table or CSV; totals finite |
| T-7 | AC-6, REQ-INV4-005 | mix across two buyers and two months, one invoice in a non-USD currency: for each of `buyer`, `month`, `quarter` the table rows (incl. TOTAL) equal the CSV rows for COGS, gross, net; every table money cell starts with `$` (REQ-INV4-005 pinned) |
| T-8 | AC-7 | class (no stored `calc_netProfit`, `calc_cogs`; stored `calc_grandTotal` absent), with and without `chargesIncluded === false`: gross − net = tax (+ charges when false) within 0.005 |
| T-9 | AC-8 | deep-compare `DB.inv` (JSON) and every `localStorage` value before vs after `renderPLReport()` and `exportPLCSV()` |
| T-10 | AC-9 + filters | credit notes and Cancelled excluded; date range excludes out-of-range invoices (real function) |
| T-11 | AC-10 | three invoices: **(a)** explicit `unitCost` 4, no link, no stored cost (old predicate counts, new does not); **(b)** one line linked to a catalogue item whose cost is 0 (old does not count — it only looks for a resolving link — new counts, because the live cost is 0); **(c)** one line linked to a catalogue item with cost 3 (neither counts). Expected banner count under the new predicate: **1** (only b). Under the old predicate it would be 1 (only a), so the test also asserts *which* invoice is flagged |
| T-12 | `plInvCogs` unit | table of inputs → outputs incl. negative, `NaN`, `'abc'`, missing `lineItems`; never `NaN`; **`parseFloat` leniency pinned deliberately: `'500abc'` → 500, `'1,234.50'` → 1** (inherited from `iCalc`) |
| T-13 | AC-11, REQ-INV4-007 | exact substrings — `AI_SYSTEM_PROMPT` contains `stored figure when it is a positive number, otherwise from the live line cost`, `no-COGS warning counts invoices with no usable cost` and `does not convert currencies`; `docs/user-guide.md` contains `P&L report (v2.9.110)` and `invoicesChanged`; `index.html` (source text) contains the changelog line `Reported gross profit and margin for periods you have already reported may drop` |

**Test count:** the four replaced tests are removed and T-1..T-13 added: **+9 (1341 → 1350)**.

**Mutation tests (each reverted in a scratch copy, the predicted test must fail, then restore).** M1 table call site back to `+inv.calc_cogs\|\|0` (T-1, T-2, T-7) · M2 CSV call site back (T-7) · M3 banner predicate back to the old one (**T-2, T-11**) · M4 helper uses `iCalc(inv).cogs` (T-6) · M5 helper guard accepts `0` (T-6, T-12) · M6 helper returns `parseFloat` unguarded (`NaN` for `'abc'`) (T-6, T-12) · M7 helper uses `cInv(inv).cogs` unconditionally (T-5a) · M8 helper writes a `calc_*` field (T-9) · M9 banner drops the `> 0` (**T-4, the `unitCost` −5 invoice**) · M10 (equivalent to M1 for the table; kept only as the CSV/table divergence check) the table uses the helper but the CSV does not (T-7).

## 5. C5 — documentation and housekeeping (standing checklist)
- **`AI_SYSTEM_PROMPT`**: the P&L sentence (`index.html:13199`) gains exactly: `The P&L report takes each invoice cost of goods from the stored figure when it is a positive number, otherwise from the live line cost; its no-COGS warning counts invoices with no usable cost; it prints $ and does not convert currencies.` No apostrophes in single-quoted strings.
- **`docs/user-guide.md`**: **new** section headed `P&L report (v2.9.110)` (none exists): cost rule, banner meaning, unconverted-currency caveat, the before/after console snippet, and a line that reported gross profit and margin for already-reported periods may drop.
- **In-app changelog**: v2.9.110 block, including the exact line `Reported gross profit and margin for periods you have already reported may drop`. The three hardcoded version strings → v2.9.110 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description). `docs/version-history.md`, `CLAUDE.md` (version, test count, a short paragraph, sprint row), `STACKD_CONTEXT.md` backlog rows, `docs/known-gaps.md` (`INV-GAP-013` part 2 closed; `RPT-GAP-003`/`004` remain), `docs/requirements-tracker.md`, the Notion mirror (aggregate wording).
- **Before/after snippet (for the user guide and the operator):**
```js
(()=>{const live=DB.inv.filter(i=>i.status!=='Cancelled'&&i.type!=='credit_note'&&i.type!=='goodwill_credit'&&!isCN(i.num)).map(i=>{const s=parseFloat(i.calc_cogs),nu=(isFinite(s)&&s>0)?s:cInv(i).cogs;return nu-(+i.calc_cogs||0)}).filter(d=>Math.abs(d)>0.005);return{invoicesChanged:live.length,totalCostAdded:Math.round(live.reduce((a,b)=>a+b,0))}})()
```
- Real-browser check on a scratch copy with the `#auth-gate` overlay bypassed (never guess the password): open Invoices → P&L with seeded synthetic invoices and read the table and warning.

## 6. Risks and rollback
Rollback is a revert; no data to undo. Risk: reported gross profit and margin for already-reported periods drop (disclosed in the changelog and guide; the operator runs the snippet first). Residuals unchanged and disclosed: stored-cost vs live-cost divergence on hand-stamped invoices (`REQ-INV4-002`), `RPT-GAP-003`, `RPT-GAP-004`.

## 7. Self-review (author — NOT independent)
Verified against the live file: `renderPLReport` `:10315`, banner predicate `:10329`, per-invoice cost `:10357`, `exportPLCSV` `:10398`, its cost line `:10421`, `iCalc` `:5893`, `cInv` `:5740`, `saveInv` carry-forward `:9201`–`:9209`. Not verified: that the mock DOM renders `pl-tbl` rows in the shape `plRows()` parses (the build-time run is the check).

## 8. Disposition of spec-gate round 1 (v1: CONDITIONAL PASS, 2 blocking, 7 advisory; verified against the code)
**B1** (T-11/AC-10 fixtures did not differ, wording incoherent) → T-11 now names three concrete invoices with the exact expected count and flagged invoice. **B2** (M3 and M9 did not map to failing tests) → M3 predicted T-2/T-11; M9 killable via the `unitCost` −5 fixture in T-4. **A1** → synchronous tests, replaced in place mid-file. **A2** → `mockStorage` read directly, `csvCapture` stubs `toast`. **A3** → header row skipped, label-safe fixtures. **A4** → exact substrings pinned in T-13. **A5** → `$` pin in T-7. **A6** → +9 (1341 → 1350). **A7** → banner range `:10328`–`:10331`; `parseFloat` leniency pinned in T-12.
