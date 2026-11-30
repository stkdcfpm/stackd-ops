# REQ-QTE-009: Offer to mark a quote Sent when its customer document is generated

**Status:** v1 — DRAFT, requirements-gate not yet run. Closes `QTE-GAP-015`.
**Priority:** medium. Found 2026-11-30 while scoping a quote dashboard: the operator's quotes were all still Draft although customer quotes had been generated, so any status-based reporting (`RPT-GAP-002`) would start from wrong data.
**Version target:** v2.9.111.

## 1. Problem

Generating the customer-facing quote document (`qteCustGenerate()`, `index.html:16758`) never touches the quote's status, so a quote that has really gone to a buyer stays Draft unless the operator remembers to edit it separately. The dialog's closing toast only *reminds* the operator ("set the quote status to Sent when you send it"). Status is the only quote-lifecycle signal the app has.

## 2. Requirements

- **REQ-QTE9-001 (when):** after the customer document has **actually opened** (`window.open` returned a window; the pop-up-blocked path returns earlier and does nothing), if the quote's status is exactly `Draft`, the operator is asked "Mark QTE-… as Sent?" in a native confirmation. OK marks it Sent; Cancel leaves it Draft.
- **REQ-QTE9-002 (never automatic, never wider):** no status is ever changed without the operator's OK. No prompt and no change for a quote whose status is `Sent`, `Accepted`, `Declined` or `Expired`; none when generation is blocked, when the pop-up is blocked, when the dialog is cancelled, or for the internal costing sheet (`prevQteDoc()` / Preview), which is not a customer document.
- **REQ-QTE9-003 (wording):** generating can be a preview, so the prompt says so: OK means "I am sending this to the buyer"; Cancel keeps Draft. When the operator cancels, the existing reminder toast is kept (reworded to say the status was left as Draft).
- **REQ-QTE9-004 (only the status changes):** nothing else on the quote is touched (no approval fields, no price, no lines). `Sent` has no required companion fields (`saveQte()` demands an approver only for `Accepted`).
- **REQ-QTE9-005 (persistence, all-or-nothing):** local mode: set the status and write `DB.qt`. Cloud Data (Quote migrated): sign-in first; a partial update of the `status` column only; on a cancelled sign-in or a failed update **`DB.qt` is left byte-identical** and the operator gets a toast saying the quote was not marked Sent; on success the Quote refresh from Supabase runs. No schema change.
- **REQ-QTE9-006 (event):** a `status_changed` event for the `quote` entity is logged on success (operational text, no personal data), never on failure or Cancel.
- **REQ-QTE9-007 (editor consistency — the dangerous case):** `qteCustFromModal()` opens the document while the Quote editor modal stays open on the same quote. If the status is marked Sent while `#ov-qt` is open for that quote, the form's status field (`qf-st`) is set to `Sent` and the unsaved-changes snapshot is recaptured, so a later Save in the editor cannot silently write `Draft` back over the new status and the unsaved-changes guard does not mis-fire. The Quotes list re-renders.
- **REQ-QTE9-008 (synchronous contract):** `qteCustGenerate()` stays a plain synchronous function (shipped tests call it without `await` and read the result immediately); the prompt and the async persistence start after the document has opened.
- **REQ-QTE9-009 (documentation):** `docs/user-guide.md` (the customer-quote paragraph), `AI_SYSTEM_PROMPT`, in-app changelog, the three version strings (v2.9.111), `docs/version-history.md`, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`QTE-GAP-015` closed), the tracker and the Notion mirror.

## 3. Acceptance criteria

| ID | Given | When | Then |
|---|---|---|---|
| AC-1 | Draft quote, clean, pop-up allowed, operator clicks OK | Generate | document opens; status `Sent`; persisted; one `status_changed` event; toast says it was marked Sent |
| AC-2 | the same, operator clicks Cancel | Generate | document opens; status still `Draft`; no event; the reminder toast |
| AC-3 | quote already `Sent`/`Accepted`/`Declined`/`Expired` | Generate | no prompt (confirm not called), status unchanged |
| AC-4 | pop-up blocked | Generate | no document, no prompt, status unchanged |
| AC-5 | an unacknowledged warning / block | Generate | nothing opens, no prompt, status unchanged |
| AC-6 | Preview / internal costing sheet | open | no prompt, status unchanged |
| AC-7 | Cloud-migrated quote, sign-in cancelled, or the update fails | OK | `DB.qt` byte-identical to before; a "not marked" toast; no event |
| AC-8 | Cloud-migrated quote, update succeeds | OK | only `status` sent in the update; refresh runs; status `Sent` |
| AC-9 | Quote editor open on the same quote (opened via the modal button, saved first), OK | status marked | `qf-st` = `Sent`; snapshot recaptured so `qteFormSnapshot() === _qOpenSnap`; a subsequent Save keeps `Sent`; list re-rendered |
| AC-10 | `qteCustGenerate()` called directly | any | returns `undefined` (not thenable) and the document has opened by the time it returns |
| AC-11 | any success | | no field other than `status` differs on the saved quote |

## 4. GDPR / FPM-domain flags

**GDPR: none** (no new data, no new storage, no transmission). **FPM domain:** low. The only effect is a status the operator explicitly confirms; no price, margin or document content changes. It makes `Sent` meaningful for the future quote funnel (`RPT-GAP-002`).

## 5. Out of scope (disclosed)

Storing an issued copy of what was sent (`QTE-GAP-006`); marking Sent for the pop-up-blocked retry; reverting Sent to Draft automatically; an AI `get_quotes` tool and the dashboard funnel (`RPT-GAP-002`, waits for real quote volume); status for quotes whose customer document is produced outside the app.

## 6. Tests / mutation plan (for the SPEC)

Tests drive the real `qteCustGenerate()` with `ctx.confirm` stubbed (the harness default is `() => false`), `ctx.open` stubbed, and the Cloud path through a mocked `_sb`. Mutations: prompt removed; prompt shown for non-Draft; status set before the document opens (blocked path); status set on Cancel; failure path mutates `DB.qt`; editor `qf-st` not synced (AC-9); snapshot not recaptured; function made `async` (AC-10); event logged on failure. Citations: `node scripts/check-req-citations.js docs/REQ-QTE-009-v1.md` before submission.
