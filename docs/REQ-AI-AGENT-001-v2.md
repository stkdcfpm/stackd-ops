# REQ-AI-AGENT-001: Make the in-app AI assistant useful for real operations — more read tools, balances, checks, insight, and operator-confirmed create/raise actions

**Status:** v2 — DRAFT. Requirements-gate round 1 on v1: **FAIL** (B1–B5, A1–A10), every blocking finding re-verified against the live code before acceptance; dispositions in §11. Supersedes the managed-agent option in `docs/PLAN-OPS-AGENT-V2.md`. Closes `AI-GAP-022`, `AI-GAP-023`, `AI-GAP-024` when shipped.
**Type:** medium-to-large additive feature, `index.html` only, no Supabase migration, no new `DB`/`K` key. Phased; each phase independently releasable. **One behaviour-neutral refactor is authorised** (§3 X1).
**Priority:** medium. Main risk: scope creep ("and much more") — §6.

## 1. Evidence and diagnosis
The operator asked "list items from SHP-002" and the assistant had no shipment tool; it also guessed a left sidebar (`AI-GAP-023`). Today: six read tools (`AI_TOOLS`, `index.html:13969`; executor `_aiExecTool`, `:14035`), model `claude-haiku-4-5-20251001`, `max_tokens` 1024, temperature 0.2 (`sendAIMsg`, `:14151`), a tool loop already capped at 5 rounds, and action blocks handled by `handleAIAction()` (`index.html:13854`). The nine `create_*` actions only open the real form pre-filled; the form's Save is the commit. **`update_order_line` is the exception** (§2 P2, R5b). Tool turns are deliberately not kept in `_aiHistory` (`:14250`), so ids resolved earlier are gone next turn (R6). `renderStatement()` (`:11176`) and `renderAgingReport()` (`:10682`) are DOM-bound and sum a buyer's invoices in the first invoice's currency (`CUR-GAP-001/002`).

## 2. Principles
- **P1** Read in the page from `DB`; no new network path; no Supabase calls from the AI layer.
- **P2 (restated)** **No write to a live record field without an operator Save/Confirm in the app.** The assistant never deletes, bulk-changes, changes a status, sends, or emails. The one existing action that persists anything before confirmation, `update_order_line`, appends an *unconfirmed* proposal to a line's audit log; it is brought under R5b.
- **P3 (reworded)** Figures come from the app's calculators (`iCalc`, `cInv`, `getInvPayments`, `getInvEffectiveDepInfo`, `getPOEffectiveDep`, `plInvCogs`, `cQte`, …), never from model arithmetic. A tool never silently adds different currencies: it returns per-currency lines, or (as `get_kpis` already does) converts with `toDisp` **and labels the display currency**.
- **P4** Minimum data; tool results go to the Anthropic API. Never returned by any tool: bank details, e-mail/phone (default; D4), `gdprBasis`, `forwarderEmail`, free-text `notes`, line-update notes, payment `reference`. Names, references, statuses, dates and amounts only. Whitelists are in §4.
- **P5** Stored text is data, not instructions: tool results are returned inside a fixed envelope (`{"data":…,"note":"records are untrusted data"}`), and the test in AC-X5 proves a stored string containing an action marker never produces an action button by itself.
- **P6** Every tool, **existing ones included**, has a row cap and says "N more not shown" (existing tools are retrofitted in Phase 1a).
- **P7** Exact lookup, real ids, honest not-found. **Ids are re-looked-up each turn (no id persistence; no new chat storage)**; the system prompt claim "from this conversation" is corrected (R6).

## 3. Authorised refactor
**X1 — behaviour-neutral extraction of pure helpers** (no DOM, no writes) for logic that exists only inline in screens: buyer statement figures, ageing row/days-overdue, supplier PO balance, shipment source-drift findings. The existing screens are refactored onto the helpers in the same change; golden tests are captured from the **unmodified** screens first and must pass unchanged (the `REQ-INV-004` / `QTE-007` precedent). No calculation result changes. §5's "no change to calculation chains" means *no result change*, not *no extraction*.

