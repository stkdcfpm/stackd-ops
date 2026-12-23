# REQ-RPT-004: Item margin & markup report — how each product line is doing against its cost

**Status:** v5 DRAFT. `requirements-gate`: round 1 (v2) FAIL, round 2 (v3) FAIL, round 3 (v4) FAIL graded CONDITIONAL PASS (B-1, B-2 and wording advisories A1-A6, all wording/definition fixes, re-verified; map in §12). One more confirmatory round, then SPEC once D6 is confirmed.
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

Excluded invoices: credit notes and goodwill credits (same predicate as `renderPLReport()`: `type === 'credit_note' || 'goodwill_credit' || isCN(num)`), `Cancelled` always, matched **exactly** as the P&L does (`inv.status === 'Cancelled'`; it is **not offered** in the filter; other spellings, such as lower case from a Sheets pull, fall into "(other / blank)", which is selectable and shown with its count). **Status filter** (multi-select over Draft, Pro-forma, Sent, Partially Paid, Paid from `STATUS_ORDER`, plus an "(other / blank status)" choice for imported or legacy invoices whose status is blank or not in that list; the `CN …` statuses belong to credit notes only): default = **Sent, Partially Paid, Paid**; "(other / blank)" is off by default and its count is shown. Draft and Pro-forma are not yet commercial facts (a Pro-forma awaits buyer approval); both are selectable. The operator decided D1 as "exclude Draft and Cancelled"; **excluding Pro-forma too is this REQ's own addition and is decision D6 below**. The report states its status filter on screen. It differs from the dashboard, which counts Draft/Sent.

Date basis is the invoice `date`; default range is the current year, same as `openPLReport()`. **The report uses `invInDateRange()`** (`index.html:10846`), which rejects a missing or malformed date, unlike the P&L's raw string compare (`inv.date < dfrom`). `invInDateRange()` returns true when no from/to is set, so the "unreadable date" rule applies **only while a range is set** (the report opens with the current-year range, as the P&L does). With the range cleared, invoices with an unreadable date are included and counted as "N invoices with no readable date". When a range is set the report shows "N invoices excluded: unreadable date", so it can never silently disagree with the P&L about which invoices exist.

