# SPEC-QTE-009: Offer to mark a quote Sent when its customer document is generated

**Status:** v2 (edited in place after confirmatory round 2: T-9/T-14 sequence, A1–A5) — DRAFT. Implements `docs/REQ-QTE-009-v4.md` (requirements-gate round 4 CONDITIONAL PASS, textual advisories applied; edited in place after spec-gate round 1). Spec-gate round 1 on v1: CONDITIONAL PASS, 3 blocking (B1–B3) and 9 advisory, verified against the code and dispositioned in §8. Run `node scripts/check-req-citations.js docs/SPEC-QTE-009-v2.md` before submission.
**Version target:** v2.9.111. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (`quotes.status` is `text not null` with no CHECK, migration 0004; no new column, key or entity). **GDPR / data flow:** none (no new data; the event summary is a fixed pattern with no personal data; the status already syncs with the quote row).
**Baseline:** main at v2.9.110 (PR #178), 1351/1351. Citations measured against that tree.

## 1. Change list

| ID | What | Where |
|---|---|---|
| C1 | New `qteMarkSent(id)` (status-only write, boolean result, reason in `_qMarkSentWhy`) | `index.html`, immediately before `qteCustGenerate()` (`:16758`) |
| C2 | New `qteMarkSentFlow(id, num, edWasClean)` (async continuation: write, list refresh, editor sync, single toast) | same place |
| C3 | `qteCustGenerate()`: capture id/num/status, decision (no prompt / unsaved notice / confirm), start the flow without awaiting | `:16758`–`:16768` |
| C4 | Tests: new fixture, 17 new tests, retarget `T-8 writes nothing`, reset `confirm` in `qcFx()` | `tests/run.js` |
| C5 | Documentation and housekeeping | below |

## 2. Detailed changes

### C1 — `qteMarkSent(id)` (placed just before `qteCustGenerate()`, `index.html:16758`)
```js
// REQ-QTE-009: status-only write, all-or-nothing, no toast (the caller shows the single toast). Returns true/false; the failure
// reason is left in _qMarkSentWhy. Cloud mode: exactly one returned row is the only success (an error OR zero rows is a failure;
// `.is('deleted_at', null)` makes a soft-deleted quote match zero rows because RLS does not enforce deleted_at, SEC-GAP-022).
var _qMarkSentWhy = '';
async function qteMarkSent(id) {
  _qMarkSentWhy = '';
  var q = DB.qt.find(function(x){ return x.id === id; });
  if (!q) { _qMarkSentWhy = 'the quote was not found'; return false; }
  if (q.status !== 'Draft') { _qMarkSentWhy = 'the quote is no longer a Draft'; return false; }    // strict: a legacy blank status is NOT Draft here (rQte() displays it as Draft; accepted, REQ says "exactly Draft")
  if (_sb && localStorage.getItem('st_qt_cloud_migration_ts')) {
    if (!(await ensureSbAuth())) { _qMarkSentWhy = 'Cloud Data sign-in was cancelled'; return false; }
    var r = await _sb.from('quotes').update({ status: 'Sent' }).eq('id', id).is('deleted_at', null).select();
    if (r.error) { _qMarkSentWhy = r.error.message; return false; }
    if (!r.data || r.data.length !== 1) { _qMarkSentWhy = 'the quote was not found in Cloud Data'; return false; }
    var cur = DB.qt.find(function(x){ return x.id === id; }); if (cur) cur.status = 'Sent';       // explicit, in memory only; refreshQteFromSupabase() is deliberately NOT called (it calls sv(K.qt)/rQte() and toasts its own error)
  } else { q.status = 'Sent'; sv(K.qt, DB.qt); }                                                       // sv() swallows storage errors (app-wide, accepted)
  try { logEv('quote', id, 'status_changed', 'Status: Draft → Sent (customer quote generated)', 'operator'); } catch (e) {}   // the event is secondary: it must never turn a written status into a reported failure
  return true;
}
```
Only `status` is written. A thrown exception before the success point (the `update()` call, `ensureSbAuth()`) propagates to the flow's `try/catch` (C2), which treats it as a failure with reason "an unexpected error".

### C2 — `qteMarkSentFlow(id, num, edWasClean)`
```js
async function qteMarkSentFlow(id, num, edWasClean) {
  var ok = false;
  try { ok = await qteMarkSent(id); } catch (e) { ok = false; _qMarkSentWhy = 'an unexpected error'; }   // an exception is a failure, never a silent zero-toast outcome
  if (!ok) { toast('Not marked as Sent: ' + _qMarkSentWhy + '. The quote is still Draft.', 7000); return; }
  try { rQte(); } catch (e) {}                                                                          // the list render must never hide the success
  var warn = false;
  try {
    var edOpen = G('ov-qt').classList.contains('on') && EI.qt === id;                                   // re-checked HERE, after the awaits (also covers an editor opened DURING the write)
    if (edOpen) {
      if (edWasClean && _qOpenSnap !== null && qteFormSnapshot() === _qOpenSnap) { G('qf-st').value = 'Sent'; updQtePoBtn(); _qOpenSnap = qteFormSnapshot(); }   // case B: sync, then recapture
      else warn = true;                                                                                 // the editor shows Draft over a Sent record: never touch the form, warn
    }
  } catch (e) { warn = true; }
  toast(warn ? num + ' marked Sent, but the open quote editor still shows Draft — close it without saving, or set the status to Sent there.' : num + ' marked Sent', warn ? 8000 : 5000);
}
```
Exactly one toast on every path (failure, warning, success); the caller's `.catch(function(){})` therefore only ever swallows an exception thrown by the `toast()` call itself.

### C3 — `qteCustGenerate()` (`:16758`)
Replace the final line (`qteCustClose(); toast('Customer quote opened — set the quote status to Sent …')`, after the pop-up check) with:
```js
  var id = q.id, num = q.num || 'This quote', wasDraft = (q.status === 'Draft');                 // captured BEFORE qteCustClose() clears _qdocId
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
**Harness.** **Every new test is `testAsync` and sits after the last existing `testAsync` (`SPEC-QTE-008 T-20`, `tests/run.js:18542`) and before the summary** — `testAsync` tests run at the end of the suite whatever their position, and sync tests run at registration, before the older async tests whose state they would disturb (the v2.9.109 trap), so even the logically synchronous tests (T-2, T-3, T-5, T-6, T-10, T-12) are `testAsync` with `qmAnswer = false`. The `qcFx()` fixture (`:15472`) gains `ctx.confirm = () => false`. `qmFx(over)` = `qcFx(qcQuote(over))` + resets `qmConfirms = []`, `qmAnswer = false`, `qmToasts = []`, `ctx.confirm = (m) => { qmConfirms.push(m); return qmAnswer; }`, `ctx.toast = (m) => qmToasts.push(String(m))` (ALL toasts captured), `qmSb` unset, `ctx._sb = null`, the cloud marker removed, `ctx.EI.qt = null`, `ctx._qOpenSnap = null`, and the shared mock inputs this feature touches reset (`qf-st` `Draft`, `qf-client`, `qf-num`, `qf-dt`, `qf-mkp`, the `ql-*` inputs). A helper `qmRun(fn)` runs a test body in `try/finally` that resets `ctx.EI.qt` and `ctx._qOpenSnap` and restores `ctx.toast`, `ctx.confirm`, `ctx.ensureSbAuth`, `ctx.updQtePoBtn`, `ctx.rQte`, `ctx.sv`, `ctx.logEv`, `ctx.open`, `ctx._sb` and removes `st_qt_cloud_migration_ts`. **Settle mechanism:** `qteCustGenerate()` returns `undefined` and the OK-path flow is fire-and-forget, so OK-path tests drain with `const qmSettle = () => new Promise(r => setTimeout(r, 0))` (a macrotask: every `await` in the flow resolves from microtasks of mocked promises, so the flow has completed when it fires); a controllable `ctx.ensureSbAuth` (the pattern at `tests/run.js:9535`) is resolved by the test and then settled. A custom Cloud mock `qmSb(cfg)` (the shared `mockSb` cannot be used: its `.is()` ends the chain as a Promise, but the update chain needs `.is(...).select()`): it records calls; after `update()`, `eq()`/`is()` return the chain and `select()` returns `Promise.resolve({ data: cfg.updateRows, error: cfg.updateError || null })` (or throws when `cfg.updateThrows`); without `update()`, `select('*').is(...)` returns `Promise.resolve({ data: cfg.selectRows || [], error: null })`.

**Retargeted existing test.** `SPEC-QTE-005 T-8: generating (and opening the dialog) writes nothing` (`:15600`) keeps its assertions but now sets `ctx.confirm = () => false` explicitly (the Cancel path writes nothing); its title gains "(Cancel path)". `qcFx()` resetting `confirm` removes the leak from the earlier tests that left it `true` (`:581`, `:15303`, `:15307`, `:15318`, `:15357`, `:15359`, `:15415`, `:15444`).

| Test | Covers | Assertions |
|---|---|---|
| T-1 | AC-1 | Draft, clean, list path, OK, then `await qmSettle()`: status `Sent`, a call-order spy shows `sv(K.qt, …)` **before** `logEv(…)`, one `status_changed` event (summary `Status: Draft → Sent (customer quote generated)`, actor `operator`, entity `quote`, no client name), exactly one toast `… marked Sent`, `DB.qt[0]` differs only in `status` (AC-13) |
| T-2 | AC-2 | Cancel: document opened, status `Draft`, no event, exactly one toast with "Status left as Draft", `confirm` called once with text containing "Click OK only if you are sending" |
| T-3 | AC-3 | for each of `Sent`/`Accepted`/`Declined`/`Expired`: `confirm` not called, status unchanged, no event, exactly one toast `Customer quote opened. Keep a copy of the PDF you send.`, no "set the status to Sent" text |
| T-4 | AC-4 | `ctx.open = () => null`: dialog stays open, no prompt, status `Draft`; then `ctx.open` restored and Generate again: prompt shown |
| T-5 | AC-5 | an unacknowledged warning (currency acknowledgement) and a block: nothing opens, `confirm` not called |
| T-6 | AC-6 | `prevQteDoc()` / Preview: `confirm` not called, status unchanged |
| T-7 | AC-7 | Cloud: (a) `ensureSbAuth` false, (b) `updateError`, (c) `updateRows: []` (also a soft-deleted quote), (d) the `update()` call **throws** (`updateThrows`) each leave `JSON.stringify(DB.qt)` byte-identical, local status `Draft`, no event, exactly one toast `Not marked as Sent: <reason>` with the four reason texts (d: "an unexpected error"); no `sv(K.qt)`; the refresh is not called |
| T-8 | AC-8 | Cloud, one returned row: the recorded update payload equals `{ status: 'Sent' }`, with `.eq('id', id)`, `.is('deleted_at', null)`, `.select()`; local status `Sent`; **`refreshQteFromSupabase` (spied) not called**, `sv(K.qt, …)` not called (the event's `sv(K.ev, …)` is), one event, exactly one toast |
| T-9 | AC-9 | case B: **exact sequence:** `qmFx(); ctx.EI.qt = 'qc1'; ctx.editQte('qc1'); qtMirror(); ctx._qOpenSnap = ctx.qteFormSnapshot();` — `editQte()` captures `_qOpenSnap` (`index.html:15277`) *before* any mirroring and mirroring changes what `qteFormSnapshot()` reads, so the snapshot is **recaptured after `qtMirror()`** to make the form clean again while the `ql-*` mock inputs are populated (`saveQte()` reads `qlFld` from the mock DOM) — then `qteCustFromModal()`; after `await qmSettle()` `qf-st` is `Sent`, `updQtePoBtn` called (spy), `qteFormSnapshot() === _qOpenSnap`, a following `saveQte()` keeps `Sent` (the saved record's status), list re-render called (spy), one toast `marked Sent` |
| T-10 | AC-10 (sequence: `editQte('qc1')` **without** `qtMirror()`, which is clean, then change a field for the dirty case — the pattern of the shipped guard test at `tests/run.js:15550`) | case C: editor open on this quote, form dirty (a field changed) / `_qOpenSnap` null / `qf-st` changed: `confirm` not called, status unchanged, `qf-st` and snapshot untouched, the unsaved-changes toast |
| T-11 | AC-11 | case A variants: editor open for a different quote; `EI.qt` set but `#ov-qt` closed; `EI.qt` null; and `qteUnsavedSave()` path (editor closed): prompt shown, mark succeeds, editor untouched |
| T-12 | AC-12 | `qteCustGenerate()` called directly returns `undefined` (not thenable); the document has opened and `#ov-qdoc` is closed on return; the id/number used by the prompt are those captured before `qteCustClose()` |
| T-13 | AC-14 | Draft quote with `linkedPOIds`: marked Sent (after `await qmSettle()`) |
| T-14 | AC-15 | case B (same exact sequence as T-9), with a controllable `ensureSbAuth` promise: the form is altered before it resolves; afterwards the form is untouched (`qf-st` still `Draft`, the altered field kept), status marked `Sent`, one toast "… still shows Draft"; **and** (case A at offer time) the editor for this quote is opened during the pending write: the form is untouched and the same warning toast shows |
| T-17 | AC-7d, B2 | `ctx.rQte` throws and `ctx.logEv` throws after a successful local write: still exactly one toast "marked Sent", status `Sent`; and a thrown `update()` gives exactly one "Not marked as Sent: an unexpected error" toast with `DB.qt` byte-identical |
| T-15 | mock hygiene | `confirm` default is `false` after `qcFx()`; `_sb` and the cloud marker are cleared after the Cloud tests; `qmToasts` reset |
| T-16 | REQ-QTE9-009 | `AI_SYSTEM_PROMPT` contains `offers to mark a Draft quote Sent`; `docs/user-guide.md` contains `Mark as Sent` and `Cancel keeps the quote as Draft`; `index.html` source contains the changelog line `offers to mark the quote Sent` |

**Test count:** 17 new tests; the retargeted test is unchanged in number: **1351 → 1368**.

**Existing tests (enumerated).** `tests/run.js:15586`–`:15603` and `:15820`–`:15823` call `qteCustGenerate()` synchronously and read `qcOpened` and the dialog state; with `qcFx()` resetting `confirm` to `false` they take the Cancel path and pass unchanged. `T-8 writes nothing` is the retargeted one above. No existing test asserts the old closing toast text.

**Mutation tests (each reverted in a scratch copy; the predicted test must fail).** M1 prompt removed, status set unconditionally (T-1, T-2) · M2 prompt shown for a non-Draft quote (T-3) · M3 status set before the document opens (T-4) · M4 status set on Cancel (T-2) · M5 failure path leaves `DB.qt` mutated (T-7) · M6 zero-row update treated as success (T-7c) · M7 `.is('deleted_at', null)` removed (T-8 payload) · M8 `qteMarkSent` sends the whole row / extra fields (T-8) · M9 editor `qf-st` not synced (T-9) · M10 snapshot not recaptured (T-9) · M11 dirty-form guard removed (T-10) · M12 `updQtePoBtn()` not called (T-9) · M13 `qteCustGenerate()` made `async` (T-12) · M14 event logged before the write (T-1 call-order spy) / on failure (T-7) · M15 event summary contains the client name (T-1) · M16 id read from `_qdocId` after `qteCustClose()` (killed in practice by T-1, T-7 and T-8: the write is then attempted for a null id) · M17 the re-check after the await removed (T-14) · M18 `sv(K.qt)` called in Cloud mode, or the refresh called (T-8) · M19 the flow without its `try/catch` (T-17) · M20 `logEv` without its `try/catch` (T-17) · M21 an editor opened during the write not warned (T-14).

## 5. C5 — documentation and housekeeping (standing checklist)
- **`AI_SYSTEM_PROMPT`**: the customer-quote paragraph gains exactly: `After a customer quote opens, if the quote is still Draft the portal offers to mark the quote Sent (it never does so without a confirmation; Sent, Accepted, Declined and Expired quotes are not prompted, and a quote open in the editor with unsaved changes is not offered). It offers to mark a Draft quote Sent only after the document has actually opened.` and, if the prompt states that status must be set manually, that sentence is corrected. No apostrophes in single-quoted strings.
- **Tracker and Notion:** add `QTE-GAP-016` (already in `docs/known-gaps.md`) to `docs/requirements-tracker.md` and the Notion mirror, and mark `QTE-GAP-015` closed in all three.
- **`docs/user-guide.md`**: a **new bullet** in the customer-quote section (after the "Pre-send dialog" bullet near `:126`; the old "set the quote status to Sent" wording exists only in the in-app toast, replaced in C3): `**Mark as Sent.** After the customer quote opens, if the quote is still Draft the app asks whether to mark it Sent. Click OK only if you are sending it to the buyer; Cancel keeps the quote as Draft (for example if you only previewed it). Quotes that are already Sent, Accepted, Declined or Expired are not asked, and a quote open in the editor with unsaved changes is not offered — save it first. Marking Sent changes only the status.`
- **In-app changelog** v2.9.111 block (including the line `Generating a customer quote now offers to mark the quote Sent`). The three version strings → v2.9.111 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description). `docs/version-history.md`, `CLAUDE.md` (version, test count, a short paragraph, sprint row), `STACKD_CONTEXT.md`, `docs/known-gaps.md` (`QTE-GAP-015` closed), the tracker, the Notion mirror.
- **Real-browser check** on a scratch copy with the `#auth-gate` overlay bypassed: generate a customer quote from the list and from the editor; verify the prompt appears, OK marks Sent in the list, Cancel keeps Draft, and the `confirm()` after `window.open` behaves (the REQ §5 browser risk).

