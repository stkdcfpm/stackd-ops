# AI assistant roadmap and operator rulings (2026-12-04)

Status: planning record, not a REQ. Source: the operator's answers to the four decisions in `docs/REQ-AI-AGENT-001-v4.md` §8. Every item still needs its own REQ → SPEC → gates before any build.

## 1. Rulings recorded
- **D1 (model):** run an **eval** to decide (design in `docs/EVAL-AI-ASSISTANT-001.md`). **Sign-offs 2026-12-04:** inputs = ~30 cases, operator supplies ~10 real (redacted) questions; grading = deterministic script only, no LLM judge; run route = **the operator runs the script locally with their own key** and sends back the results file (no key shared in the session).
- **D2 ("much more"):** the items in §2, plus two earlier asks: (a) **trigger an e-mail from a status, with approval guardrails**; (b) **data-analysis function that checks buyer statement statuses**.
- **D3 (customer-facing documents in `open_document`):** **yes, with guardrails and approval workflows.** Design consequence: a customer quote document opens only through the existing customer dialog (`qteCustFromList`, acknowledgement gates, Sent prompt); nothing is sent, e-mailed or status-changed by the assistant.
- **D4 (contact e-mail/phone):** **case by case, where exposure risk is minimal.** Design rule adopted: contact details stay **out of the model path**. A tool may return `hasEmail: true`; an approved send step resolves the address in code at send time. Any exception must be listed per tool in a REQ with a risk note.

## 2. The "much more" items, classified (blunt)
| # | Ask | What it really is | Feasible now? | Risk | Where it belongs | Challenge |
|---|---|---|---|---|---|---|
| a | E-mail triggered by a status, with approval | Extend the existing automation webhooks (`SEC-GAP-025`) with more triggers and an approval gate | Yes, mechanically | **High**: buyer data and bank details already leave via Make.com → a personal Gmail with no processor agreement | after `SEC-GAP-025` is fixed (Workspace) | Do not add more e-mail triggers on top of an open compliance gap |
| b | Check buyer statement statuses | Code-computed buyer position + status checks | Needs the balances work (X1 extraction; three "outstanding" definitions) | Medium (FPM figures) | REQ-AI-AGENT-002 / -003 | Highest-value item here: it is the balances/checks already planned |
| 1 | Proactive alerts (overdue, stale quotes, low stock) | A **non-AI** banner computed by code on open; no model needed | Overdue and stale quotes: yes. **Low stock: no** (the app has no stock/inventory data) | Low | -003 checks, surfaced as a dashboard banner | Do not spend model tokens on something code can compute for free |
| 2 | Bulk operations (10 invoices from CSV, batch terms change) | The **Import Data tab already imports invoices from CSV**; a batch edit is a new, high-risk write path | CSV: exists. Batch edit: new | **High** (breaks P2 "no bulk writes") | separate REQ with preview + per-batch approval + undo | Likely not needed at your volume (about 10 invoices) |
| 3 | Smart recommendations (supplier by landed cost, low-markup flag) | Code-computed comparisons plus labelled advice | Data exists (PO costs, line-item history, `qteCustWarnings`) | Medium | -004 insight | Useful once there are enough quotes/POs per item to compare |
| 4 | E-mail integration (invoice/PO details from supplier e-mails) | Generalise the RFQ e-mail parser: paste text → proposal → review → form | Yes (same pattern as `REQ-AI-GAP-011/013`) | Medium (e-mail content to the API; `AI-GAP-016`) | its own REQ | Reuse the review-before-apply pattern; never auto-create |
| 5 | Predictive insights (cash flow, DSO, margin by product/buyer) | Deterministic projections from invoices + terms; margin by buyer exists in P&L helpers | Margin: yes. Cash flow/DSO trend: computable | Medium | -004 insight | With about 10 invoices a "forecast" is noise; do it when the history exists |
| 6 | Natural conversation, whole flow without clarifying questions | Multi-step plan: line item → quote → PO → invoice | **Not safe as stated**: the assistant must not guess identifiers or skip approvals | **High** | -005, as "plan then one approval per form" | Drop "without asking clarifying questions"; keep "one request, step-by-step pre-filled forms" |
| 7 | Multi-currency reconciliation | Match supplier payments to invoices across currencies | **Not safely**: supplier payments belong to POs, and FX uses current rates, not the rate on the day (`MTD-GAP-002`) | High (accounting) | later, after historic FX rates exist | Needs a design first; do not hand it to the model |

