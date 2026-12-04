# REQ-AI-AGENT-001: In-app AI assistant — Phase 1a: recall tools, safer `update_order_line`, honest answers

**Status:** v3 — DRAFT. Round 1 (v1) FAIL; round 2 (v2) CONDITIONAL PASS (Phase 1a nearly SPEC-ready, Phase 1b not). v3 **narrows this REQ to Phase 1a only**; balances, checks, insight and create/raise hardening move to their own later REQs (§9 carries every open finding forward so none is lost). Closes `AI-GAP-022` (shipments and the other recall tools), `AI-GAP-023`, `AI-GAP-024`.
**Type:** additive + one safety fix, `index.html` only, no Supabase migration, no new `DB`/`K` key, **no refactor of any screen** (the X1 extraction is NOT part of this REQ).
**Priority:** medium. Fixes the failures the operator actually hit ("list items from SHP-002", wrong tab location) and a real defect (`AI-GAP-024`).
**Supersedes** `docs/REQ-AI-AGENT-001-v2.md`'s phase list; `docs/PLAN-OPS-AGENT-V2.md` (managed agent) is not pursued.

## 1. Evidence
Six read tools exist (`AI_TOOLS`, `index.html:13969`; executor `_aiExecTool`, `index.html:14035`); the model is `claude-haiku-4-5-20251001`, `max_tokens` 1024 (`sendAIMsg`, `index.html:14151`); the tool loop is capped at 5 rounds; `_aiHistory` keeps only final text, never tool turns; action blocks run through `handleAIAction()` (`index.html:13854`). All nine `create_*` actions only open the real form pre-filled. `update_order_line` does not: it persists an unconfirmed proposal on one click, and its Confirm path assigns an unvalidated field name (`AI-GAP-024`, verified at `ordLogLineUpdate`/`ordConfirmLineUpdate`).

