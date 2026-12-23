# REQ-RBAC-001: Per-user override permissions, limits and approvals (v3.0.0)

**Status:** v1 — DRAFT, **forward-looking; not for build until the v3.0.0 prerequisites exist** (authenticated users and a server that can enforce). Not yet gated. Written 2026-12-19 at the operator's request, alongside `REQ-QTE-010` (the quote margin guard), so that the single-operator override pattern shipped now is designed to be replaced, not rewritten.
**Type:** security/permissions feature. Touches identity, every override gate, the audit trail, and server-side enforcement. **Will need** `schema-migration-reviewer`, `security-gate` and a GDPR assessment; it cannot be reviewed meaningfully before the v3.0.0 architecture is chosen.
**Roadmap anchor:** `STACKD_CONTEXT.md` states the v3.0.0 target as "Supabase backend, multi-tenancy, MFA, RBAC, server-side API proxy", with a freelance data-architect engagement as a prerequisite; `SEC-GAP-004` records that invoice locking is a client-side UX control only, "v3.0.0 for a real control". This REQ is the **override slice** of that RBAC item, not the whole of it.

---

## 1. Problem

Today every "override" in Stackd Ops is a **deliberate-action gate**: the operator types `CONFIRM` and/or a reason, and the action proceeds. That is the right design for one operator and the wrong one for several:

- **Nobody is identified.** The audit actor is a literal string (`'operator'` on 21 `logEv` calls, `'user'` on 9, `'system'` on 1; `logEv()`, `index.html:5423`). `Approved By` on a quote is free text, not an identity.
- **Nobody is authorised.** The panel headed *"Owner-only overrides"* (Unlock Invoice for Correction, Merge Buyer) is owner-only in its label, not in fact — anyone who can open the app can use it. The margin floor, FX rates, bank details and webhook URLs in Settings can be changed by anyone.
- **Nobody checks the checker.** A typed reason is a speed bump, not an approval: there is no second person and no limit on how far an operator can sell below the floor (`REQ-QTE-010` states this limitation plainly).
- **Client-side checks are not controls.** Everything above runs in the browser against `localStorage`/Cloud Data; a user with devtools can skip it (`SEC-GAP-004`).

## 2. Today's override inventory (verified against `index.html` on `main`, v2.9.127) — the scope this REQ must cover

| # | Override | Current gate | Where | Intended v3.0 treatment |
|---|---|---|---|---|
| 1 | Unlock a locked invoice (Sent / Partially Paid / Paid / Cancelled) | `CONFIRM` + reason, audit-logged, labelled "Owner-only" | `unlockInv()` (`index.html:15958`), `LOCKED_STATUSES` (`index.html:3575`) | Owner/Approver only; server-enforced |
| 2 | Merge Buyer | `CONFIRM` | the Merge Buyer panel (`adv-merge-confirm`) | Owner/Approver only |
| 3 | Force an Order Request stage change | `CONFIRM` + reason, logged | `ordAdminOverride()` (`index.html:3812`) | Approver+; reason retained |
| 4 | Below-cost markup on a quote line | `CONFIRM` + reason ≤200 chars, logged (`below_cost_set`) | `REQ-QTE-008` | Owner only, or Approver with a recorded approval |
| 5 | Sub-floor (low/zero) margin on a quote line | typed reason ≥10 chars, logged (`low_margin_justified`) | `REQ-QTE-010` | Within the user's limit: self-justify; beyond it: approval request |
| 6 | Mark a quote line Pass-through (exempts it from the margin guard) | none (a checkbox) | `REQ-QTE-007` | Operator may set; every use is audit-logged with the user |
| 7 | Mark a quote Accepted (`Approved By`) | free-text name | quote editor | `Approved By` becomes the authenticated approving user |
| 8 | Save a second, identical payment | native `confirm()` | `index.html:18527` | Operator; logged with the user |
| 9 | Change risk-governing Settings (minimum margin, FX/rates, bank details, webhooks, AI key) | none | Settings | Owner only |

## 3. Requirements

### REQ-RBAC1-001 — Identity: every override is attributed to a real, authenticated user
Authentication (Supabase Auth, MFA required for Approver and Owner roles) provides a stable user id. Every override record stores the **user id and a display-name snapshot**, replacing the literal `actor` strings. Records written before v3.0.0 keep their actor and are shown as "operator (before multi-user)" — never rewritten to a person.

### REQ-RBAC1-002 — A small, explicit role set and a permission matrix
Roles, minimal on purpose: **Owner**, **Approver**, **Operator**, **Viewer** (names to be confirmed, §6). A permission matrix maps each row of §2 to the roles allowed to perform it directly, the roles that may *request* it, and the roles that may *approve* it. The matrix is data (a table), not scattered `if` statements, and is readable in Settings.

### REQ-RBAC1-003 — Per-user override limits (the "by user" requirement)
A role sets default limits and **an Owner can override them per user**. The first limit is the quote margin: the global floor of `REQ-QTE-010` (default 10%) is the Operator default; an Approver may be allowed to quote down to a lower floor (for example 5%); below-cost may be restricted to the Owner or to an approved request. Limits are resolved **server-side** at the moment of the action, not from client state.

