# REQ-INV-004: The P&L report no longer shows a real cost of goods as zero

**Status:** v2 — DRAFT. Requirements-gate round 1 on v1: CONDITIONAL PASS, 4 blocking (B1–B4) and 6 advisory (A1–A6), every one verified against the code before acceptance and dispositioned in §8. Closes part (2) of `INV-GAP-013`.
**Priority:** revenue-correctness / reported profit (the P&L report overstates gross profit).
**Trigger:** found by code reading (`INV-GAP-013`), then **confirmed on the operator's live data on 2026-11-30**: a console check listing invoices with no stored cost of goods but a positive live-calculated one found **4 of 10 invoices affected**, a material five-figure combined cost shown as zero. Aggregate wording only: no invoice numbers, buyers or amounts are recorded in this repo (it is public).

## 1. Problem

`renderPLReport()` (`index.html:10315`) and `exportPLCSV()` (`index.html:10398`) compute each invoice's cost of goods as `+inv.calc_cogs || 0` (`index.html:10357` and `:10421`) — the **stored** field only — while the same function takes revenue and **net profit** from `iCalc(inv)` (`index.html:5893`), which falls back to the live calculation `cInv()` (`index.html:5740`) when the stored field is absent. Consequences:

1. An invoice created through the invoice form never has `calc_cogs` written by `saveInv()` (the stored figures are only carried forward when a save has no live line items, `index.html:9202`–`:9209`), so it shows **cost of goods 0 and gross profit equal to revenue** in the P&L table and its CSV, even when its lines carry a catalogue link or an explicit unit cost.
2. **Gross and net profit in the same report disagree**: net profit comes from the live calculation (real cost), gross profit from the stored-only cost (zero). Gross profit can therefore exceed what the invoice's own net profit implies.
3. The existing warning banner (`index.html:10329`) counts only invoices with no stored cost **and** no catalogue-linked line, so an invoice whose lines are catalogue-linked is **silently** shown at zero cost with no warning at all.

The Accounting Export (`REQ-RPT-003`, v2.9.96) reads line-level costs and is not affected; the dashboard and invoice screens use `iCalc()` and are not affected. The P&L report is the outlier.

## 2. Requirements