## 2. Principles
- **P1** Read in the page from `DB`; no new network path.
- **P2** No live record value changes without an operator Save/Confirm in the app; the assistant never deletes, bulk-changes, sends or e-mails. The one existing exception (`update_order_line`: an *unconfirmed* proposal appended to a line's audit log) is brought under R2.
- **P3** Figures come from existing calculators (`iCalc`, `cInv`, `cQte`, …), never model arithmetic; no tool silently adds different currencies (per-currency lines, or `toDisp` with the display currency labelled, as `get_kpis` does).
- **P4** Minimum data: names, references, statuses, dates, amounts. Never returned by any tool: bank details, e-mail/phone, `gdprBasis`, `forwarderEmail`, free-text notes, line-update notes, payment `reference`.
- **P5** Stored text is untrusted data. The envelope in R3 is a **mitigation**, not a control; the code controls are R2 validation, the operator click, and "`DB` unchanged until Save".
- **P6** Every tool, existing ones included, has a row cap and says "N more not shown".
- **P7** Exact lookup, real ids, honest not-found. **Ids are re-looked-up every turn; nothing is persisted.**

## 3. Requirements

### R1 — Recall tools (new, read-only)
`get_line_items`, `get_quotes`, `get_shipments`, `get_order_requests`, `get_contacts`, `get_invoice_lines`.
- **Fields (whitelists, asserted by test):** line items — num, desc, supplier name + id, uom, cost, price, currency, margin %, DG, HS; quotes — num, client, status, currency, line count, **live `cQte` total plus a `drift` flag when it differs from saved `calc_sellUSD`**; shipments — ref, status, origin/dest port, ETD/ETA, DG, linked invoices **resolved through `linkedInvIds`, falling back to `linkedInvs` when `linkedInvIds` is absent**, unresolved numbers listed, docs-checklist counts; order requests — num, stage, line count, RFQ response count per line; contacts — name, company, status only; invoice lines — desc, qty, unit price, supplier name.
- **Reference lookup (`ref`/`num` parameters), levels tried in order, stopping at the first that returns ≥1 match:** (1) exact, case-insensitive; (2) *tolerant*: split into an alphabetic prefix and digit groups, equal prefix and equal digit groups after stripping leading zeros (`SHP-002` = `SHP-0002`; `INV10031` has one group, no hyphen; multi-group refs such as `PO-DINV-0005-1` compare group by group); (3) substring. A bare number (`2`) matches only at level 3. **Collision rule:** several matches are all returned with "N matches"; the tool never picks one. Real ref formats: `SUP-####`, `LI-####`, `ORD-####` (4-digit), `INV#####`, shipment refs operator-typed free text (`SHP-001`, demo `DSHP-0001`), auto POs `PO-DINV-0005-1`.
**AC-R1:** per tool — field whitelist (a newly added record field is not exposed), cap + "N more not shown", the lookup table above (including the collision case and a hyphenless and a multi-group ref), not-found text, and `DB`/storage byte-identical before and after.

### R2 — `update_order_line` made safe (fixes `AI-GAP-024`)
- **Field whitelist** on both the handler and `ordConfirmLineUpdate`: `packingSpec`, `baseUom`, `baseQty`, `sourceCountry`, `qtyStatus`, `variantOption`; anything else is refused with a message.
- **Value validation per field:** `qtyStatus` ∈ {Unknown, Estimated, Confirmed}; `baseQty` a finite number or null; text fields strings ≤ 200 chars; objects/arrays refused.
- **Messages from the handler:** unknown `ordId`/`lineId`, refused field, refused value (the handler checks the line exists before calling `ordLogLineUpdate`, which only returns a bool).
- **Idempotence:** the action button disables after one click; an identical unconfirmed proposal (same line, field, new value) is not appended twice. The existing 200-entry cap (`ORD_LINE_UPDATES_CAP`) is unchanged and may evict old entries; this is disclosed in the user guide.
- **Label** reads "Record proposal on order line" (not "Review in … form").
**AC-R2:** table-driven: each refused field (`committedResponseId`, `id`, `lineUpdates`, `__proto__`, `constructor`) on handler and confirm path; each bad value; unknown ids; double click; mutation tests (whitelist removed on either path fails).

### R3 — Honest answers and loop behaviour
- **System prompt:** the real tab list (from the app's own navigation, all tabs), where the Invoices toolbar buttons are, every tool with one line on when to use it, and the corrected id rule. Compliance mode shares `AI_TOOLS`; its prompt gets the same tool list (descriptions suffice for tool use; the test covers both prompts).
- **Tool-result shaping seam:** the row cap and the untrusted-data envelope are applied in the `sendAIMsg` tool-result build, **not** inside `_aiExecTool`, so existing `_aiExecTool` tests keep their shapes. The one intentional exception is removing `reference` from `get_payments` (its test is migrated).
- **Messages:** loop cap reached (5 rounds) has its own message; a `max_tokens` stop is detected and, if the reply was cut inside an action marker, the operator is told the action was incomplete; an action block with unparseable JSON or no `payload` shows a message (today silent); an unknown or erroring tool returns an error text to the model, never a throw. Multi-lookup flows may reach the cap; the message says so.
- **Trace:** a line "Looked up: get_invoices, get_shipments" **generated by code from the tools that actually ran**, tool names only (no arguments), not added to `_aiHistory`.
- **Disclosure (AC-X4):** a one-line note in the AI panel (`#ov-ai`) and the welcome text that questions and tool-returned data are sent to the Anthropic API; asserted by test; covers Compliance mode.
**AC-R3:** every `AI_TOOLS` name appears in both prompts (source of truth: the `AI_TOOLS` array); cap/envelope applied at the seam (a test calls the build step); each message path; trace has no arguments and is absent from history; disclosure present.

### R4 — Model constants
`AI_CHAT_MODEL` and `AI_CHAT_MAX_TOKENS` become named constants (value raised so action blocks are not cut); behaviour unchanged otherwise. Moving to a stronger model is **not** part of this REQ (D1; it changes cost and the `AI-GAP-016` position, and `temperature`/`prompt-caching` header validity must be re-checked for any new model — unverified).

### R5 — Documentation
`AI_SYSTEM_PROMPT` and `AI_COMPLIANCE_PROMPT`, `docs/user-guide.md`, changelog, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (close `AI-GAP-022` for the shipped tools, `023`, `024`), tracker, Notion.

## 4. Test plan
Synthetic fixtures only (public repo). Tests drive the real `_aiExecTool`, `handleAIAction`, the tool-result shaping step and the loop messages. **AC-X5 (injection), restated to what code can enforce:** a model reply whose action marker is built from stored data still passes R2 validation (field/value/id), still requires the operator's button click, and leaves `DB` unchanged until the form's Save/Confirm. Mutation tests: a tool exposing a non-whitelisted field; a missing cap; a write inside a read tool; either `update_order_line` path accepting a non-whitelisted field; the trace including arguments; a tool missing from a prompt.

## 5. GDPR / FPM
**GDPR:** more business data per question goes to the Anthropic API (names, shipments, quote totals); minimum-fields P4; `AI-GAP-016` governs; Compliance mode covered. **FPM:** quote totals are the live `cQte` figure with a drift flag; no new financial figure is computed by the model.

## 6. Out of scope for this REQ
Balances/positions (R2 of v2), checks, insight/advice, `create_*` hardening, `open_document`, the X1 extraction of statement/ageing/PO-balance/shipment-drift logic, a stronger model, web access, stored chat history, any write or status change, a managed agent.

## 7. Phases after this REQ (each gets its own REQ)
**REQ-AI-AGENT-002 — balances and positions (needs X1).** **-003 — checks.** **-004 — insight and advice (fixed topic list, eval gate).** **-005 — create hardening and `open_document`.** Order is the operator's call; "much more" stories (D2) are added only when named.

## 8. Decisions needed
D1 model/budget (not needed for this REQ). D2 the "much more" stories. D3 customer quote documents in -005 or later. D4 contact e-mail/phone (default no).

## 9. Findings carried forward to the later REQs (from gate round 2; all verified by the reviewer)
**For -002 (balances):** "outstanding" differs per screen — statement `totalOut` (all non-Paid/non-Cancelled incl. Draft and Pro-forma), ageing (Sent + Partially Paid, `bal>0`), `get_kpis` (Sent + Partially Paid + Pro-forma, `toDisp`) — the REQ must name one reference screen and status set; credit rule differs between `cInv` (`credit_note` type, `linkedInvId` or `linkedInvNum`) and the statement (`isCnRec`, includes `goodwill_credit`, `linkedInvNum` only); `iCalc` takes `grand` from stored `calc_grandTotal` but `bal` from live `cInv` and floors at 0 (overpayment hidden); overdue must restrict to Sent + Partially Paid with the ageing report's day arithmetic, and `parsePtDays` takes the first digit run ("50% deposit, balance 30 days" gives 50); buyer key is exact `inv.buyer` name, not `buyerId`; supplier position and "open PO" are undefined (`get_kpis` excludes `'Completed'`, which is not a PO status, so Settled POs leak in; `get_pos` floors at 0, `prevPODoc` does not); "last payment" must say which payment `type`s count; **X1 must inject "today"** and name every duplicated copy (`prevStmtPdf`, `exportAgingCSV`) with goldens captured from the unmodified screens' `innerHTML`.
**For -003 (checks):** state that `nm:` does not fire for pass-through lines; Draft-quote age measured from `q.dt`; CNY vs RMB in rule 7 (`RFQ_CUR_OPTIONS` has RMB, the supplier form CNY); the shipment-drift rule needs the X1 extraction and its own golden.
**For -004 (insight):** the eval needs a defined grader (human or script), set size and owner; the literal prefix is not code-enforceable (the AC tests the prompt only).
**For -005 (create/open):** option lists are static HTML in several forms and the harness `mockEl` has no `options`, so validation needs a code-level source or a stub; ports are free text with a datalist whose value is `name (code)`, so the match rule and the unlisted-port decision must be explicit; silent numeric coercion (`+li.qty||1`, `+li.cost||0`, `+li.price||0`) and the `create_contact/supplier/buyer/credit_note` branches are not covered; `open_document` for a quote is `qteCustFromList` (a dialog; the pop-up happens at its Generate click, so the user-gesture note applies to invoice/PO/credit note only), and a new `actionLabels` entry is needed.

## 10. Gate process
`node scripts/check-req-citations.js docs/REQ-AI-AGENT-001-v3.md` → requirements-gate confirmatory round → SPEC → spec-gate → build → build-gate + security-gate.

## 11. Disposition of gate round 2 (v2: CONDITIONAL PASS)
B1-a value validation, B1-b idempotence/cap, B1-c P2 wording, B1-d message source → R2. B2 (a–g, X1) → **deferred with the balances work to REQ-AI-AGENT-002 (§9)**; not claimed closed here. B3 amber items → §9 (-003). B4 amber (cap vs re-lookup) → R3 message. B5 amber (grader, trace, errors) → R3 trace/errors; grader → §9 (-004). Lookup normalisation (blocking for 1a) → R1 table. AC-X5 tautology → restated (§4). Envelope shape change → R3 seam. R5a gaps → §9 (-005). Compliance coverage → R3. Disclosure element → R3. `linkedInvIds` fallback → R1.
