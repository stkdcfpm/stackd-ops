# REQ-QTE-009: Offer to mark a quote Sent when its customer document is generated

**Status:** v2 — DRAFT. Requirements-gate round 1 on v1: CONDITIONAL PASS, 3 blocking (B1–B3) and 8 advisory (A1–A8), every one verified against the code and dispositioned in §7. Closes `QTE-GAP-015`.
**Priority:** medium. Found 2026-11-30 while scoping a quote dashboard: the operator's quotes were all still Draft although customer quotes had been generated, so any status-based reporting (`RPT-GAP-002`) would start from wrong data.
**Version target:** v2.9.111.

## 1. Problem

Generating the customer-facing quote document (`qteCustGenerate()`, `index.html:16758`) never touches the quote's status, so a quote that has really gone to a buyer stays Draft unless the operator remembers to edit it separately. The dialog's closing toast only *reminds* the operator. Status is the only quote-lifecycle signal the app has.

## 2. Requirements

- **REQ-QTE9-001 (when):** after the customer document has **actually opened** (`window.open` returned a window; the pop-up-blocked path returns earlier and does nothing), and the dialog has closed (`qteCustClose()`), if the quote's **saved** status is exactly `Draft`, the operator is asked in a native confirmation "Mark QTE-… as Sent?". OK marks it Sent; Cancel leaves it Draft. The single closing toast is shown **after** the decision (it replaces the current reminder toast; it is never shown at the same time as the prompt).
- **REQ-QTE9-002 (never automatic, never wider):** no status changes without the operator's OK. **Deliberate decisions:** no prompt and no change for `Sent`, `Accepted`, `Declined` or `Expired` (an Expired/Declined quote that is re-sent is a deliberate state the operator edits by hand — `qteCustWarnings()` already warns about it); no prompt when generation is blocked, the pop-up is blocked, or the dialog is cancelled, or for the internal costing sheet (`prevQteDoc()` / Preview). A Draft quote that has linked Purchase Orders is treated like any other Draft. The prompt appears on **every** generation while the quote is Draft (a Cancel is not remembered); after the operator allows pop-ups and clicks Generate again, that second, successful generation prompts normally.
- **REQ-QTE9-003 (wording):** generating can be a preview, so the prompt says: OK = "I am sending this to the buyer", Cancel keeps Draft. After a Cancel the closing toast says the status was left as Draft and reminds the operator to set Sent when sending and to keep a copy of what was sent.
- **REQ-QTE9-004 (only the status changes):** nothing else on the quote is touched (no approval fields, price, lines, `priceHistory`). `Sent` has no required companion fields (`saveQte()` demands an approver only for `Accepted`, `index.html:15943`).
- **REQ-QTE9-005 (persistence — a NEW status-only write, all-or-nothing):** a new function `qteMarkSent(id)` returns `true`/`false` and writes **only the status**. Local mode: set `status = 'Sent'` on the record and write `DB.qt`. Cloud Data (Quote migrated): `ensureSbAuth()` first; then a **status-only** update (`{ status: 'Sent' }` on the quote's row — a new write shape for quotes; the existing `persistQteChange()` sends the whole row and returns no success signal, so it is **not** used); on a cancelled sign-in or a failed update `DB.qt` is left **byte-identical** and the operator gets a toast that the quote was not marked Sent; on success the Quote refresh from Supabase runs. No schema change.
- **REQ-QTE9-006 (event, local only):** on success one `status_changed` event for entity type `quote` with the fixed summary `Status: Draft → Sent (customer quote generated)` and actor `operator` (the invoice/PO pattern). It contains the quote id only: no client name or other personal data. Never on failure or Cancel. `DB.events` is local-only (not Cloud-synced), so the event exists only on this device. A Draft→Sent change made through the quote editor logs nothing today and stays that way (accepted, `QTE-GAP-016`).
- **REQ-QTE9-007 (the quote editor, the dangerous case):** `qteCustFromModal()` can open the document while the Quote editor modal (`#ov-qt`) stays open on the same quote. At the moment of the offer:
  - if `#ov-qt` is **not** open for this quote (list path, or the "Save and continue" path, which closes it) → no editor interaction;
  - if `#ov-qt` is open for this quote **and the form is clean** (`_qOpenSnap` set and `qteFormSnapshot() === _qOpenSnap`, which includes `qf-st`, so the form status equals the saved status) → the offer is made, and on success `qf-st` is set to `Sent`, `updQtePoBtn()` is called (a programmatic value change does not fire `onchange`), the snapshot is recaptured, so a later Save cannot write `Draft` back and the unsaved-changes guard does not mis-fire;
  - if `#ov-qt` is open and the form is **dirty or the snapshot is null** (the operator chose "Continue" with unsaved edits, or edited the form's status) → **no offer at all and no editor change**, because the document was built from the saved record and recapturing would hide the operator's other unsaved edits. The closing toast says the quote has unsaved changes, so it was not marked Sent, and to save first.
  The Quotes list re-renders after a successful mark.
- **REQ-QTE9-008 (synchronous contract):** `qteCustGenerate()` stays a plain synchronous function returning `undefined` (shipped tests call it without `await` and read the result, including that the dialog is closed, immediately); the prompt and the persistence start after the document has opened.
- **REQ-QTE9-009 (documentation):** `docs/user-guide.md` (the customer-quote paragraph, which carries the old "set the status to Sent" wording), `AI_SYSTEM_PROMPT` (the quote-document paragraph: Generate now offers to mark a Draft quote Sent), in-app changelog, the three version strings (v2.9.111), `docs/version-history.md`, `CLAUDE.md`, `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`QTE-GAP-015` closed, `QTE-GAP-016` added), the tracker and the Notion mirror.

## 3. Acceptance criteria

| ID | Given | When | Then |
|---|---|---|---|
| AC-1 | Draft quote, clean, pop-up allowed, list path, OK | Generate | document opens; status `Sent`; persisted; one `status_changed` event with the fixed summary and actor `operator`; the closing toast says it was marked Sent |
| AC-2 | the same, Cancel | Generate | document opens; status still `Draft`; no event; the closing toast says it was left as Draft |
| AC-3 | quote `Sent`/`Accepted`/`Declined`/`Expired` | Generate | `confirm` not called (a counter stub), status unchanged |
| AC-4 | pop-up blocked, then pop-ups allowed and Generate clicked again | both clicks | first: no document, no prompt, status unchanged, dialog open; second: document opens and the prompt appears |
| AC-5 | an unacknowledged warning or block | Generate | nothing opens, no prompt, status unchanged |
| AC-6 | Preview / internal costing sheet | open | no prompt, status unchanged |
| AC-7 | Cloud-migrated quote; sign-in cancelled, **and separately** the update returns an error | OK | `DB.qt` JSON byte-identical to before; a "not marked as Sent" toast; no event; local status still `Draft` |
| AC-8 | Cloud-migrated quote, update succeeds | OK | the update payload is exactly `{ status: 'Sent' }` on that quote's row; the refresh runs |
| AC-9 | editor open on the same quote, form clean (saved first, status Draft), OK | mark | `qf-st` = `Sent`; `updQtePoBtn()` called; `qteFormSnapshot() === _qOpenSnap`; a subsequent `saveQte()` keeps `Sent`; list re-rendered |
| AC-10 | editor open, form **dirty** (any field) or `_qOpenSnap` null or `qf-st` changed to another status, reached via "Continue" | Generate | no prompt (`confirm` not called), no status change, `qf-st` and the snapshot untouched, the unsaved-changes toast |
| AC-11 | `qteCustGenerate()` called directly | any | returns `undefined` (not thenable); the document has opened and the dialog is closed when it returns |
| AC-12 | any success | | on the saved quote only `status` differs; the event summary equals the fixed pattern (no client name) |
| AC-13 | Draft quote with linked POs | Generate, OK | marked Sent like any Draft |

## 4. GDPR / FPM-domain flags

**GDPR: none** (no new field, no new storage; in Cloud mode the status already syncs with the quote row; the event summary is a fixed pattern with no personal data, asserted by AC-12). **FPM domain: low** — `cQte`, `cQteLine`, pricing and versioning are untouched; the only effect is a status the operator confirms. It makes `Sent` meaningful for a future quote funnel (`RPT-GAP-002`).

## 5. Out of scope (disclosed)

Storing an issued copy of what was sent (`QTE-GAP-006`); logging editor-made status changes (`QTE-GAP-016`); a Sheets pull or a Cloud refresh from another device overwriting a locally marked Sent (same class as `SEC-GAP-011`, accepted); status for quotes whose customer document is produced outside the app; an AI `get_quotes` tool and the dashboard funnel (`RPT-GAP-002`, waits for real quote volume); a once-per-session suppression of the prompt.

## 6. Tests / mutation plan (for the SPEC)

Tests drive the real `qteCustGenerate()` with `ctx.confirm` replaced by a counting stub (the harness default `() => false` means existing tests are unaffected only because Cancel is the default; they must be re-checked), `ctx.open` stubbed, `_qOpenSnap`/`EI.qt`/`#ov-qt` state reset in the fixture (module-level), and the Cloud path through a mocked `_sb` with `st_qt_cloud_migration_ts` set and removed afterwards (self-marking contamination class). The shipped closing toast is not asserted by any existing test, so rewording it breaks nothing; the user-guide paragraph carrying the same wording is updated. Mutations: prompt removed; prompt shown for non-Draft; status set before the document opens (blocked path); status set on Cancel; failure path mutates `DB.qt`; `qteMarkSent` sends the whole row; editor `qf-st` not synced; snapshot not recaptured; dirty-form guard removed; `updQtePoBtn()` not called; `qteCustGenerate()` made `async`; event logged on failure; event summary contains the client. Citations: `node scripts/check-req-citations.js docs/REQ-QTE-009-v2.md` before submission.

## 7. Disposition of requirements-gate round 1 (v1: CONDITIONAL PASS; all verified against the code)
**B1** (v1 claimed a "partial update" but `persistQteChange()` sends the whole row and returns no success signal) → REQ-QTE9-005 names a new status-only `qteMarkSent()` with a boolean result; AC-7/AC-8 testable. **B2** (recapturing the snapshot after "Continue" hides unsaved edits; the document was built from the saved record) → REQ-QTE9-007: no offer when the form is dirty, AC-10. **B3** (form status can differ from the saved status; `updQtePoBtn()` not called) → REQ-QTE9-007 covers the mismatch (it is "dirty") and requires `updQtePoBtn()` on the clean path. **A1** → order of dialog close, prompt and single toast in REQ-QTE9-001. **A2** → re-prompt on every Draft generation is deliberate (REQ-QTE9-002). **A3** → AC-4 covers the retry. **A4** → Declined/Expired decision recorded. **A5** → event format, actor, local-only, `QTE-GAP-016` (REQ-QTE9-006). **A6** → §5 lists refresh/pull overwrite as accepted. **A7** → REQ-QTE9-002 and AC-13. **A8** → §6 and REQ-QTE9-009.