- **REQ-INV4-001 (the helper, exact):** one pure function `plInvCogs(inv)`, defined once and used by `renderPLReport()`, `exportPLCSV()` and the warning banner. `s = parseFloat(inv.calc_cogs)`; **if `s` is finite and `> 0` the result is `s`; otherwise it is `cInv(inv).cogs`** (the live calculation, `index.html:5740`). A stored `'0'`, `0`, `''`, `null`, `undefined`, a non-numeric string, `NaN` or a negative number is therefore treated as **absent**, never as a real zero (this deliberately differs from `iCalc()`'s truthy-string test at `index.html:5900`, where a stored string `'0'` counts as present and would keep the invoice at zero cost — `saveInv()` itself writes `'0'`, `index.html:9203`, and a Cloud Data numeric 0 round-trips to `'0'`, `index.html:6801`). No rounding (display keeps its existing `toFixed(2)`); a missing `lineItems` array is handled by `cInv()`. The helper never returns `NaN`.
- **REQ-INV4-002 (what is and is not made consistent):** per invoice the report uses `gross profit = c.grand − plInvCogs(inv)` where `c.grand` is the tax-inclusive total from `iCalc(inv)` (unchanged), and net profit stays `iCalc(inv).np` (unchanged). **Closed:** an invoice with real line cost and no stored cost is no longer shown with cost 0. **Not closed, disclosed:** net profit is *not* derived from the helper's cost — it is the stored `calc_netProfit` when one exists, else `cInv().np` (which prefers live line cost over a stored `calc_cogs`) — so for an invoice carrying both a stored positive `calc_cogs` and catalogue-linked or explicit-cost lines whose live cost differs, gross and net profit can still use different costs (a hand-stamped or imported record). **Testable invariant (class with no stored `calc_netProfit` and no stored `calc_cogs`):** `gross profit − net profit = tax (+ separately billed charges when `chargesIncluded === false`)` to within 0.005, because gross profit here is tax-inclusive revenue minus cost.
- **REQ-INV4-003 (the banner):** the banner counts invoices where `plInvCogs(inv) <= 0` — i.e. no usable stored cost **and** no catalogue-linked or explicit-cost line giving a positive live cost. This replaces the predicate at `index.html:10329`, which both missed catalogue-linked invoices and wrongly counted invoices with an explicit unit cost and no link. Wording (decided here, D2): "⚠ N invoice(s) have no COGS data — profit figures may be understated. Use Import from Library on those invoices to fix." is kept, because it is exactly the remedy for an invoice with no cost data. An invoice made only of Charge or Pass-through lines (genuinely zero cost) is counted too; the message says "may be", and this is accepted.
- **REQ-INV4-004 (nothing written):** no `calc_*` field is created, changed or removed; `saveInv()`, `iCalc()`, `cInv()` and `runFPMMigration()` are unchanged; no Supabase column, migration, localStorage key, Sheets mapping or Cloud Data path changes. Measured by deep-comparing `DB.inv` and every `localStorage` value before and after rendering and exporting.
- **REQ-INV4-005 (currency, unchanged):** the report keeps printing `$` and summing invoice currencies unconverted (`RPT-GAP-003`).
- **REQ-INV4-006 (tests drive the real functions):** the new tests call the real `renderPLReport()` (reading `pl-tbl` and `pl-warn` from the mock DOM) and the real `exportPLCSV()` (through the existing `csvCapture`, as the `SEC-GAP-026` tests at `tests/run.js:2429`/`:2444` do). The existing inline tests that re-implement the grouping and the old banner predicate (`tests/run.js:7291`) are **replaced**, not left green — a mutation of the real functions must fail a test.
- **REQ-INV4-007 (operator disclosure):** (a) a line in the in-app changelog and the user guide that reported gross profit and margin for already-reported periods may drop; (b) a one-off console snippet in the user guide that lists, as counts only, how many invoices change and by how much, so the operator can see the delta before relying on the new numbers; (c) the user guide gains a **P&L report section** (none exists today, so this is an addition, not an update) stating the cost rule, the banner meaning and the unconverted-currency caveat.
- **REQ-INV4-008 (other consumers, dispositioned):** the invoice-list export `expCSV()` (`index.html:13972`) takes cost from `cInv()` (live-first), not `iCalc()`; after this change it can still differ from the P&L on the same invoice (stored-positive cost plus differing live lines). Left unchanged and logged as `RPT-GAP-004`. The invoice-table COGS cell and the dashboard use `iCalc()`/`cInv()` and are unchanged. `healImportedInvNetProfit()` (`index.html:3542`) reads the stored field only and is unaffected. `AI_SYSTEM_PROMPT` (the P&L sentence at `index.html:13199`) gets one sentence on the cost rule and the banner meaning. No Cloud Data or Sheets impact.
- **REQ-INV4-009:** housekeeping per the delivery checklist (changelog, version-history, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`INV-GAP-013` part 2 closed, `RPT-GAP-004` added), tracker, Notion).

## 3. Decisions for the operator

- **D1 — which cost is "the" cost? Decided (recommended A, with the guard in REQ-INV4-001):** stored cost when it is a positive number, else the live calculation. It keeps the stored figure the app already prefers everywhere (`iCalc()`), so invoices whose figures were stamped by hand (`runFPMMigration()`) keep them **as long as those stored figures survive**: any UI re-save of such an invoice drops its stored `calc_*` (`INV-GAP-013` part 1), after which the report falls back to the live line cost — so for those records the outcome depends on their re-save history, and two of them are the `INV-GAP-006` zero-unit-cost product lines whose live cost differs from the stamped one. **Operator action:** run the before/after console snippet (REQ-INV4-007b) before shipping to see exactly which invoices move. Alternative B (`cInv().cogs`, live-first) would override stamped figures and is rejected unless the stamped figures are known to be wrong.
- **D2 — banner remedy text. Decided:** keep the existing wording (see REQ-INV4-003).

## 4. Acceptance criteria (synthetic fixtures only; all driven through the real `renderPLReport()` and `exportPLCSV()`)

