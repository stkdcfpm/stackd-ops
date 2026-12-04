# REQ-AI-AGENT-001: Make the in-app AI assistant useful for real operations — more read tools, checks, insight, and operator-confirmed create/raise actions

**Status:** v1 — DRAFT, requirements-gate not yet run. Supersedes the managed-agent option in `docs/PLAN-OPS-AGENT-V2.md` (the operator chose to improve the existing assistant instead). Closes `AI-GAP-022` and `AI-GAP-023` when shipped.
**Type:** Medium-to-large additive feature, `index.html` only, no Supabase migration, no new `DB`/`K` key. Delivered in phases, each independently releasable.
**Priority:** medium. Risk to manage: scope creep ("and much more") — see §5.

## 1. Evidence and diagnosis
Found by use: the operator asked the assistant to "list items from SHP-002" and it replied it has no shipment tool; it also guessed that the tabs are on a left sidebar (`AI-GAP-023`). Today (`index.html:13969`, `:14035`) the assistant has **six read tools** (`get_invoices`, `get_payments`, `get_kpis`, `get_pos`, `get_suppliers`, `get_buyers`), calls the model `claude-haiku-4-5-20251001` with `max_tokens` 1024 and temperature 0.2 (`index.html:14199`), and can emit **action blocks** handled by `handleAIAction()` (`index.html:13854`). Every create action (`create_po`, `create_quote`, `create_shipment`, `create_contact`, `create_supplier`, `create_buyer`, `create_invoice`, `create_line_item`, `create_credit_note`) only **opens the real form pre-filled**; nothing is written until the operator reviews and clicks Save. That is the right safety model and this REQ keeps it. Most of what the operator asked for ("create line items, quotes") therefore already exists as actions; what is missing is **data to reason over, checks, insight, and reliability**.

## 2. Principles (apply to every requirement)
- **P1 Read in the page, from `DB`.** Tools run in the browser against the live merged data; no new network path, no Supabase calls from the AI layer.
- **P2 No direct writes.** The assistant never changes a record. It proposes; the operator confirms in the existing form. No delete/bulk/status-change action is added.
- **P3 Compute in code, not in the model.** Balances, totals, ageing, margins and checks come from the existing calculators (`iCalc`, `cInv`, `cQte`, `invHasDG`, `getInvPayments`, `plInvCogs`, validators); the model only explains. It must not sum mixed currencies (`CUR-GAP-001/002`).
- **P4 Minimum data.** Tool results go to the Anthropic API. Return only needed fields; never bank details, free-text notes carrying contact data, or more buyer/supplier personal data than the answer needs (`AI-GAP-022` guardrail 2; `AI-GAP-016`).
- **P5 Stored text is data, not instructions.** Results are wrapped as untrusted; an injection fixture test is required (`AI-GAP-022` guardrail 3).
- **P6 Bounded output.** Every tool has a row cap and states "N more not shown".
- **P7 Exact lookup, real ids, honest not-found.** Resolve by reference tolerantly (`SHP-002` / `SHP-0002`); never guess; return ids so a follow-up action can use them.

## 3. Requirements by capability

### R1 — Recall (new read tools; Phase 1)
`get_line_items` (catalogue: num, desc, supplier name+id, uom, cost, price, currency, margin, DG, HS), `get_quotes` (num, client, status, currency, totals from `cQte`, line summary), `get_shipments` (ref, status, ports, ETD/ETA, DG, linked invoices **resolved through `linkedInvIds`**, unresolved numbers reported, docs checklist status), `get_order_requests` (num, stage, lines, RFQ response counts), `get_contacts` (minimal: name, company, status; no email/phone by default), `get_invoice_lines` (lines of one named invoice: desc, qty, unit price, supplier). Existing `get_invoices`/`get_pos` gain `lines` on request only.
**AC-R1:** for each tool a test asserts the field whitelist (a new record field is not exposed by accident), the row cap and "N more not shown", reference-tolerant lookup, not-found text, and that no write occurs (`DB` and storage byte-identical).

### R2 — Balance and position enquiries (Phase 1)
`get_buyer_position(buyer)`: outstanding, overdue, oldest overdue days, credit limit vs exposure (display only, `BUY-GAP-003`), last payment, open credit notes — from the existing statement/ageing logic, per currency, never summed across currencies. `get_supplier_position(supplier)`: open PO balance, deposits paid, last payment. `get_invoice_status(num)`: grand total, paid, balance, status, linked shipment/PO.
**AC-R2:** values equal the UI's (a test compares each tool value to the corresponding screen function for the same fixture); mixed-currency fixtures return separate lines, never a combined number.

### R3 — Checks (Phase 2)
`run_checks(scope)`: read-only data-quality and risk checks returning findings with ids, each from existing predicates: product lines with no cost basis / no supplier (`invLineHasCostBasis`, `invLineHasSupplier`), invoices at zero cost (`plInvCogs`), quotes with no margin / below cost (`qteCustWarnings` logic), shipments with unresolved linked invoices or drifted DG/port (`renderShpSourceDriftWarn` logic), overdue invoices, POs with deposit but no balance plan, Draft quotes older than N days, blank or non-option currency on RFQ responses. Each finding names the record, the rule, and where to fix it.
**AC-R3:** each rule has a positive and a negative fixture; the tool never mutates; counts match the on-screen warnings where a screen warning exists.