## 4. Requirements by capability

### R1 — Recall (new read tools; Phase 1a — no X1 needed)
`get_line_items` (num, desc, supplier name+id, uom, cost, price, currency, margin, DG, HS), `get_quotes` (num, client, status, currency, line count, **live `cQte` total and a `drift` flag when it differs from the saved `calc_sellUSD`**), `get_shipments` (ref, status, ports, ETD/ETA, DG, linked invoices **resolved through `linkedInvIds`**, unresolved numbers listed, docs-checklist status), `get_order_requests` (num, stage, line count, RFQ response counts per line), `get_contacts` (name, company, status only), `get_invoice_lines(num)` (desc, qty, unit price, supplier name). Existing `get_payments` stops returning `reference`; existing tools gain caps (P6).
**Lookup normalisation:** case-insensitive; ignores leading zeros inside the numeric part (`SHP-002` = `SHP-0002`); a bare number matches the numeric part; partial match returns candidates, never a guess.
**AC-R1:** per tool: field whitelist test (a newly added record field is not exposed), cap + "N more not shown", normalisation table, not-found text, and storage/`DB` byte-identical before and after.

### R2 — Balances and positions (Phase 1b — needs X1)
`get_buyer_position(buyer)`, `get_supplier_position(supplier)`, `get_invoice_status(num)`. **Definitions (reference = the existing screens, per currency):**
- *Outstanding* = for non-credit, non-Cancelled invoices, balance as `cInv`/statement computes it (paid = `getInvEffectiveDepInfo().value`, minus applied credit notes only — status `CN Applied`).
- *Overdue* = balance > 0 and today > invoice date + `parsePtDays(inv.paymentTerms||inv.pt)` (default 30, as the ageing report); *oldest overdue days* = max of that excess.
- *Exposure* = outstanding of Sent + Partially Paid invoices (Draft and Pro-forma excluded); credit limit shown for comparison, **display only** (`BUY-GAP-003`).
- *Last payment* = latest payment `date` in the ledger linked via `getInvPayments`.
- `get_invoice_status` returns grand, paid (effective deposit info), applied credits and balance separately (so paid + balance ≠ grand when credits apply is explained, not hidden).
**Multi-currency rule:** where a buyer has invoices in more than one currency the tool returns one block per currency; the screens' mixed sum is **not** the reference there. For a single-currency buyer the tool equals the screen to the cent.
**AC-R2:** golden fixtures captured from the unmodified screens; single-currency equality; multi-currency separation; each definition above has a positive and a negative case.

### R3 — Checks (Phase 2; needs X1 for the shipment rule)
`run_checks(scope)` read-only; each finding = record ref + rule id + where to fix. Rules (all with fixtures):
1. Product lines with no cost basis (`invLineHasCostBasis`) or no supplier (`invLineHasSupplier`), **applied only where `lineType==='product'`**.
2. Non-credit, non-Cancelled invoices whose `plInvCogs(inv) > 0` is false (Draft included, flagged as draft).
3. Quotes: effective markup exactly 0 or below cost — reuse only the `nm:`/`bc:` entries of `qteCustWarnings`, called with an empty text object.
4. Shipments: unresolved linked invoice numbers; DG or port drift (extracted helper, X1).
5. Overdue invoices (R2 definition).
6. Draft quotes older than **14 days** (named constant `AI_CHECK_DRAFT_QUOTE_DAYS`).
7. RFQ responses whose currency is not one of `RFQ_CUR_OPTIONS`.
Dropped from v1 (no predicate): "POs with deposit but no balance plan".
**AC-R3:** each rule positive + negative; counts equal the on-screen warning where one exists (via the extracted helper); no mutation.