## 3. Suggested order (operator decides)
1. **REQ-AI-AGENT-001 Phase 1a** (in gate; recall tools, `update_order_line` safety fix, honest answers).
2. The **eval** (D1), baseline first on the existing tools, then again after Phase 1a.
3. **-003 checks + proactive banner** (non-AI) and **-002 balances / buyer statement status** (items b, 1, partly 5).
4. **-005 create hardening + `open_document`** (items 6, D3).
5. Everything else only when real use shows the need. Items a and 7 are blocked by open gaps.

## 4. Priority-drift note
Nine asks arrived at once against about 10 invoices and a handful of quotes, with the PDF/image import still untested on real quotes and `SEC-GAP-025` open. Items b and 1 pay off immediately; the rest should wait for evidence.

## 5. Twenty further asks (operator message, 2026-12-04), classified (blunt)
Recorded, not built. None is in Phase 1a (v2.9.114). The pattern: **eleven of the twenty are "checks" that code can compute for free** (an overdue/stale/duplicate/missing-document list), so they belong in one deterministic **checks engine (REQ-AI-AGENT-003)** that the model only *reads*, not in twenty separate AI features.
| # | Ask | Verdict | Where |
|---|---|---|---|
| 1 | Overdue by more than 30 days, who owes most | Code check; needs the single "outstanding" definition (X1) | -002/-003 |
| 2 | Import 12 line items from a CSV with costs and prices | **Already exists**: Import Data tab, Line Items CSV. Not an AI job | none |
| 3 | Best supplier by landed cost from the last five quotes | Deterministic comparison, advice labelled as advice; needs comparable lines | -004 |
| 4 | Extract the forwarder's final cost from an e-mail and update the invoice | Generalise the RFQ e-mail parser; **review form only, never auto-write**; invoices lock after Sent | own REQ |
| 5 | Cash-flow forecast; who pays late | Noise at about 10 invoices; build when history exists | -004, later |
| 6 | Create an invoice from one sentence | Works today as a pre-filled form; "without asking questions" stays dropped (identifiers are never guessed) | -005 |
| 7 | Reconcile an RMB payment to a GBP PO | **Blocked**: no historic FX (`MTD-GAP-002`); accounting | later |
| 8 | Active quotes older than 60 days, not converted | Code check, easy | -003 |
| 9 | Lowest-margin items and the invoices that used them | Lookup partly possible after Phase 1a (`get_line_items` margin, `get_invoice_lines`); ranking and "raise prices" are -004 | -004 |
| 10 | DG invoices with no shipment; shipments missing trade documents | Code check; the data exists (`dg`, `tradeDocs`) | -003 |
| 11 | Rank suppliers by on-time delivery, quality, price | **Not feasible**: no delivery-date data; credit notes are not a quality measure | no |
| 12 | Items not invoiced in 90 days; mark discontinued | Computable; there is no "discontinued" field, so no write | -003 (list only) |
| 13 | Top 10 buyers, average order value, "payment reliability score" | Revenue and AOV computable; the score is an invented metric, define it first | -004 |
| 14 | LCL vs FCL 20GP to Lagos | Quote engine has both rates; Lagos has no destination charges configured | -004 |
| 15 | Missing VAT rate, wrongly taxed exports | Code **flag**; "should be zero-rated" is a tax judgement, stays with the operator or compliance mode | -003 |
| 16 | Did a named quote become an invoice, and if not why | Link status computable (quote to PO to invoice); the "why" is unknowable | -003 |
| 17 | Past payment terms but not marked overdue | Code check | -003 |
| 18 | Duplicate invoices or POs | Code check (heuristic, false positives possible) | -003 |
| 19 | Quotes below target margin after an FX move | Re-price at today's rates; **there is no stored "target margin"**, so that setting comes first | -003/-004 |
| 20 | Pull carrier tracking and update the ETA | **Blocked**: no carrier API integration; a write path the design forbids | no |
Overlap with section 2: 1=1, 4=4, 5=5, 6=6, 7=7, 9=3. Blunt view: the real next deliverable is **-003 (checks engine + dashboard banner)**; if all 29 asks reach the model as free-form questions, accuracy depends on the model doing arithmetic, which this design refuses. Operator decides the order.