### REQ-RPT4-002 — Row = one product, with a stated key
**Line type:** `lineType` missing or `'product'` = product (the codebase's existing rule: `saveInv()` uses `li.lineType||'product'`, the AI tool maps missing to product); `'pass-through'` and `'charge'` are as REQ-RPT4-006; **any other value is "Other line types"**, shown in one summary row with its revenue, never in a product row.

**Classification of every line is defined once, in REQ-RPT4-011 (precedence order).** A line is in exactly one bucket; nothing here overrides it.

A **product row** groups lines classified as product (REQ-RPT4-011) by:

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

Row margin is **weighted** (Σ GP ÷ Σ Revenue), never a mean of line or invoice percentages. **Per-line margin** (min/max) is computed only for lines whose own revenue is > 0; a line with `up = 0` is shown in the expanded view as `n/a` and does not enter min/max. `Invoices` counts each invoice once per row even when the same item appears on several lines of it. Sorting treats `n/a` as lowest. The margin itself is computed **directly** as (Revenue − Cost) ÷ Revenue; `qteLineMargin()` (`index.html:16223`) converts a *markup* to a margin and is not used here. The floor comparison reuses `qteMinMargin()` with the same `margin < floor − 1e-5` test as `qteLineFlag()`, so the floor and tolerance are identical. **The two screens can still legitimately differ for the same item**: the quote guard measures margin on landed cost (freight, duty, insurance), the report on invoice unit cost against the catalogue cost. A division by zero (Revenue 0, or Cost 0 for markup) prints `n/a`, never `0` or `Infinity`. Both **margin and markup are always shown**, labelled, because the app uses markup for pricing and margin for reporting and the operator asked for both. All money is rounded once, at display, to 2 dp; sums are kept unrounded.

### REQ-RPT4-004 — Which cost: cInv()'s rule per line, its invoice-level gate, and the P&L's different rule shown honestly
**Per line**, the unit cost used is `cInv()`'s: the live catalogue `cost` when `lid` resolves, else the line's own `unitCost`. **Invoice-level gate (as `cInv()` has it, `index.html:6488-6503`):** `cInv()` applies per-line cost only when `hasLidMatches || hasExplicitCost`, both evaluated over **all lines of every `lineType`** (a `unitCost: 0` on a charge line passes the gate for the whole invoice; `unitCost: null` counts as explicit because `null !== undefined`); otherwise it ignores the lines and uses a stored `calc_cogs` (if > 0), else 0. Invoices saved through `saveInv()` always carry a numeric `unitCost` on every line, so only imported or legacy invoices can fail it. The report mirrors this: for an itemised invoice that fails the gate, **every product line has no usable cost** (REQ-RPT4-005; this is subsumed by reason (a), not a separate reason) and the line contributes 0 to the report's cost, as it does in `cInv()`. The report never *displays* a stored `calc_cogs` as an item cost.

**The P&L does not use `cInv().cogs` alone.** `plInvCogs()` (`index.html:11087`) returns a stored `calc_cogs` first whenever it parses to a finite number > 0, even for an itemised invoice, and uses the live figure only when the stored one is absent. The report therefore **cannot always reconcile to the P&L's cost**, and says so rather than claiming it does: the reconciliation block (REQ-RPT4-006) has a row **"Invoices where the P&L cost differs from the report's line costs"**, listing every itemised invoice whose `plInvCogs()` differs from **the report's own Σ line cost for that invoice (all buckets)** by more than 0.005, with the P&L figure, the report's figure and the difference. This is deliberately the report's own figure, not `cInv().cogs`: for a gate-failing invoice with a stored `calc_cogs` > 0, `cInv().cogs` and `plInvCogs()` both return the stored value while the report's lines contribute 0, so only the report's own sum exposes it. The usual causes are a stale stored `calc_cogs` on an itemised invoice and a gate-failing invoice with a stored cost. That row also exposes `INV-GAP-013`/`016`-class staleness; **fixing the P&L's rule is out of scope** (logged, not changed here).

**Cost on invoice vs cost used:** the row also shows `li.unitCost` as saved on the invoice line whenever it differs from the cost used, with a "catalogue cost changed since invoicing" marker, and links to the existing Line Item history modal (`REQ-LI-003`, `openLIHist()`).

**Cost currency (gate gap 4):** a **local** catalogue record stores its currency as **`li.cur`** (`saveLI()`, local record at `index.html:9393`; the `currency:` key at `index.html:9370` is only the Cloud Data row builder, and refresh maps it back to `cur`); the invoice's is `inv.cur`. `cInv()` uses `r.cost` raw against an invoice priced in `inv.cur`. **Normalisation (one function, `rptCurNorm()`):** `String(x || 'USD').trim().toUpperCase()`, with `CNY` mapped to `RMB` (the app's own code) so the two spellings are equal; this is the same trim+upper-case `liHistModel()` uses at `index.html:9153`. `rfqNormCurrency()` is **not** used (it whitelists only four currencies and returns null for EUR/NGN/GHS). The report **treats cost as comparable to price only when `rptCurNorm(r.cur) === rptCurNorm(inv.cur)`**. A resolved line failing that is "cost currency mismatch": excluded from margin/markup, counted, revenue shown, listed for correction (never converted). A line costed from its own `unitCost` is assumed to be in the invoice currency. This is stricter than `cInv()`/the P&L (which mix silently), and the report says so. Currencies are printed as the app stores them (USD, GBP, EUR, BBD, NGN, GHS, and legacy RMB), not as ISO codes.

### REQ-RPT4-005 — Lines with no usable cost are separated, never averaged in
A product line has **no usable cost** when its unit cost `cu` is not a finite number > 0, where `cu` is, per REQ-RPT4-004: the resolved catalogue record's `+cost || 0` when `lid` resolves, else the line's `+unitCost || 0`; and `cu` is 0 for every line of an invoice that fails the `cInv()` gate. Two sub-reasons are **shown** (they are not separate buckets): **(a)** no resolvable link and `unitCost` not > 0 (this is `invLineHasCostBasis()` being false, and includes every line of a gate-failing invoice); **(c)** it links to a catalogue record whose cost is ≤ 0 or non-finite. `invLineHasCostBasis()` counts any resolvable link as a basis and `saveLI()` stores a blank cost as 0, so using it alone would show 100% margin on missing data, exactly the `INV-GAP-006` error; **(c) is a deliberate divergence from the shared helper in this report only, and the helper is not changed**. Such lines are excluded from margin and markup, counted in a "No usable cost" figure with their revenue and sub-reason, marked per row, and listed so they can be corrected. A report-wide banner states the total.