## 6. Risks and rollback
If the quote's status changes during the Cloud sign-in await, `qteMarkSent` does not re-check Draft after the await and could overwrite that concurrent change in memory (the same accepted class as a Sheets pull or another device's refresh).
Rollback is a revert; no data migration to undo. Risks: a browser that auto-dismisses `confirm()` from a background opener reads as Cancel (the quote stays Draft, the safe default); a Sheets pull or another device's Cloud refresh can overwrite a locally marked Sent (accepted, `SEC-GAP-011` class); local-mode storage write failures are not detectable (`sv()`).

## 7. Self-review (author — NOT independent)
Verified against the live file: `qteCustGenerate` `:16758` (pop-up check, `qteCustClose()` then toast), `qteCustClose` `index.html:16711` (clears `_qdocId`), `qteCustFromModal`/`qteUnsavedSave`/`qteFormSnapshot`, `updQtePoBtn` `index.html:15203`, `rQte` `index.html:15174`, `logEv` (always ends in `sv(K.ev, …)`), `refreshQteFromSupabase` `index.html:6692` (void, calls `sv(K.qt)`/`rQte()`), `ensureSbAuth`, `persistQteChange` `index.html:6943` (not used), `mockSb` `:8687` (cannot be used: `.is()` ends the chain). Not verified: the real-browser behaviour of `confirm()` after `window.open`; the exact user-guide line numbers.

