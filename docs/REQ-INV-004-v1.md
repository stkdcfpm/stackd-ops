# REQ-INV-004: The P&L report takes cost of goods from the same calculation as the rest of the app

**Status:** v1 — DRAFT, requirements-gate not yet run. Closes part (2) of `INV-GAP-013`.
**Priority:** revenue-correctness / reported profit (the P&L report overstates gross profit).
**Trigger:** found by code reading (`INV-GAP-013`), then **confirmed on the operator's live data on 2026-11-30**: a console check listing invoices with no stored cost of goods but a positive live-calculated one found **4 of 10 invoices affected**, a material five-figure combined cost shown as zero. Aggregate wording only: no invoice numbers, buyers or amounts are recorded in this repo (it is public).

## 1. Problem

`renderPLReport()` (`index.html:10315`) and `exportPLCSV()` (`index.html:10398`) compute each invoice's cost of goods as `+inv.calc_cogs || 0` (`index.html:10357` and `:10421`) — the **stored** field only — while the same function takes revenue and **net profit** from `iCalc(inv)` (`index.html:5893`), which falls back to the live calculation `cInv()` (`index.html:5740`) when the stored field is absent. Consequences:

1. An invoice created through the invoice form never has `calc_cogs` written by `saveInv()` (the stored figures are only carried forward when a save has no live line items, `index.html:9202`–`:9209`), so it shows **cost of goods 0 and gross profit equal to revenue** in the P&L table and its CSV, even when its lines carry a catalogue link or an explicit unit cost.
2. **Gross and net profit in the same report disagree**: net profit comes from the live calculation (real cost), gross profit from the stored-only cost (zero). Gross profit can therefore exceed what the invoice's own net profit implies.
3. The existing warning banner (`index.html:10329`) counts only invoices with no stored cost **and** no catalogue-linked line, so an invoice whose lines are catalogue-linked is **silently** shown at zero cost with no warning at all.

The Accounting Export (`REQ-RPT-003`, v2.9.96) reads line-level costs and is not affected; the dashboard and invoice screens use `iCalc()` and are not affected. The P&L report is the outlier.

## 2. Requirements

- **REQ-INV4-001:** the P&L table and the P&L CSV compute each invoice's cost of goods through one shared helper, `plInvCogs(inv)`, defined once and called from both. Its value is the cost `iCalc(inv)` returns for that invoice (decision D1).
- **REQ-INV4-002:** for every invoice in the report, `gross profit = revenue − cogs` using that same cost, and the net-profit column continues to come from `iCalc(inv).np`. A test asserts the table and the CSV give identical COGS, gross profit and net profit per group and in total.
- **REQ-INV4-003:** the warning banner counts invoices whose **report cost is 0** (after REQ-INV4-001), not invoices lacking a stored field. An invoice with a catalogue-linked line or an explicit unit cost is therefore never counted; an invoice that genuinely has no cost data is. The banner text is unchanged except that it no longer says "Use Import from Library on those invoices" unless that is still the correct remedy (decision D2).
- **REQ-INV4-004:** no data is written. No `calc_*` field is created, changed or removed; `saveInv()`, `iCalc()`, `cInv()` and `runFPMMigration()` are unchanged; no Supabase column, migration or localStorage key is touched.
- **REQ-INV4-005:** the report's currency presentation is unchanged (it prints `$` and sums invoice currencies unconverted — pre-existing, logged as `RPT-GAP-003`, out of scope).
- **REQ-INV4-006:** documentation: `docs/user-guide.md` P&L section, `AI_SYSTEM_PROMPT` if it describes the P&L report, the in-app changelog, `docs/version-history.md`, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`INV-GAP-013` part 2 closed; parts 1 and 3 remain), the tracker and the Notion mirror.

## 3. Decisions for the operator

- **D1 — which cost is "the" cost?** Recommended **A: `iCalc(inv).cogs`** (stored figure if present and non-zero, else the live calculation). It is what the dashboard, the invoice list and this report's own net-profit column already use, so the report stops disagreeing with the rest of the app, and the five invoices whose figures were stamped by hand (`runFPMMigration()`) keep their stamped numbers. Alternative **B: `cInv(inv).cogs`** (live whenever a line has a catalogue link or explicit cost): more "truthful" per line, but would override those hand-stamped figures and change reported profit on already-reported invoices. Choose A unless the stamped figures are known to be wrong.
- **D2 — banner remedy text.** "Use Import from Library" is advice for invoices with no cost data; keep it only for that case.

## 4. Acceptance criteria (synthetic fixtures only)

| ID | Given | When | Then |
|---|---|---|---|
| AC-1 | Invoice with a catalogue-linked line, no `calc_cogs` | P&L table | COGS equals the live line cost, gross profit = revenue − that cost |
| AC-2 | Invoice with an explicit line `unitCost`, no catalogue link, no `calc_cogs` | P&L table | COGS equals the live cost; banner does not count it |
| AC-3 | Legacy invoice, no catalogue link, no `unitCost`, stored `calc_cogs` > 0 | P&L table | COGS equals the stored figure (unchanged from today) |
| AC-4 | Invoice with no cost data at all | P&L table | COGS 0, counted by the banner (unchanged from today) |
| AC-5 | Invoice carrying a hand-stamped stored figure | P&L table | COGS equals the stored figure (D1 = A) |
| AC-6 | Any mix of the above across two buyers and two months | table vs CSV | identical COGS, gross profit, net profit per group and total, for each dimension (buyer, month, quarter) |
| AC-7 | The same data before and after | invoice records | byte-identical (nothing written) |
| AC-8 | Credit notes and Cancelled invoices | P&L | still excluded, as today |

## 5. GDPR / FPM-domain flags

**GDPR: none** (no new personal data, no new storage). **FPM domain: HIGH sensitivity** — this changes reported profit. Already-reported periods will show **lower** gross profit and margin after this ships; the operator should be told before the accountant or any partner sees a before/after difference. Accounting-package exports are unaffected.

## 6. Out of scope (disclosed)

`INV-GAP-013` part 1 (`saveInv()` drops stored `calc_*` fields on re-save) and part 3 (`runFPMMigration()` re-stamps five named invoices on a profile without its flag) stay open; `INV-GAP-012` (the wider re-save whitelist problem) stays open; `RPT-GAP-003` (the report prints `$` and sums mixed currencies) stays open. A UI re-save is still not a safe way to correct an invoice.

## 7. Tests / mutation plan (for the SPEC)

New tests for AC-1..AC-8; mutation tests: reverting either call site to `+inv.calc_cogs||0` (table, CSV), reverting the banner predicate, making the helper use `cInv()` instead of `iCalc()`, and adding a write of any `calc_*` field. Citations to be re-run with `node scripts/check-req-citations.js docs/REQ-INV-004-v1.md` before submission.