### REQ-RBAC1-004 — Approval requests for anything beyond a user's limit
When a user attempts an override beyond their limit, the app creates an **approval request** (quote, line, the margin and markup requested, the reason, the requester) instead of failing silently. An Approver other than the requester approves or declines, with a comment (**four-eyes: the requester can never approve their own request**). A pending request blocks release of the quote exactly as an unjustified line does today (`REQ-QTE-010` gates). **An approval is bound to the exact values approved** — the same binding rule as `REQ-QTE-010`'s reason: if the markup changes, the approval no longer applies.

### REQ-RBAC1-005 — Enforcement on the server; the client only reflects it
For the writes that matter — moving a quote to Sent/Accepted with sub-floor lines, unlocking an invoice, forcing a stage, merging buyers, changing risk-governing Settings — the check runs in the backend (row-level policies, RPCs or edge functions), so a modified client cannot skip it. The UI explains *why* an action is unavailable and offers "Request approval". This is the real control that `SEC-GAP-004` says the client-side lock is not.

### REQ-RBAC1-006 — An append-only audit trail of overrides
One immutable log of who did what, when, old → new, the reason, and the approver, covering every row of §2. It supersedes `DB.events` for these records (events are local-only and editable today). Retention, export and the GDPR position of user identifiers inside an audit log (lawful basis, retention, the tension between erasure and audit integrity) are decided in a GDPR assessment before build.

### REQ-RBAC1-007 — Migration from the single-operator pattern, without a rewrite
`REQ-QTE-010` deliberately keeps the decision "is this line sub-floor and justified?" in one function (`qteLineGuardState()`) and the reason collection in one replaceable dialog (`qteAskJustify()`); this REQ wraps the first with a permission check and turns the second into "justify" (within limit) or "request approval" (beyond it). The other §2 gates are migrated one at a time behind the same permission service. Existing typed-reason records are imported as legacy and remain valid for quotes already released.

### REQ-RBAC1-008 — A real Settings authority
The values that govern risk (minimum margin, FX/rates, bank details, webhook destinations, AI key handling) can be changed only by the Owner, and every change is logged old → new. This removes the situation where an operator under pressure can lower the floor in order to clear the guard.

### REQ-RBAC1-009 — Testing and security evidence
Negative tests are mandatory: an Operator calling the backend directly cannot unlock an invoice, approve their own request, exceed a limit, or edit another user's approval; a tampered client changes nothing server-side. A `security-gate` review and a GDPR assessment precede release.

## 4. Explicitly out of scope
Single sign-on / enterprise identity; per-buyer or per-supplier pricing authority; multi-level (more than one) approval chains; approval limits on Purchase Orders and payments (a natural later phase, same mechanism); the rest of RBAC (read/write visibility of entities by role) — a separate REQ; the quote margin guard itself (`REQ-QTE-010`, ships first); Google Sheets sync.

## 5. Dependencies and sequencing
1. `REQ-QTE-010` ships first (the single-operator guard), then `REQ-RPT-004` (item margin & markup report).
2. v3.0.0 architecture decisions: auth provider, tenancy model, where server-side rules live (RLS vs edge functions) — owned by the data-architect engagement noted in `STACKD_CONTEXT.md`.
3. Open known gaps this REQ resolves or depends on: `SEC-GAP-004` (client-side locking), `SEC-GAP-022`/`SEC-GAP-023` (erasure and single-shared-role RLS), `QTE-GAP-009`.

## 6. Open decisions for the operator (before this is gated)
1. **Role names and count** — Owner / Approver / Operator / Viewer, or fewer? (Today FPM has one operator who is also the owner.)
2. **Limits per role or per user** — the request was "by user overrides"; the default proposed here is role defaults plus an Owner override per user.
3. **Who approves while there is only one person** — until a second user exists, is the Owner both requester and approver (four-eyes suspended), or is a second approver required before v3.0 launches?
4. **Approval notification** — in-app queue only, or also an outbound message (the existing webhook route, `SEC-GAP-025`'s data-flow caveats apply)?
5. **Which of §2 are in the first release** — the margin guard and below-cost are the natural first slice; the rest can follow.

## 7. GDPR and risk flags
**GDPR: YES, assessed before build.** User ids, display names, requester/approver and reasons become personal data in a retained audit log; free-text reasons must continue to forbid personal data. **FPM/commercial: YES** — this governs who may sell below policy. **Security: HIGH value, HIGH risk of false assurance** — a permission model enforced only in the browser would be worse than none because it looks like control; hence REQ-RBAC1-005 is non-negotiable.

## 8. Self-review (author — NOT independent)
Verified against `main` this session: the "Owner-only overrides" panel and its `CONFIRM` + reason flow, `unlockInv()` (`index.html:15958`), `LOCKED_STATUSES` (`index.html:3575`), `ordAdminOverride()` (`index.html:3812`), `logEv()` and the actor counts (`index.html:5423`), the duplicate-payment `confirm()` (`index.html:18527`), free-text `approvedBy`, and the v3.0.0 roadmap line and `SEC-GAP-004` in `STACKD_CONTEXT.md`/`CLAUDE.md`. **Not verified / weaknesses:** the v3.0.0 architecture does not exist yet, so every requirement here is stated at the level of intent, not mechanism; role and limit models are proposals; no independent review has run, and none should until the architecture is chosen.
