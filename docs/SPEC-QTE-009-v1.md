# SPEC-QTE-009: Offer to mark a quote Sent when its customer document is generated

**Status:** v1 — DRAFT. Implements `docs/REQ-QTE-009-v4.md` (requirements-gate: round 4 CONDITIONAL PASS with three textual advisories, applied). Run `node scripts/check-req-citations.js docs/SPEC-QTE-009-v1.md` before submission.
**Version target:** v2.9.111. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (`quotes.status` is `text not null` with no CHECK, migration 0004; no new column, key or entity). **GDPR / data flow:** none (no new data; the event summary is a fixed pattern with no personal data; the status already syncs with the quote row).
**Baseline:** main at v2.9.110 (PR #178), 1351/1351. Citations measured against that tree.

## 1. Change list

| ID | What | Where |
|---|---|---|
| C1 | New `qteMarkSent(id)` (status-only write, boolean result, reason in `_qMarkSentWhy`) | `index.html`, immediately before `qteCustGenerate()` (`:16758`) |
| C2 | New `qteMarkSentFlow(id, num, edWasClean)` (async continuation: write, list refresh, editor sync, single toast) | same place |
| C3 | `qteCustGenerate()`: capture id/num/status, decision (no prompt / unsaved notice / confirm), start the flow without awaiting | `:16758`–`:16768` |
| C4 | Tests: new fixture, 16 new tests, retarget `T-8 writes nothing`, reset `confirm` in `qcFx()` | `tests/run.js` |
| C5 | Documentation and housekeeping | below |

## 2. Detailed changes

### C1 — `qteMarkSent(id)`
```js
// REQ-QTE-009: status-only write, all-or-nothing, no toast (the caller shows the single toast). Returns true/false; the failure
// reason is left in _qMarkSentWhy. Cloud mode: exactly one returned row is the only success (an error OR zero rows is a failure,
// and `.is('deleted_at', null)` makes a soft-deleted quote match zero rows because RLS does not enforce deleted_at, SEC-GAP-022).
var _qMarkSentWhy = '';
async function qteMarkSent(id) {
  _qMarkSentWhy = '';
  var q = DB.qt.find(function(x){ return x.id === id; });
  if (!q || q.status !== 'Draft') { _qMarkSentWhy = 'the quote was not found'; return false; }
  if (_sb && localStorage.getItem('st_qt_cloud_migration_ts')) {
    if (!(await ensureSbAuth())) { _qMarkSentWhy = 'Cloud Data sign-in was cancelled'; return false; }
    var r = await _sb.from('quotes').update({ status: 'Sent' }).eq('id', id).is('deleted_at', null).select();
    if (r.error) { _qMarkSentWhy = r.error.message; return false; }
    if (!r.data || r.data.length !== 1) { _qMarkSentWhy = 'the quote was not found in Cloud Data'; return false; }
    var cur = DB.qt.find(function(x){ return x.id === id; }); if (cur) cur.status = 'Sent';   // explicit, in memory only: a failed refresh must not leave Draft; no sv(K.qt) in Cloud mode
    await refreshQteFromSupabase();                                                          // best effort: returns nothing and toasts its own error
  } else { q.status = 'Sent'; sv(K.qt, DB.qt); }                                              // sv() swallows storage errors (app-wide, accepted)
  logEv('quote', id, 'status_changed', 'Status: Draft → Sent (customer quote generated)', 'operator');   // after, never before, a successful write
  return true;
}
```
Only `status` is written; nothing else on the quote changes. A Draft precondition is re-checked inside the function (the record may have changed during an earlier await).

### C2 — `qteMarkSentFlow(id, num, edWasClean)`
```js
async function qteMarkSentFlow(id, num, edWasClean) {
  var ok = await qteMarkSent(id);
  if (!ok) { toast('Not marked as Sent: ' + _qMarkSentWhy + '. The quote is still Draft.', 7000); return; }
  if (typeof rQte === 'function') rQte();                                                       // the Quotes list
  var edOpen = G('ov-qt').classList.contains('on') && EI.qt === id;                             // re-checked HERE, after the awaits
  if (edWasClean && edOpen) {
    if (_qOpenSnap !== null && qteFormSnapshot() === _qOpenSnap) { G('qf-st').value = 'Sent'; updQtePoBtn(); _qOpenSnap = qteFormSnapshot(); }   // case B: sync, then recapture
    else { toast(num + ' marked Sent, but the open quote editor still shows Draft — close it without saving, or set the status to Sent there.', 8000); return; }   // the form changed during the write: never touch it
  }
  toast(num + ' marked Sent', 5000);
}
```
Exactly one toast per path. `rQte()` re-renders the list; the editor is never touched except in the clean case.

### C3 — `qteCustGenerate()` (`:16758`)
Replace the final line (`qteCustClose(); toast('Customer quote opened — set the quote status to Sent …')`, after the pop-up check) with:
```js
  var id = q.id, num = q.num || 'The quote', wasDraft = (q.status === 'Draft');                 // captured BEFORE qteCustClose() clears _qdocId
  qteCustClose();
  if (!wasDraft) { toast('Customer quote opened. Keep a copy of the PDF you send.', 6000); return; }
  var edOpen = G('ov-qt').classList.contains('on') && EI.qt === id;                             // EI.qt is NOT reset when the modal closes, so the class test is required
  var edClean = edOpen && _qOpenSnap !== null && qteFormSnapshot() === _qOpenSnap;
  if (edOpen && !edClean) { toast('Customer quote opened. This quote has unsaved changes, so it was not marked Sent — save it first, then set the status to Sent when you send it.', 7000); return; }   // case C
  if (!confirm('Mark ' + num + ' as Sent?\n\nClick OK only if you are sending this customer quote to the buyer now. Cancel keeps it as Draft (for example if you only previewed it).')) {
    toast('Customer quote opened. Status left as Draft — set it to Sent when you send it. Keep a copy of the PDF you send.', 7000); return;
  }
  qteMarkSentFlow(id, num, edClean).catch(function(){});                                         // started, NOT awaited: qteCustGenerate() stays synchronous and returns undefined
```
The decision table of REQ-QTE9-007: case A (editor not open for this quote → `edOpen` false → `edClean` false, the prompt is shown and the editor is never touched because `edWasClean` is false), case B (`edClean` true), case C (`edOpen && !edClean` → notice, no prompt). Early returns above this block are unchanged (blocked warnings, pop-up blocked). The synchronous contract holds: `confirm()` is synchronous, the Cancel and no-prompt toasts are synchronous, and only the OK path continues asynchronously.

## 3. Data flow and state
`_qMarkSentWhy` is module-level UI state (reset at the start of every `qteMarkSent`); `resetDB()` does not clear it and tests do not depend on it between runs. `DB.qt[i].status` is the only field written; `DB.events` gains one entry (local-only). No other module state.

## 4. Test plan (`tests/run.js`)
**Harness.** The `qcFx()` fixture (`:15472`) gains `ctx.confirm = () => false` and clears `_qOpenSnap`/`EI.qt` (it already clears the former; `EI.qt` is set to null). A helper `qmFx(over)` = `qcFx(qcQuote(over))` plus `qmConfirms = []` and a counting `ctx.confirm = (m) => { qmConfirms.push(m); return qmAnswer; }` with module-level `qmAnswer`; all toasts are captured into an array `qmToasts` (not just the last) so "exactly one toast" is asserted; every fixture resets both. A small custom Cloud mock `qmSb(cfg)` (the shared `mockSb` cannot be used: its `.is()` ends the chain as a Promise, but the update chain needs `.is(...).select()`): it records calls; after `update()`, `eq()`/`is()` return the chain and `select()` returns `Promise.resolve({ data: cfg.updateRows, error: cfg.updateError || null })`; without `update()`, `select('*').is(...)` returns `Promise.resolve({ data: cfg.selectRows || [], error: cfg.selectError || null })`. Cloud tests set `st_qt_cloud_migration_ts` and remove it in a `finally`, restore `ctx._sb = null` (self-marking contamination class). OK-path and Cloud tests are `testAsync`; all other tests are plain synchronous. New async tests sit **after every older sync test** (CLAUDE.md harness note): the new block is placed at the end of the file's QTE section for this feature, after the last existing sync `test()`.

**Retargeted existing test.** `SPEC-QTE-005 T-8: generating (and opening the dialog) writes nothing` (`:15600`) keeps its assertions but now sets `ctx.confirm = () => false` explicitly (the Cancel path writes nothing); its title gains "(Cancel path)". `qcFx()` resetting `confirm` removes the leak from the earlier tests that left it `true` (`:581`, `:15303`, `:15307`, `:15318`, `:15357`, `:15359`, `:15415`, `:15444`).

| Test | Covers | Assertions |
|---|---|---|
| T-1 | AC-1 | Draft, clean, list path, OK: after awaiting the flow, status `Sent`, one `status_changed` event (summary `Status: Draft → Sent (customer quote generated)`, actor `operator`, entity `quote`, no client name), exactly one toast `… marked Sent`, `DB.qt[0]` differs only in `status` (AC-13) |
| T-2 | AC-2 (**sync test**) | Cancel: document opened, status `Draft`, no event, exactly one toast with "Status left as Draft", `confirm` called once with text containing "Click OK only if you are sending" |
| T-3 | AC-3 | for each of `Sent`/`Accepted`/`Declined`/`Expired`: `confirm` not called, status unchanged, no event, exactly one toast `Customer quote opened. Keep a copy of the PDF you send.`, no "set the status to Sent" text |
| T-4 | AC-4 | `ctx.open = () => null`: dialog stays open, no prompt, status `Draft`; then `ctx.open` restored and Generate again: prompt shown |
| T-5 | AC-5 | an unacknowledged warning (currency acknowledgement) and a block: nothing opens, `confirm` not called |
| T-6 | AC-6 | `prevQteDoc()` / Preview: `confirm` not called, status unchanged |
| T-7 | AC-7 (**testAsync**) | Cloud: (a) `ensureSbAuth` false, (b) `updateError`, (c) `updateRows: []` (also a soft-deleted quote) each leave `JSON.stringify(DB.qt)` byte-identical, local status `Draft`, no event, exactly one toast `Not marked as Sent: <reason>` with the three reason texts; no `sv(K.qt)` |
| T-8 | AC-8 (**testAsync**) | Cloud, one returned row: the recorded update payload equals `{ status: 'Sent' }`, with `.eq('id', id)`, `.is('deleted_at', null)`, `.select()`; local status `Sent` both when the refresh succeeds (`selectRows` with `status: 'Sent'`) **and** when it errors; `sv(K.qt, …)` not called; one event |
| T-9 | AC-9 (**testAsync**) | case B: `openQte`/`editQte` fixture then `qteCustFromModal()` with a clean form: after the flow `qf-st` is `Sent`, `updQtePoBtn` called (spy), `qteFormSnapshot() === _qOpenSnap`, a following `saveQte()` keeps `Sent` (the saved record's status), list re-render called (spy), one toast `marked Sent` |
| T-10 | AC-10 (**sync**) | case C: editor open on this quote, form dirty (a field changed) / `_qOpenSnap` null / `qf-st` changed: `confirm` not called, status unchanged, `qf-st` and snapshot untouched, the unsaved-changes toast |
| T-11 | AC-11 (**testAsync**) | case A variants: editor open for a different quote; `EI.qt` set but `#ov-qt` closed; `EI.qt` null; and `qteUnsavedSave()` path (editor closed): prompt shown, mark succeeds, editor untouched |
| T-12 | AC-12 | `qteCustGenerate()` called directly returns `undefined` (not thenable); the document has opened and `#ov-qdoc` is closed on return; the id/number used by the prompt are those captured before `qteCustClose()` |
| T-13 | AC-14 | Draft quote with `linkedPOIds`: marked Sent |
| T-14 | AC-15 (**testAsync**) | case B, with a controllable `ensureSbAuth` promise: the form is altered before it resolves; afterwards the form is untouched (`qf-st` still `Draft`, the altered field kept), status marked `Sent`, one toast "… still shows Draft" |
| T-15 | mock hygiene | `confirm` default is `false` after `qcFx()`; `_sb` and the cloud marker are cleared after the Cloud tests; `qmToasts` reset |
| T-16 | AC / REQ-QTE9-009 | `AI_SYSTEM_PROMPT` contains `offers to mark a Draft quote Sent`; `docs/user-guide.md` contains the offer wording; `index.html` source contains the changelog line `offers to mark the quote Sent` |

**Existing tests (enumerated).** `tests/run.js:15586`–`:15603` and `:15820`–`:15823` call `qteCustGenerate()` synchronously and read `qcOpened` and the dialog state; with `qcFx()` resetting `confirm` to `false` they take the Cancel path and pass unchanged. `T-8 writes nothing` is the retargeted one above. No existing test asserts the old closing toast text.

**Mutation tests (each reverted in a scratch copy; the predicted test must fail).** M1 prompt removed, status set unconditionally (T-1, T-2) · M2 prompt shown for a non-Draft quote (T-3) · M3 status set before the document opens (T-4) · M4 status set on Cancel (T-2) · M5 failure path leaves `DB.qt` mutated (T-7) · M6 zero-row update treated as success (T-7c) · M7 `.is('deleted_at', null)` removed (T-8 payload) · M8 `qteMarkSent` sends the whole row / extra fields (T-8) · M9 editor `qf-st` not synced (T-9) · M10 snapshot not recaptured (T-9) · M11 dirty-form guard removed (T-10) · M12 `updQtePoBtn()` not called (T-9) · M13 `qteCustGenerate()` made `async` (T-12) · M14 event logged before the write / on failure (T-7, T-1) · M15 event summary contains the client name (T-1) · M16 id read after `qteCustClose()` (T-12) · M17 the re-check after the await removed (T-14) · M18 `sv(K.qt)` called in Cloud mode (T-8).

## 5. C5 — documentation and housekeeping (standing checklist)
- **`AI_SYSTEM_PROMPT`**: the customer-quote paragraph gains exactly: `After a customer quote opens, if the quote is still Draft the portal offers to mark the quote Sent (it never does so without a confirmation; Sent, Accepted, Declined and Expired quotes are not prompted, and a quote open in the editor with unsaved changes is not offered). It offers to mark a Draft quote Sent only after the document has actually opened.` and, if the prompt states that status must be set manually, that sentence is corrected. No apostrophes in single-quoted strings.
- **`docs/user-guide.md`**: the customer-quote paragraph (line `:124`–`:126` area) replaces "set the quote status to Sent when you send it" with the new behaviour: the prompt, what OK and Cancel do, the cases with no prompt, and the editor rule; plus a short note that generating can be a preview so Cancel is safe.
- **In-app changelog** v2.9.111 block (including the line `Generating a customer quote now offers to mark the quote Sent`). The three version strings → v2.9.111 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description). `docs/version-history.md`, `CLAUDE.md` (version, test count, a short paragraph, sprint row), `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`QTE-GAP-015` closed), the tracker, the Notion mirror.
- **Real-browser check** on a scratch copy with the `#auth-gate` overlay bypassed: generate a customer quote from the list and from the editor; verify the prompt appears, OK marks Sent in the list, Cancel keeps Draft, and the `confirm()` after `window.open` behaves (the REQ §5 browser risk).

## 6. Risks and rollback
Rollback is a revert; no data migration to undo. Risks: a browser that auto-dismisses `confirm()` from a background opener reads as Cancel (the quote stays Draft, the safe default); a Sheets pull or another device's Cloud refresh can overwrite a locally marked Sent (accepted, `SEC-GAP-011` class); local-mode storage write failures are not detectable (`sv()`).

## 7. Self-review (author — NOT independent)
Verified against the live file: `qteCustGenerate` `:16758` (pop-up check, `qteCustClose()` then toast), `qteCustClose` `:16711` (clears `_qdocId`), `qteCustFromModal`/`qteUnsavedSave`/`qteFormSnapshot`, `updQtePoBtn` `:15203`, `rQte` `:15174`, `logEv` (always ends in `sv(K.ev, …)`), `refreshQteFromSupabase` `:6692` (void), `ensureSbAuth`, `persistQteChange` `:6943` (not used), `mockSb` `:8687` (cannot be used: `.is()` ends the chain). Not verified: the real-browser behaviour of `confirm()` after `window.open`; the exact user-guide line numbers.