### REQ-RPT4-006 — Pass-through, charges, tax, credit notes: separate and disclosed
- **Pass-through lines** (`lineType === 'pass-through'`): excluded from product rows; shown in one summary row "Pass-through (at cost)" with revenue and cost, margin expected ≈ 0.
- **Charge lines** (`lineType === 'charge'`): summary row "Charges", revenue only.
- **Invoice-level charges** (`lf`, `ins`, `leg`, `isp`, `oth`), **tax**, and **applied credit notes** (`invCnProfitAdj()`) are **not allocated to items**. The reconciliation block shows, for the filtered itemised invoices: Σ line revenue in every bucket (product rows + no-usable-cost + cost-currency-mismatch + pass-through + charges + other line types + returns/zero-quantity) compared with Σ `cInv().liT`, **per currency, never across currencies, with a tie tolerance of 0.005** (`|difference| < 0.005`). Line revenue in every bucket is defined exactly as `cInv()` computes it, `(+qty || 0) * (+up || 0)`; "finite" in this REQ is always tested after that same `+x` coercion (a numeric string such as "12" is 12; a non-numeric string, `null` or `NaN` is 0, as in `cInv()`). The tie holds **except** for invoices where `cInv()` replaces `liT` with the stored `calc_liTotal`, which it does only when `(grand === 0 || liT === 0) && +inv.calc_grandTotal > 0` (`index.html:6461-6463`; for example every `up` is 0 and a stored grand total exists, or lines net to 0); and except invoices having a line whose coerced `qty` or `up` is ±Infinity (such a line goes to the Unreadable bucket with revenue shown as 0 and the invoice is listed). Those invoices are listed separately, so the over-listing the gate warned about cannot happen when no positive stored grand total exists. The revenue tie covers every bucket including **Unreadable** (whose revenue is shown as 0). The report reconciles to `cInv().liT`, **not** `iCalc().liT` (which prefers a stored `calc_liTotal`). **Cost tie (stated here, not only in the ACs):** for every itemised invoice that passes the `cInv()` gate, Σ cost over **every bucket** (REQ-RPT4-011's per-line cost) equals `cInv().cogs` within 0.005, per currency. **Exempt and listed instead:** (i) a gate-failing invoice with a stored `calc_cogs` > 0 ("app uses a stored cost; line costs not available"); (ii) an invoice with a line in the Unreadable bucket (`cInv().cogs` can be non-finite or NaN there, and `plInvCogs()` silently treats a non-finite live cost as 0). A second line shows the applied-credit-note total as "not allocated to items". A third is the "P&L cost differs" row of REQ-RPT4-004. Returns / zero-quantity and Unreadable lines are **not netted against item margin**; their revenue and cost are shown in their own summary rows only. If the main reconciliation does not tie after these exceptions the report says so on screen rather than hiding it.
- **Invoices with no line items** (imported summaries): counted and their `grand` shown as "Not itemised: not in this report".

### REQ-RPT4-007 — Query: filters, search, sort, drill-down
Filters (all combine with AND): date range, status (REQ-RPT4-001), **buyer**, **supplier**, **currency** (REQ-RPT4-008), free-text search over description, SKU and Line Item number, "below floor only", "no cost basis only", "not in catalogue only". Every column is sortable (default: revenue descending). A row is **expandable** to the contributing lines: invoice number, date, buyer, qty, sell, cost used, cost on invoice, margin, markup, status. The expanded view is how the operator answers "which order dragged this item down?" and is the main reason the report exists. Supplier names, buyer names and descriptions render through `san()`.

### REQ-RPT4-008 — Currency: never sum across currencies
Invoices carry their own currency (`inv.cur`, blank = USD). **Rows are computed per currency; amounts in different currencies are never added.** A currency selector is shown when more than one currency is present in the filtered set (default: the most common one, with a banner naming the others and their count), and `rptCurWarnText()` semantics apply (no `$` hard-coding: the report prints the code as the app stores it). No conversion in v1. **Decided (D3, 2026-12-22):** v1 is per-currency only. The operator wants a weekly FX history so figures can be converted at the rate that applied on the invoice date, which is a separate requirement, `REQ-FX-002` (draft, `docs/REQ-FX-002-v2.md`). Converting at *today's* rates is rejected (it restates history, `MTD-GAP-002`). The report's rows are built from per-currency amounts, so a later conversion layer can sit on top without changing v1's maths. **v2 of this report (after `REQ-FX-002` ships) is not specified here.**

### REQ-RPT4-009 — Export
**Export CSV** in two modes: item rows, and line-level detail (which includes buyer names and invoice numbers). Built with `csvRow()` so `csvSafe()` formula-injection protection applies (`SEC-GAP-026`), UTF-8 BOM like the Line Item history CSV, the filter state in the first rows. Filenames `item-margin-items-<date>.csv` and `item-margin-lines-<date>.csv`; **one `.gitignore` line `item-margin-*.csv` covers both** and is added in the same change (public-repo policy). The line-level export shows a one-line notice that it contains buyer names (personal data where a buyer is a sole trader) and is the same handling class as the P&L CSV, which groups by buyer name by default.

### REQ-RPT4-010 — Honesty about what the number is
A permanent on-screen note states: margin is on selling price, ex tax, product lines only; cost basis per REQ-RPT4-004; what is excluded (REQ-RPT4-005/006); status filter; and that the figure is "invoiced margin", not cash. The report's totals row is labelled "Product lines (with cost basis)", not "Total", to prevent it being compared with the dashboard's different definitions. The dashboard's own "Avg Margin" fix is a separate item and is **not** part of this REQ.

### REQ-RPT4-011 — Pure helpers, one margin definition, one classification
All maths lives in pure functions placed immediately before the screen's renderer (`rptItemRows(invs, opts)`, `rptItemLineModel(inv, li)`, `rptCurNorm()`), taking data in and returning plain objects, so tests drive the real functions (the `REQ-INV-004` lesson). The renderer only formats. No second margin formula: row margin and markup come from one helper used by the table, the expanded view, the CSV and the reconciliation.

**Classification, first match wins (this is the single authoritative order):**
1. `lineType` is `'pass-through'` → **Pass-through** bucket. `'charge'` → **Charges**. Any value other than missing, `'product'`, `'pass-through'`, `'charge'` → **Other line types**. These three ignore quantity and cost entirely.
2. (Product) coerced `qty` or `up` is ±Infinity → **Unreadable**: revenue **and cost are shown as 0 (not computed)**, the invoice is listed and exempt from both ties (an `Infinity` `up` with `qty` 0 would give NaN revenue; it is also Unreadable).
3. (Product) coerced `qty ≤ 0` → **Returns / zero-quantity**. Coerced `up` may be 0 (the line then has 0 revenue and is `n/a` per line).
4. (Product) no usable cost (REQ-RPT4-005, sub-reason a or c, including every line of a gate-failing invoice) → **No usable cost**.
5. (Product) resolved catalogue currency ≠ invoice currency (REQ-RPT4-004) → **Cost currency mismatch**.
6. Otherwise → **Product row**.
Precedence consequences are intentional and tested: a charge with `qty ≤ 0` stays a charge; a product with `qty ≤ 0` and a currency mismatch is a return; a zero-cost link on a mismatched currency is no-usable-cost. Cost in every bucket for the reconciliation is `cInv()`'s own per-line cost (live catalogue `+cost||0` when `lid` resolves, else `+unitCost||0`, 0 for every line of a gate-failing invoice), so cost reconciles bucket by bucket, including negative costs, pass-through lines (a pass-through line whose `lid` resolves is costed at the catalogue cost), **charge lines (the Charges bucket shows revenue and the cost `cInv()` counts for them, usually 0)**, and mismatch lines that `cInv()` counts but the margin maths excludes. The Unreadable bucket is the one exception: its cost is 0 (not computed), see step 2.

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
- **AC-2** A product line with no cost basis is excluded from margin, appears in the "No usable cost" count with its revenue, and the banner total matches.
- **AC-3** Pass-through and charge lines never enter a product row; the summary rows show them; the reconciliation ties to `Σ cInv().liT` for fully itemised invoices.
- **AC-4** Changing a catalogue item's cost after invoicing changes the row's cost used (live) and shows "cost on invoice" with the changed marker; for an itemised invoice with no positive stored `calc_cogs`, the P&L cost (`plInvCogs`) agrees (otherwise see AC-13).
- **AC-5** Two currencies present → rows are separate per currency, nothing is summed across them, the banner names both.
- **AC-6** Revenue 0 or cost 0 prints `n/a` for margin / markup, never `0`, `Infinity` or `NaN`.
- **AC-7** Filters (status, buyer, supplier, search, below-floor, no-basis, not-in-catalogue) each narrow the set; a Draft invoice is absent by default and present when selected.
- **AC-8** Floor flag uses `qteMinMargin()` (change `AS.minMarginPct`, the flag moves); an invalid stored value resolves to 10.
- **AC-9** CSV: starts with the BOM, a description beginning `=` is neutralised, filter state is reflected, both modes produce the rows on screen.
- **AC-10** Nothing is written: `DB` and storage are byte-identical before and after render, filter changes, expand and export.
- **AC-13 (cost rule, gate gaps 1-2)** For an itemised invoice that passes the gate, Σ cost over **every bucket** (using `cInv()`'s per-line cost, REQ-RPT4-011) equals `cInv().cogs` within 0.005; where no positive stored `calc_cogs` exists it also equals `plInvCogs()`. The bucket cost figures are shown in the reconciliation. For an itemised invoice with a stale stored `calc_cogs > 0` that differs, the invoice appears in the "P&L uses a stored cost" row with both figures and the difference. For an invoice with no resolvable `lid` and every `unitCost` undefined (gate fails), every product line is in **No usable cost** and contributes 0 cost, the report never shows the stored `calc_cogs` as item cost, and the invoice is in the "P&L cost differs" list when `plInvCogs()` is non-zero (it returns the stored value), and in cost-tie exemption list (i) when a positive stored `calc_cogs` exists. An invoice with an Infinity-`qty` line is in exemption list (ii) and `cInv().cogs` is not asserted. The "P&L cost differs" row compares `plInvCogs()` with the report's own Σ line cost (an itemised invoice with a stale stored `calc_cogs` > 0 is listed; one without is not).
- **AC-14 (gap 3)** A line linked to a catalogue record whose cost is 0 (or blank) is in **No usable cost** (sub-reason c), excluded from margin, with its revenue counted; `invLineHasCostBasis()` itself is unchanged (its own tests still pass).
- **AC-15 (gap 4)** A line linked to a **GBP**-costed catalogue item (`li.cur = 'GBP'`, a value both forms can produce) on a USD invoice is **Cost currency mismatch**: excluded from maths, counted, never converted; the same item on a GBP invoice is a Product row. A catalogue item with blank or null `cur` and a USD invoice is a Product row (Cloud refresh can produce null), and the same item on a **GBP** invoice is Cost currency mismatch (blank = USD); `'usd '` equals `'USD'`; a legacy `CNY` equals `RMB`. A mismatch fixture built with `currency` instead of `cur` does not fire (the field is `cur`).
- **AC-16 (gap 5)** With every `up` 0, a stored `calc_liTotal` and a positive stored `calc_grandTotal`, the invoice is listed under "stored total used by the app" and the reconciliation still ties for the rest; **without** a positive `calc_grandTotal` the same invoice is not listed and ties; a negative-`qty` line lands in Returns and the reconciliation ties within 0.005; `qty` 0 likewise; a non-numeric string `qty` coerces to 0 as in `cInv()`; an `Infinity` `up` goes to Unreadable and lists the invoice. The reconciliation is computed per currency (a two-currency fixture yields two independent ties).
- **AC-17 (gap 6)** The same `lid` twice on one invoice counts that invoice once in `Invoices`; a line with `up = 0` shows `n/a` and does not enter min/max; sorting with `n/a` cells puts them last in descending order, first in ascending; a dangling `lid` uses the line's own `unitCost` (cost used) or is in No usable cost when that is not > 0 (sub-reason a).
- **AC-18 (gap 6)** `lineType` missing = product; `'service'` (unrecognised) = "Other line types" row, never a product row, **also when its `qty ≤ 0`**; a `'charge'` or `'pass-through'` line with `qty ≤ 0` stays in its own bucket. **AC-18b (precedence)** each of: product `qty ≤ 0` + currency mismatch → Returns; zero-cost link + currency mismatch → No usable cost; Infinity `up` + `qty ≤ 0` → Unreadable; lands in exactly one bucket, and the bucket revenues sum to the invoice's `cInv().liT` in the standard case.
- **AC-19 (gap 7)** Default status filter is Sent, Partially Paid, Paid; Draft and Pro-forma appear only when selected; no `CN …` status and no `Cancelled` is offered, and a Cancelled invoice never appears; an invoice with a blank or unrecognised status appears only under "(other / blank)", with its count shown.
- **AC-20 (advisory A2)** With a date range set, an invoice with a malformed or missing `date` is excluded and counted as "unreadable date"; with the range cleared it is included and counted as "no readable date".
- **AC-21 (gap 8)** Both CSV modes use the `item-margin-` prefix and the `.gitignore` pattern matches both; the line-level export shows the buyer-name notice.
- **AC-11** An un-linked and a linked line with the same description are two rows; a dangling `lid` becomes an un-linked row, not a dropped one.
- **AC-12** HTML-significant characters in a description, supplier or buyer name are escaped in the table and the expanded view.

## 6. Decisions (D1-D5 answered 2026-12-22; D6 awaiting the operator)
| ID | Question | Recommendation |
|---|---|---|
| D1 | Default status filter: exclude Draft? | **Decided: yes**, exclude Draft and Cancelled; selectable. |
| D2 | Headline cost: live catalogue (matches P&L) or cost saved on the invoice? | **Decided: live**, with cost-on-invoice and a change marker shown. |
| D3 | Convert multi-currency to a display currency? | **Decided: not in v1; per-currency rows.** Historic-rate conversion is `REQ-FX-002`. |
| D4 | Group ad-hoc (un-linked) lines by description + supplier, or leave each as its own row? | **Decided: description + supplier**, labelled "not in catalogue". |
| D5 | Is a CSV of line-level detail (with buyer names) wanted, or item rows only? | **Decided: both.** |
| D6 | Also exclude **Pro-forma** from the default status filter? (gate gap 7; not covered by D1) | **Recommend yes**: default Sent, Partially Paid, Paid. **Awaiting the operator; must be confirmed before the SPEC.** Note: every demo invoice is Pro-forma, so the recommended default shows an empty report in demo mode; the report says "no invoices match the status filter; demo data is Pro-forma" when demo mode is on and the filtered set is empty. |

## 7. Known risks (stated up front)
- **Data quality will dominate the first look.** Earlier this year, 4 of 10 live invoices showed COGS 0 and two invoices had product lines saved with no cost. Expect the first run to show a "No usable cost" figure that is uncomfortably large; that is the report working, not failing. Do not tune the report to make it look better.
- **A small sample.** The business has few invoices; item rows will often be a single line. Min/max and the expanded view matter more than an average over n=1. Show `n` (lines) on every row so a 100% or 4% figure is not over-read.
- **Live-cost restatement** (REQ-RPT4-004) means a past period's report can change when a catalogue cost is edited. Disclosed on screen; D2 is the lever.
- **Scope creep risk.** This is a reporting screen over existing numbers. If the build starts needing new stored fields, an allocation rule or FX conversion, stop and return to the REQ.

## 8. Documentation and delivery (per CLAUDE.md)
Version bump (three strings, changelog, `AI_SYSTEM_PROMPT` section describing the report and its exclusions, so the assistant answers accurately), `docs/user-guide.md` section, `docs/version-history.md`, `docs/known-gaps.md` entries for anything disclosed above, `STACKD_CONTEXT.md` backlog row, `docs/requirements-tracker.md`, Notion tracker row (aggregate wording only), `.gitignore` export pattern, `CLAUDE.md` paragraph. Gate path: `requirements-gate` → SPEC → `spec-gate` → build → `build-gate` (security-gate lighter: read-only, export surface only).

## 9. v1 -> v2 change map (superseded by §10 for the rules below)
- Status and decision table: D1-D5 recorded as decided.
- REQ-RPT4-008: the open D3 note replaced by the decision and the pointer to `REQ-FX-002`; no change to v1 behaviour.
- No functional requirement changed. The report remains independent of `REQ-FX-002`, which is deliberately not a build dependency.

## 10. v2 -> v3 change map (requirements-gate round 1 on v2: FAIL, 8 gaps, 6 advisories)
- **Gap 1** (P&L uses a stored cost first): REQ-RPT4-004 rewritten, reconciliation row added, "reconciles with the P&L" claim withdrawn; AC-4 narrowed and AC-13 added.
- **Gap 2** (`cInv()` invoice-level gate): REQ-RPT4-004 mirrors the gate; reason (b) in REQ-RPT4-005.
- **Gap 3** (resolved link with cost 0): reason (c), deliberate divergence from `invLineHasCostBasis()`; AC-14.
- **Gap 4** (catalogue currency vs invoice currency): cost-currency-mismatch bucket; AC-15.
- **Gap 5** (reconciliation exception): `liT === 0` calc-fallback and `cInv()` not `iCalc()` stated; AC-16.
- **Gap 6** (testability): qty rules, per-line `n/a`, duplicate lines, dangling `lid`, `lineType` handling, sort order; AC-16/17/18.
- **Gap 7** (status vocabulary): real vocabulary named, Pro-forma decision D6; AC-19.
- **Gap 8** (CSV/GDPR): filenames and one covering `.gitignore` pattern, buyer-name notice; AC-21.
- **A1** FX reference fixed. **A2** `invInDateRange()` adopted, AC-20. **A5** margin computed directly, floor comparison named. **A3/A4/A6**: no change needed (confirmed correct).

## 11. v3 -> v4 change map (requirements-gate round 2 on v3: FAIL, B1-B4 and contradictions; all re-verified)
- **B1** wrong field: catalogue currency is `li.cur` (`index.html:9393`), not `currency` (that is the Cloud row builder, `index.html:9370`); AC-15 now pins it.
- **B2** normalisation: `rptCurNorm()` (trim, upper-case, CNY=RMB) specified; `rfqNormCurrency()` rejected with the reason; AC-15 uses GBP (reachable on both forms; the selects offer USD, GBP, EUR, BBD, NGN, GHS); ISO wording dropped.
- **B3** precedence: REQ-RPT4-011 defines a first-match order; reason (b) removed as a separate reason (it is a subset of (a)); AC-18b added.
- **B4** reconciliation: line revenue defined as `cInv()`'s own coercion; per-currency; tolerance 0.005; Infinity case; exact `calc_grandTotal` condition; AC-13 now sums cost over every bucket.
- **Contradictions**: Cancelled not offered; blank/unknown status choice; AC-20 only with a range set; D6 header; the quote-guard comparison claim reworded; gate wording over all `lineType`s and `null` `unitCost`.
- **Still open for the operator:** D6.

## 12. v4 -> v5 change map (requirements-gate round 3 on v4: FAIL graded CONDITIONAL PASS; wording and definition only)
- **B-1** "P&L differs" row compares `plInvCogs()` with the **report's own Σ line cost**, not `cInv().cogs`; cost tie moved into REQ-RPT4-006's normative text; gate-failing invoice with a stored cost is an explicit exemption; AC-13 made consistent.
- **B-2** Unreadable bucket: revenue and cost defined as 0 (not computed), invoice exempt from both ties and listed.
- **A1** "Two sub-reasons"; Unreadable named in the revenue tie; one label, "No usable cost", everywhere. **A2** Charges bucket shows cost. **A3** returns/unreadable not netted against item margin, stated. **A4** Cancelled matched exactly as the P&L does. **A5** demo-mode note with D6. **A6** blank/null `cur` on a GBP invoice is a mismatch, added to AC-15.
- No design change. D6 still open.