## 8. Disposition of spec-gate round 1 (v1: CONDITIONAL PASS, 3 blocking, 9 advisory; verified against the code)
**B1** (`refreshQteFromSupabase()` calls `sv(K.qt)`, `rQte()` and its own error toast, so "no `sv`" and "one toast" were false) → the refresh is **not called** (REQ-QTE9-005 edited in place); T-8/M18 assert it. **B2** (no `try/catch`: an exception meant no toast and no event) → C1/C2 `try/catch`, exception = failure, T-17, M19/M20. **B3** (OK-path tests cannot await a fire-and-forget flow) → the `qmSettle` macrotask drain and the controllable `ensureSbAuth`. **A4** → every new test is `testAsync`, placed after the last existing `testAsync`. **A5** → `qmFx`/`qmRun` resets and `finally` restores. **A6** → every new test is `testAsync`, `qmAnswer = false` unless OK is under test. **A7** → T-1 call-order spy. **A8** → T-9 mirrors inputs with `qtMirror()`. **A9** → the user-guide change is an addition; the old wording is only in the toast. **A10** → the re-check also covers an editor opened during the write (C2, T-14). **A11** → blank legacy status is not Draft (strict, noted in C1). **A12** → separate reason "the quote is no longer a Draft". The citation script ignored bare `:NNNN`; key citations now use the `index.html:NNNN` form.

**Confirmatory round 2 (v2: CONDITIONAL PASS, 1 blocking test-plan wording, 5 advisory) — applied in place:** the exact `editQte` / `qtMirror` / snapshot-recapture sequence for T-9 and T-14 (and the unmirrored one for T-10); `QTE-GAP-016` added to the tracker items; the toast fallback `This quote`; the concurrent-status note; `qmRun` resets `EI.qt` and `_qOpenSnap`.

**Build-gate record (v2.9.111, PASS, 0 blocking):** the `qteUnsavedSave()` variant of T-11 is covered by the "EI.qt stale after the modal closed" variant (that path closes `#ov-qt` before the dialog opens, so it is the same code path); M16 was killed by T-1/T-7/T-8, not T-12. Advisories accepted: a legacy blank status is strict non-Draft (SPEC A11); Cloud success is in memory only (REQ-QTE9-005). Real-browser check run on a scratch copy with the auth overlay bypassed: confirm appears after the document opens; OK shows SENT in the list; Cancel keeps Draft; a Sent quote is not asked; no page errors.