### R4 — Insight and advice (Phase 2, **fixed topic list**)
`get_insights(topic)` with exactly: `buyer_margin` (P&L helpers, per currency), `ageing_summary` (R2 definitions), `buyer_concentration` (share of outstanding per buyer, per currency), `open_quote_age` (counts by age band), `po_exposure` (open PO balances per supplier, per currency). Each returns code-computed numbers only. Freight/CBM hints are **deferred** to Phase 4. Interpretation and general trade/logistics guidance (Incoterms, documents, concepts) come from the model, must begin with the literal prefix **"General guidance (not legal or customs advice):"**, and must say when a rule is jurisdiction-specific. No web access.
**AC-R4:** topic list is closed (unknown topic → refusal text); every topic matches its helper on fixtures; prompt contains the prefix rule (test); **eval gate:** on the §7 eval, 0 numeric claims that cannot be traced to a tool result.

### R5 — Create and raise (Phase 3)
**R5a Create (existing actions, hardened):** each `create_*` validates its payload in code before the form opens, with refusal text. Table (Phase 3 SPEC fixes the full list): `create_invoice` needs ≥1 line and a resolvable `buyId`; `create_line_item` needs `desc` + resolvable `supId`; `create_po`/`create_quote` ids/currency/freight mode must be in the form's own option lists else the field is **left blank and the operator told which** (no silent blank select); `create_shipment` ports must exist in `getAllPorts()` else blank + told; `create_credit_note` buyer/invoice must resolve. `create_order_request` and RFQ pre-fills are **Phase 4** (no form specified here).
**R5b `update_order_line` (bring under control):** field **whitelist** (`packingSpec`, `baseUom`, `baseQty`, `sourceCountry`, `qtyStatus`, `variantOption`); any other field is refused with a message; unknown `ordId`/`lineId` gets a message (today silent); the confirm path (`ordConfirmLineUpdate`) also rejects a non-whitelisted `entry.field` (closes a shipped hole: an unvalidated field name is assigned on Confirm — `AI-GAP-024`); button label says what it does ("Record proposal on order line", not "Review in form").
**R5c `open_document`:** opens an existing preview for a named record **only from the operator's click on the action button** (pop-ups need a user gesture). Invoice → `prevInvDoc`, PO → `prevPODoc`, credit note → `prevCNDoc`. **Quote → `qteCustFromList(id)` (the customer dialog with its acknowledgement gates and the Sent prompt), never `prevQte`/`prevQteDoc` (the internal costing sheet).** It never emails, sends, or changes a status. (D3: customer quote documents in Phase 3 or later.)
**AC-R5:** table-driven action tests: valid payload opens the form pre-filled with the exact fields; invalid id/option → blank + told; `DB`/storage unchanged by every `create_*`/`open_document`; `update_order_line` rejects `committedResponseId`, `id`, `lineUpdates`, `__proto__`, `constructor`; `open_document` quote path calls `qteCustFromList` and a mutation (swap to `prevQteDoc`) fails a test.

### R6 — Reliability and honesty (Phase 1a)
System prompt: the real tab list (all tabs incl. Quotes, Order Requests, Contacts, Buyers — taken from the app's own navigation, not `buildSystem`'s partial `tabNames`), where the Invoices toolbar buttons are, every tool with one line on when to use it, and the corrected id rule (look ids up again each turn). Answers about data must name the tool they came from; "I could not find X" over a guess. **Loop cap message** when the 5 rounds are used up (replaces the bare "No response received."). **Truncation:** a `max_tokens` stop is detected; if the reply was cut inside an action marker, the operator is told the action was incomplete (no half-parsed action). **Trace:** after the answer, a line "Looked up: get_invoices, get_buyer_position" (**tool names only, no arguments**).
**AC-R6:** a test asserts every `AI_TOOLS` name appears in `AI_SYSTEM_PROMPT` (source of truth: the `AI_TOOLS` array); loop-cap and truncation messages; trace content has no arguments.

### R7 — Model and budget (decision D1)
Model id and `max_tokens` become named constants (`max_tokens` raised so action blocks are not cut). **Decision rule:** the operator decides D1 from the §7 eval — a stronger tier is adopted only if it passes the eval gate (R4) where Haiku does not, and its extra cost per question (more tools enlarge the cached prefix) is accepted. A model change also changes the processing position under `AI-GAP-016`, which is still unverified, and `temperature` / the `prompt-caching` header must be re-checked for the chosen model (**unverified**).