| ID | Given | When | Then |
|---|---|---|---|
| AC-1 | Catalogue-linked line, no `calc_cogs` | P&L table | COGS = live line cost; gross profit = grand − that cost; **not** counted by the banner |
| AC-2 | Explicit line `unitCost`, no catalogue link, no `calc_cogs` | P&L table | COGS = live cost; **not** counted by the banner |
| AC-3 | Legacy invoice: no link, no `unitCost`, stored `calc_cogs` > 0 | P&L table | COGS = stored figure; not counted |
| AC-4 | No cost data anywhere | P&L table | COGS 0; counted by the banner |
| AC-5a | Stored `calc_cogs` > 0 **and** lines with a live cost that differs (still-stamped) | P&L table | COGS = the stored figure |
| AC-5b | The same invoice after its stored `calc_*` were dropped by a re-save | P&L table | COGS = the live cost |
| AC-5c | Stored `calc_cogs` of `'0'`, `0`, `''`, `'abc'`, `-5`, and `null`, each with a catalogue-linked line | P&L table | COGS = live cost; never `NaN`; group totals finite |
| AC-6 | A mix of AC-1..5 across two buyers and two months | table vs CSV, for **each** of buyer, month and quarter | identical COGS, gross profit, net profit per group **and** in the TOTAL row |
| AC-7 | Class with no stored `calc_netProfit` and no stored `calc_cogs`, with and without `chargesIncluded === false` | table | gross − net = tax (+ separately billed charges) within 0.005 |
| AC-8 | Any data | before vs after rendering and exporting | `DB.inv` and all `localStorage` values deep-equal |
| AC-9 | Credit notes and Cancelled invoices | P&L | still excluded |
| AC-10 | A fixture where the *old* predicate and the new one disagree (linked-line invoice; explicit-cost invoice) | banner count | the new count (`plInvCogs <= 0`) |
| AC-11 | The user guide and `AI_SYSTEM_PROMPT` | text | contain the cost rule and the banner meaning; the guide has a P&L section and the before/after snippet |

## 5. GDPR / FPM-domain flags

**GDPR: none** (no new personal data, no new storage). **FPM domain: HIGH sensitivity** — this changes reported profit. Already-reported periods will show **lower** gross profit and margin after this ships; the operator should be told before the accountant or any partner sees a before/after difference. Accounting-package exports are unaffected.

## 6. Out of scope (disclosed)

`INV-GAP-013` parts (1) (`saveInv()` drops stored `calc_*` on re-save) and (3) (`runFPMMigration()` re-stamps five named invoices on a profile without its flag) stay open; `INV-GAP-012` stays open; `RPT-GAP-003` (the report prints `$` and sums mixed currencies) stays open; new `RPT-GAP-004` (invoice-list export uses a different cost basis from the P&L). A UI re-save is still not a safe way to correct an invoice.

## 7. Mutation plan (for the SPEC; each run in a scratch copy, the predicted test must fail)

Revert the table call site to `+inv.calc_cogs||0`; revert the CSV call site; revert the banner predicate to the old one; make the helper use `iCalc().cogs` (truthy-string); make the helper's guard accept `0`; make it return `NaN` for a non-numeric string; make it use `cInv().cogs` unconditionally (D1 = B); add a write of any `calc_*` field. Citations: `node scripts/check-req-citations.js docs/REQ-INV-004-v2.md` before submission.

## 8. Disposition of requirements-gate round 1 (v1: CONDITIONAL PASS; all verified against the code before acceptance)
**B1** (D1 mis-described `iCalc()`'s truthy test; stored `'0'` keeps zero cost) → REQ-INV4-001 states the exact predicate and AC-5c covers `'0'`/NaN/negative/`null`. **B2** (net profit is not derived from the helper's cost; gross profit is tax-inclusive) → REQ-INV4-002 states what is closed, what remains, and a testable invariant for the class where it holds (AC-7). **B3** (stamped-invoice outcome depends on re-save history) → D1 text, AC-5a/5b, the before/after snippet. **B4** (existing tests re-implement the logic inline) → REQ-INV4-006, AC-6/8 name the real functions and measurement; the inline test is replaced. **A1** → REQ-INV4-008 and `RPT-GAP-004`. **A2** → user-guide P&L section is an addition (REQ-INV4-007c). **A3** → REQ-INV4-007. **A4** → REQ-INV4-003/D2 decided. **A5** → REQ-INV4-001 (pure, single definition, NaN/negative/missing lines). **A6** → aggregate wording kept.