### R4 — Insight and advice (Phase 2, prompt + tools)
`get_insights(topic)` returns **code-computed** facts (margin by buyer/month from the P&L helpers, concentration by buyer/supplier, ageing buckets, slow-moving open quotes, freight/CBM utilisation hints). The assistant adds interpretation and trade/logistics guidance (Incoterms, documents, general customs concepts) from its own knowledge, **labelled as general guidance, dated, not legal/customs advice**, and says when a rule depends on jurisdiction and must be verified with a broker. No web access is added in this REQ.
**AC-R4:** a prompt-coverage test pins the labelling rules; numbers in answers must originate from a tool result (spot-checked in the eval, §6).

### R5 — Create and raise (Phase 3)
- **Create** (existing actions, hardened): every `create_*` payload is validated before the form opens (required fields, ids resolved from `DB`, never invented; unknown ids → ask the operator); add `create_order_request` and `create_rfq_response`-style pre-fills only where a form exists. Quotes created through `create_quote` open the editor pre-filled; **markup/pass-through safety rules (`QTE-007/008`) still apply at save**.
- **Raise documents** = a new `open_document` action that **opens the existing preview** (invoice, PO, credit note, customer quote) for a named record so the operator can print/save; it never emails, sends, or changes status. Customer quote documents keep their pre-send dialog and the Sent prompt (`REQ-QTE-009`).
- **"Draft for approval" model:** the assistant states exactly what it is about to open and why (one line); the operator's click on Save is the only commit.
**AC-R5:** table-driven tests per action: valid payload opens the form pre-filled; missing/invalid ids refuse with a plain message; **no action writes `DB`**; `open_document` for a missing record says so; no status or send side effect.

### R6 — Reliability and honesty (Phase 1, cross-cutting)
- The system prompt states where things are (top navigation bar; Invoices toolbar buttons) and lists the tools, with one line on when to use each (`AI-GAP-023`).
- Answers about data must cite the tool they came from; "I could not find X" is preferred to a guess; the assistant must not claim a capability it lacks.
- The tool loop (`sendAIMsg`) gets a bounded number of tool rounds and a visible "looked up: …" trace of which tools ran (so the operator can see the source).
**AC-R6:** loop cap test; trace rendering test; prompt-lists-every-tool test (a new tool without a prompt entry fails).

### R7 — Model and budget (decision, Phase 1)
Insight and multi-tool reasoning on `claude-haiku-4-5` with `max_tokens` 1024 will be thin. **Decision D1** (operator): keep Haiku (cheapest, weakest), or move chat to a stronger tier at higher cost. The REQ requires only that the model ID and `max_tokens` become named constants and that a small eval (§6) decides.

### R8 — Documentation (every phase)
`AI_SYSTEM_PROMPT`, `docs/user-guide.md`, in-app changelog, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (close `AI-GAP-022/023`), tracker, Notion mirror.

## 4. Phases
1. **Phase 1 — Recall + balances + honesty (R1, R2, R6, R7):** highest value, lowest risk, fixes the observed failures. Ship first.
2. **Phase 2 — Checks + insight (R3, R4).**
3. **Phase 3 — Create/raise hardening and `open_document` (R5).**
4. **Phase 4 — "much more":** only items the operator names (§5), each as its own small REQ.

## 5. Out of scope (deliberate)
Direct database writes; deleting or bulk-changing anything; changing statuses; sending email/webhooks from the assistant; Supabase or GitHub connections from the AI layer; web search/fetch; a managed agent (`PLAN-OPS-AGENT-V2.md`); new storage of chat history; any change to calculation chains. **"Much more" is not a requirement until it is listed** — each extra capability needs a named user story, and I will challenge additions that do not move a real deal.

## 6. Test and evidence plan
Unit tests drive the real `_aiExecTool` and `handleAIAction` on synthetic fixtures (no real names/figures; repo is public). Mutation tests: a tool exposing a non-whitelisted field; a missing row cap; a write inside a read tool; an action that skips id validation. A small **eval** (20–30 operator questions with expected tool and expected values, written from the operator's real usage, synthetic data) decides the model question D1; accuracy on real data is not claimed until the operator runs real questions.

## 7. GDPR / FPM-domain flags
**GDPR: yes** — more business data (buyer/supplier names, balances) is sent to the Anthropic API per question; minimum-fields rule P4, no contact details by default, disclosure text in the AI panel and user guide, `AI-GAP-016` stays the governing note. **FPM: yes** — answers about balances and margins must equal the app's own figures (AC-R2), never model arithmetic; advice is labelled general guidance.

## 8. Decisions needed from the operator
D1 model/budget (R7). D2 which "much more" items, as one-line stories (§5). D3 whether `open_document` should include customer-facing quote documents in Phase 3 or start with internal documents only. D4 whether contact details (email/phone) may ever be returned by a tool (default no).

## 9. Gate process
`node scripts/check-req-citations.js docs/REQ-AI-AGENT-001-v1.md` → requirements-gate (repeat until clean PASS) → SPEC → spec-gate → build per phase → build-gate + security-gate each release.