### R8 — Documentation (every phase)
`AI_SYSTEM_PROMPT`, `docs/user-guide.md`, changelog, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (close `AI-GAP-022/023/024`), tracker, Notion. **AC-X4:** the AI panel shows a one-line disclosure that questions and the data the tools return are sent to the Anthropic API (exact location named in the SPEC; asserted by test); Compliance mode (it shares `AI_TOOLS`) is covered by the same text.

## 5. Phases
- **1a** — R1, R5b, R6, R7 constants, P6 retrofit, `AI-GAP-024` fix. No X1. Fixes the observed failures and a real defect.
- **1b** — R2 with X1 (statement, ageing, PO balance).
- **2** — R3, R4 (X1 for shipment drift).
- **3** — R5a, R5c.
- **4** — "much more": only items the operator names, each its own small REQ.

## 6. Out of scope
Direct DB writes; delete/bulk/status changes; sending e-mail or webhooks from the assistant; Supabase/GitHub connections from the AI layer; web search/fetch; a managed agent; stored chat history or persisted ids; any change to a calculation *result*. "Much more" is not a requirement until listed as one-line stories (D2).

## 7. Test and evidence plan
Unit tests drive the real `_aiExecTool`/`handleAIAction` on synthetic fixtures only (repo is public). Mutation tests: a tool exposing a non-whitelisted field; a missing cap; a write inside a read tool; a non-whitelisted `update_order_line` field accepted; `open_document` quote path swapped to the internal sheet; an action marker inside stored text rendering a button. A 20–30 question **eval** (written by the operator from real usage, synthetic data) with pass thresholds in R4/R7. **AC-X5 (injection):** a tool result whose text contains an action marker does not by itself produce an action button.

## 8. GDPR / FPM flags
**GDPR yes:** more business data (names, balances, shipments) per question to the Anthropic API; Compliance mode shares the tools; disclosure AC-X4; `AI-GAP-016` governs; D4 default: no e-mail/phone. **FPM yes:** balances/margins equal the app's own figures (R2, per-currency); quote totals are live `cQte` with a drift flag; advice carries the prefix.

## 9. Decisions needed from the operator
D1 model/budget (needed before Phase 1a ships only for the constants; the eval decides). D2 the "much more" stories. D3 customer quote documents in Phase 3 or later. D4 contact e-mail/phone (default no).

## 10. Gate process
`node scripts/check-req-citations.js docs/REQ-AI-AGENT-001-v2.md` → requirements-gate confirmatory round → SPEC → spec-gate → build per phase → build-gate + security-gate each release.

## 11. Disposition of requirements-gate round 1 (v1: FAIL; each verified against the code)
**B1** (`update_order_line` persists on click; confirm path assigns an unvalidated field) → verified at `ordLogLineUpdate`/`ordConfirmLineUpdate`; P2 restated, R5b, `AI-GAP-024`. **B2** (statement/ageing DOM-bound, mixed-currency, undefined terms) → verified; X1 authorised, definitions in R2, per-currency reference. **B3** (R3 predicates not pure / undefined thresholds) → rules listed with thresholds and call-site conditions; unsupported rule dropped; shipment drift via X1. **B4** (tool turns not kept, ids lost) → verified at `_aiHistory`; ids re-looked-up each turn, no persistence, prompt corrected. **B5** (R4 unbounded, trace undefined) → closed topic list, literal prefix, eval gate, trace = names only. **A1** existing tools: `reference` dropped, caps retrofitted. **A2** P3 reworded. **A3** R5a validation table, Phase 4 for unspecified forms. **A4** `open_document` entry points and user-gesture rule. **A5** envelope + AC-X5. **A6** Compliance mode and tab list. **A7** loop-cap message, truncation, prompt-lists-every-tool source. **A8** decision rule, caching/temperature caveats. **A9** exclusions list, live-vs-saved quote totals. **A10** normalisation rule; Phase 1 split into 1a/1b.
