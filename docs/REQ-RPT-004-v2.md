# REQ-RPT-004: Item margin & markup report — how each product line is doing against its cost

**Status:** v2 DRAFT, not yet gated (v1 + operator decisions D1-D5 of 2026-12-22; changes mapped in §9). Next step: `requirements-gate`.
**Priority:** medium-high. Operator ask 2026-12-20: "a margin and markup report that I can query and see how certain line items are doing against cost". Second in the agreed order (guard `REQ-QTE-010` first, then this report, then the dashboard Avg Margin fix, then quote-editor margin display).
**Type:** new read-only report screen. `index.html` and `tests/run.js` only. **No schema change, no Supabase migration, nothing written, nothing transmitted** (no AI tool in v1, see §6).
**Depends on / does not duplicate:** `REQ-INV-004` (`plInvCogs()`, the P&L's cost rule), `INV-GAP-016`/`017` (live-over-stale cost, applied credit notes), `REQ-INV-002` (`invLineHasCostBasis()`), `REQ-QTE-010` (`qteMinMargin()`, `qteLineMargin()`), `REQ-LI-003` (Line Item cost & margin history modal), `CUR-GAP-001/002`, `RPT-GAP-003` (currency warnings).

---

## 1. Problem (verified against `index.html` on the working branch, v2.9.128)

- **No report answers "how is item X doing?"** The P&L (`renderPLReport()`, `index.html:11094`) groups by buyer, month or quarter only. The invoice list shows one margin per invoice. A product that earns 4% on one order and 30% on another is invisible in both.
- **Margin is shown per invoice, and per invoice it is net profit over grand total.** `cInv()` computes `mgn = np / grand` (`index.html:6440` onward), where `grand` includes tax and charges. The dashboard "Avg Margin" tile is an unweighted mean of those per-invoice figures. None of these is an item margin, and the operator cannot tell which item dragged an invoice down.
- **Two cost bases coexist and the user cannot see which was used.** For a line with a catalogue link, `cInv()` uses the catalogue's *current* cost, not the cost recorded on the invoice line; only an unlinked line uses `li.unitCost`. A catalogue price change therefore silently restates the margin of every historical invoice. `INV-GAP-006` showed the opposite failure: lines saved with no cost basis at all report 100% margin.
- **Pass-through and charge lines distort any item average.** A pass-through line has `unitCost === up` by construction (0% margin); a charge line carries cost 0 by design. Mixing either into a product average is wrong in both directions.
- **What already exists and must be reused, not rebuilt:** the P&L date filter and `invInDateRange()`, `plInvCogs()`, `invLineHasCostBasis()`, `rptCurWarnText()`, `csvRow()`/`csvSafe()`, `qteMinMargin()`.

## 2. Requirements

### REQ-RPT4-001 — Scope, entry point, data basis
A new **Item margin** report opens from the same Reports button row as P&L and Aging (`index.html:324`), as its own overlay. It reads **invoice line items** (`inv.lineItems[]`: `lid`, `desc`, `sku`, `supId`, `qty`, `up`, `unitCost`, `lineType`) from `DB.inv`. It reads `DB.li` (catalogue) and `DB.sup` for display only. It is **read-only: it writes nothing** (asserted by a test that snapshots `DB` and `localStorage` before the first render, per the `REQ-INV-004` lesson that a first-call write is otherwise invisible).

Excluded invoices: credit notes and goodwill credits (same predicate as `renderPLReport()`), `Cancelled` always. **Status filter** (multi-select): default = every status except `Draft` and `Cancelled`, because a Draft is not yet a commercial fact. This differs from the dashboard (which counts Draft/Sent) and the report states its status filter on screen. *(Open decision D1.)*

Date basis is the invoice `date`, same as the P&L. Default range is the current year, same as `openPLReport()`.

### REQ-RPT4-002 — Row = one product, with a stated key
A row groups **product** lines (`lineType === 'product'`; a missing `lineType` is treated as product, matching `invLineHasCostBasis()`'s callers) by:

1. `lid` when it resolves to a live `DB.li` record: one row per catalogue item, label = Line Item number + current description.
2. otherwise by normalised description (trim, collapse spaces, case-folded) **plus** `supId`: one row per ad-hoc item, labelled "not in catalogue".

A catalogue item and an un-linked line with the same words are **not merged** (the operator can see "N lines not linked to the catalogue" and fix the data). A line whose `lid` no longer resolves is grouped as un-linked, never dropped.

### REQ-RPT4-003 — Per-row figures, one definition each
For each row, over the lines in the filtered invoices:

| Column | Definition |
|---|---|
| Qty | Σ `qty` |
| Invoices | count of distinct invoices |
| Revenue | Σ `qty × up`, **ex tax, ex invoice-level charges** |
| Cost | Σ `qty × unit cost`, unit cost per REQ-RPT4-004 |
| Gross profit | Revenue − Cost |
| **Margin %** | GP ÷ Revenue × 100 (on selling price) |
| **Markup %** | GP ÷ Cost × 100 (on cost) |
| Avg sell / avg cost per unit | Revenue ÷ Qty, Cost ÷ Qty |
| Min / max line margin | the lowest and highest single-line margin in the row, so an average cannot hide one bad order |
| vs floor | flag when the **row** margin is below `qteMinMargin()`, and a count of lines below it (shared constants with `REQ-QTE-010`; the report never has its own floor) |

Row margin is **weighted** (Σ GP ÷ Σ Revenue), never a mean of line or invoice percentages. A division by zero (Revenue 0, or Cost 0 for markup) prints `n/a`, never `0` or `Infinity`. Both **margin and markup are always shown**, labelled, because the app uses markup for pricing and margin for reporting and the operator asked for both. All money is rounded once, at display, to 2 dp; sums are kept unrounded.

### REQ-RPT4-004 — Which cost: the same rule as the P&L, with the other one shown
The line's **unit cost used** follows `cInv()`'s per-line rule exactly, so item totals reconcile with the P&L: the live catalogue cost when `lid` resolves, else the line's own `unitCost`. The row also shows **cost on invoice** (`li.unitCost` as saved) whenever it differs from the cost used, with a "catalogue cost changed since invoicing" marker, so the operator can see cost-now vs cost-then (and click through to the existing Line Item history modal, `REQ-LI-003`, `openLIHist()`, for the catalogue's own history). The report **never** shows a stored `calc_cogs` for an itemised invoice. *(Open decision D2: whether the headline should instead be cost-on-invoice. Recommendation: no. Reconciling with the P&L matters more, and the marker exposes the drift. This is the same live-over-stale choice `INV-GAP-016` made for the dashboard.)*

### REQ-RPT4-005 — Lines with no cost basis are separated, never averaged in
A product line for which `invLineHasCostBasis()` is false (no resolvable catalogue link and `unitCost` not > 0) is **excluded from the margin and markup maths** and counted in a dedicated "No cost basis" figure and a per-row marker: *N lines, revenue X, excluded from margin*. Without this the report would reproduce the exact `INV-GAP-006` error (100% margin on missing data). Clicking the marker lists the invoices so they can be corrected. A report-wide banner states the total.

### REQ-RPT4-006 — Pass-through, charges, tax, credit notes: separate and disclosed
- **Pass-through lines** (`lineType === 'pass-through'`): excluded from product rows; shown in one summary row "Pass-through (at cost)" with revenue and cost, margin expected ≈ 0.
- **Charge lines** (`lineType === 'charge'`): summary row "Charges", revenue only.
- **Invoice-level charges** (`lf`, `ins`, `leg`, `isp`, `oth`), **tax**, and **applied credit notes** (`invCnProfitAdj()`) are **not allocated to items**. A **reconciliation block** under the table shows: Σ line revenue (product + pass-through + charge) → compared with Σ `cInv().liT` for the same invoices; the difference must be zero except for invoices with no line items. A second line shows the applied-credit-note total for the period as "not allocated to items" so the report's profit and the P&L's profit can be explained to the cent. If the reconciliation does not tie, the report says so on screen rather than hiding it.
- **Invoices with no line items** (imported summaries): counted and their `grand` shown as "Not itemised: not in this report".

### REQ-RPT4-007 — Query: filters, search, sort, drill-down
Filters (all combine with AND): date range, status (REQ-RPT4-001), **buyer**, **supplier**, **currency** (REQ-RPT4-008), free-text search over description, SKU and Line Item number, "below floor only", "no cost basis only", "not in catalogue only". Every column is sortable (default: revenue descending). A row is **expandable** to the contributing lines: invoice number, date, buyer, qty, sell, cost used, cost on invoice, margin, markup, status. The expanded view is how the operator answers "which order dragged this item down?" and is the main reason the report exists. Supplier names, buyer names and descriptions render through `san()`.

### REQ-RPT4-008 — Currency: never sum across currencies
Invoices carry their own currency (`inv.cur`, blank = USD). **Rows are computed per currency; amounts in different currencies are never added.** A currency selector is shown when more than one currency is present in the filtered set (default: the most common one, with a banner naming the others and their count), and `rptCurWarnText()` semantics apply (no `$` hard-coding: the report prints the ISO code). No conversion in v1. **Decided (D3, 2026-12-22):** v1 is per-currency only. The operator wants a weekly FX history so figures can be converted at the rate that applied on the invoice date, which is a separate requirement, `REQ-FX-002` (draft, `docs/REQ-FX-002-v1.md`). Converting at *today's* rates is rejected (it restates history, `MTD-GAP-002`). The report's rows are built from per-currency amounts, so a later conversion layer can sit on top without changing v1's maths. **v2 of this report (after `REQ-FX-002` ships) is not specified here.**

### REQ-RPT4-009 — Export
**Export CSV** of the filtered, sorted rows (and a second mode for the expanded line-level detail), built with `csvRow()` so `csvSafe()` formula-injection protection applies (`SEC-GAP-026`), with the filter state in a header comment-free first row set, UTF-8 BOM like the Line Item history CSV, and a filename matching the git-ignored export pattern (add `item-margin-*.csv` to `.gitignore` in the same change, per the public-repo policy).

### REQ-RPT4-010 — Honesty about what the number is
A permanent on-screen note states: margin is on selling price, ex tax, product lines only; cost basis per REQ-RPT4-004; what is excluded (REQ-RPT4-005/006); status filter; and that the figure is "invoiced margin", not cash. The report's totals row is labelled "Product lines (with cost basis)", not "Total", to prevent it being compared with the dashboard's different definitions. The dashboard's own "Avg Margin" fix is a separate item and is **not** part of this REQ.

### REQ-RPT4-011 — Pure helpers, one margin definition
All maths lives in pure functions placed immediately before the screen's renderer (`rptItemRows(invs, opts)`, `rptItemLineModel(inv, li)`), taking data in and returning plain objects, so tests drive the real functions (the `REQ-INV-004` lesson: do not re-implement the logic in the test). The renderer only formats. No second margin formula: row margin and markup come from one helper used by the table, the expanded view, the CSV and the reconciliation.

## 3. Out of scope (stated, not forgotten)
- **Quote-stage margin** ("how do my *quoted* items compare to what I invoiced"): different data (`DB.qt` lines, `cQte()`), different currency basis. A later REQ if wanted. The quote-editor margin display is already on the agreed list.
- **A dashboard Avg Margin / `get_kpis` fix** (aggregate margin ex tax, one shared calc): separate item, next in order.
- **An AI tool (`get_item_margins`)**: would send cost and margin data to the Anthropic API. Needs its own disclosure decision (`AI_DISCLOSURE`); not in v1.
- **Allocating invoice-level charges or credit notes to items**: disclosed, not attempted. Any allocation rule would be invented.
- **Per-user visibility of cost data**: belongs to `REQ-RBAC-001` (v3.0).

## 4. Data flow and GDPR
No new data is collected, stored or transmitted. The report derives from existing local (or Cloud Data) records and renders on screen. **Commercial sensitivity, not personal data:** it surfaces supplier cost and margin per item in one place and in a downloadable CSV; the CSV can also carry buyer names in line-level mode (personal data only where a buyer is a sole trader). Same handling class as the existing P&L and accounting exports; the public-repo rule applies (`.gitignore` pattern, REQ-RPT4-009). The report adds no new third-party recipient.

## 5. Acceptance criteria (draft)
- **AC-1** A catalogue item sold on three invoices at known prices and costs shows the hand-computed weighted margin and markup, and min/max line margin; changing one invoice's line does not change another item's row.
- **AC-2** A product line with no cost basis is excluded from margin, appears in the "No cost basis" count with its revenue, and the banner total matches.
- **AC-3** Pass-through and charge lines never enter a product row; the summary rows show them; the reconciliation ties to `Σ cInv().liT` for fully itemised invoices.
- **AC-4** Changing a catalogue item's cost after invoicing changes the row's cost used (live), shows "cost on invoice" and the changed marker, and the same item's P&L cost agrees (`plInvCogs` vs the report, itemised invoice).
- **AC-5** Two currencies present → rows are separate per currency, nothing is summed across them, the banner names both.
- **AC-6** Revenue 0 or cost 0 prints `n/a` for margin / markup, never `0`, `Infinity` or `NaN`.
- **AC-7** Filters (status, buyer, supplier, search, below-floor, no-basis, not-in-catalogue) each narrow the set; a Draft invoice is absent by default and present when selected.
- **AC-8** Floor flag uses `qteMinMargin()` (change `AS.minMarginPct`, the flag moves); an invalid stored value resolves to 10.
- **AC-9** CSV: starts with the BOM, a description beginning `=` is neutralised, filter state is reflected, both modes produce the rows on screen.
- **AC-10** Nothing is written: `DB` and storage are byte-identical before and after render, filter changes, expand and export.
- **AC-11** An un-linked and a linked line with the same description are two rows; a dangling `lid` becomes an un-linked row, not a dropped one.
- **AC-12** HTML-significant characters in a description, supplier or buyer name are escaped in the table and the expanded view.

## 6. Decisions (all five answered 2026-12-22)
| ID | Question | Recommendation |
|---|---|---|
| D1 | Default status filter: exclude Draft? | **Decided: yes**, exclude Draft and Cancelled; selectable. |
| D2 | Headline cost: live catalogue (matches P&L) or cost saved on the invoice? | **Decided: live**, with cost-on-invoice and a change marker shown. |
| D3 | Convert multi-currency to a display currency? | **Decided: not in v1; per-currency rows.** Historic-rate conversion is `REQ-FX-002`. |
| D4 | Group ad-hoc (un-linked) lines by description + supplier, or leave each as its own row? | **Decided: description + supplier**, labelled "not in catalogue". |
| D5 | Is a CSV of line-level detail (with buyer names) wanted, or item rows only? | **Decided: both.** |

## 7. Known risks (stated up front)
- **Data quality will dominate the first look.** Earlier this year, 4 of 10 live invoices showed COGS 0 and two invoices had product lines saved with no cost. Expect the first run to show a "No cost basis" figure that is uncomfortably large; that is the report working, not failing. Do not tune the report to make it look better.
- **A small sample.** The business has few invoices; item rows will often be a single line. Min/max and the expanded view matter more than an average over n=1. Show `n` (lines) on every row so a 100% or 4% figure is not over-read.
- **Live-cost restatement** (REQ-RPT4-004) means a past period's report can change when a catalogue cost is edited. Disclosed on screen; D2 is the lever.
- **Scope creep risk.** This is a reporting screen over existing numbers. If the build starts needing new stored fields, an allocation rule or FX conversion, stop and return to the REQ.

## 8. Documentation and delivery (per CLAUDE.md)
Version bump (three strings, changelog, `AI_SYSTEM_PROMPT` section describing the report and its exclusions, so the assistant answers accurately), `docs/user-guide.md` section, `docs/version-history.md`, `docs/known-gaps.md` entries for anything disclosed above, `STACKD_CONTEXT.md` backlog row, `docs/requirements-tracker.md`, Notion tracker row (aggregate wording only), `.gitignore` export pattern, `CLAUDE.md` paragraph. Gate path: `requirements-gate` → SPEC → `spec-gate` → build → `build-gate` (security-gate lighter: read-only, export surface only).

## 9. v1 -> v2 change map
- Status and decision table: D1-D5 recorded as decided.
- REQ-RPT4-008: the open D3 note replaced by the decision and the pointer to `REQ-FX-002`; no change to v1 behaviour.
- No functional requirement changed. The report remains independent of `REQ-FX-002`, which is deliberately not a build dependency.
