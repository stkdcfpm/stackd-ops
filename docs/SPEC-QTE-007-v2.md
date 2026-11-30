# SPEC-QTE-007: Quote pricing safety net — zero-margin guard, pass-through flag, blank-markup block, insurance default of zero on new quotes

**Status:** v2 — **spec-gate: PASS** (round 1 CONDITIONAL PASS, 0 blocking, 11 advisory, all addressed in §9; round 2 **PASS**, 0 blocking, four trivial notes). Built as v2.9.108; build-gate and security-gate results are in §10. Implements `docs/REQ-QTE-007-v5.md` (requirements-gate: round 1 FAIL → rounds 2–3 CONDITIONAL PASS, 0 blocking). Run `node scripts/check-req-citations.js docs/SPEC-QTE-007-v2.md` before submission.
**Version target:** v2.9.108. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (the new per-line key rides inside the existing `lines` jsonb; no localStorage key/entity change; no Supabase column). `schema-migration-reviewer` to confirm.
**Deploy order:** no migration, so none. Any device should hard-refresh after deploy (see §7, older-client note).
**GDPR / data flow:** none — one boolean on an existing record; no free text, no new external flow.
**Branch / baseline:** main `135f2cf` + the REQ/SPEC docs (v2.9.107, 1300/1300). Citations below were measured against that tree.

---

## 1. Change list

| # | REQ | Location (`index.html`) | Change |
|---|---|---|---|
| C1 | 002/006 | beside `QTE_LINK_KEYS` (`:15271`) | new constant `QTE_MKP_KEYS = ['passThrough']` |
| C2 | 004 | `openQte()` `:15157` | `qf-insRate` prefill `'0'` |
| C3 | 003 | `vQte()` | reject blank/non-finite `qf-mkp` |
| C4 | 002 | `rQLT()` Mkp cell `:15529` | Pass-through checkbox, conditional `disabled`, note |
| C5 | 002 | after `qlCbmTyped()` `:15309` | new `qlPassThrough(rid)` |
| C6 | 002/006 | `saveQte()` line literal `:15705-15720`, promotion loop `:15852` | carry list; early skip |
| C7 | 002 | `qteFormSnapshot()` `:16494` | add `!!l.passThrough` |
| C8 | 001 | `qteCustWarnings()` `:16394` | `nm:`/`bc:` acknowledge warnings |
| C9 | 002 | `prevQteDoc()` `:16518` | internal-sheet marker |
| C10 | docs | `AI_SYSTEM_PROMPT` `:12882`, 3 version strings, changelog, user guide, known gaps, version history, `CLAUDE.md`, `STACKD_CONTEXT.md`, requirements tracker | per standing checklist |

`qteCustomerModel()`, `cQte()`, `cQteLine()`, `qteSellTotals()`, `qteEffectiveMargin()` and `editQte()` are **not modified** (REQ-QTE7-001, -005).

---

## 2. Detailed changes

### C1 — `QTE_MKP_KEYS`
Immediately after `var QTE_LINK_KEYS = [...]` (`index.html:15271`):
```js
// REQ/SPEC-QTE-007: per-line markup-intent keys. A SEPARATE list from QTE_LINK_KEYS on purpose — qteUnlink() deletes every key
// in QTE_LINK_KEYS (index.html:15453), and a pass-through choice must survive unlinking. REQ-QTE-008 extends this list.
var QTE_MKP_KEYS = ['passThrough'];
```
`qteUnlink()` is **not** changed (it keeps iterating `QTE_LINK_KEYS` only).

### C2 — insurance prefill (`openQte()`, `index.html:15157`)
Replace `G('qf-insRate').value = '';` with `G('qf-insRate').value = '0';` **on the new-quote path only**. `editQte()` (`:15192`, `q.insRate !== undefined ? String(q.insRate) : ''`) is untouched. `QR_DEFAULTS.insRate` (`:4722`), Settings and `rfqLandedGBP()` are untouched. This is the single `openQte()` body, so every caller gets it: the New Quote button (`:380`), the AI `create_quote` action (`:13326`) and `openConvertToQuote` (`:16219`, reached from `ordConvertToQuote`). Because `saveQte()` persists `qt.insRate` only when the field is non-blank (`:15782`), a new quote stores `insRate: 0`; clearing the field stores no key and inherits the global rate (documented, REQ-QTE7-004).

### C3 — blank markup is an error (`vQte()`)
After the existing `Add at least one line item` check:
```js
var mkRaw = String(G('qf-mkp') ? G('qf-mkp').value : '').trim();
if (mkRaw === '' || !isFinite(+mkRaw)) errs.push('Enter a markup %, or 0 if you intend none');
```
`saveQte()` already begins `if (!vQte()) return;` (`:15699`), and the existing `var markup = +G('qf-mkp').value||0;` (`:15729`) is **left as is** — after C3 it can only see a finite value. Range enforcement is out of scope. `calcQte()`/`rQLT()` keep reading `+G('qf-mkp').value` (NaN while blank; unchanged, disclosed).

### C4 — `rQLT()` Mkp cell
Inside the `cQL.map(function(l){...})` of `rQLT()` (`:15494`), before the `return`, compute:
```js
var pt = !!l.passThrough;
var mkpIsZero = (l.markup !== undefined && l.markup !== null && l.markup !== '' && +l.markup === 0);
var mkpDisabled = pt && mkpIsZero;     // disabled ONLY for the shape the tick produces; a flagged line with any other stored value stays editable
```
The existing Mkp `<td>` (`:15529`) ends in **one trailing literal**, `'%"></td>'` (the `title="Blank = inherit quote-level ' + quoteMarkup + '%"` attribute, the tag close, then `</td>`). **That literal must be split** so `disabled` lands *inside* the tag: replace `'%"></td>'` with `'%"' + (mkpDisabled ? ' disabled' : '') + '>' + <label> + <note> + '</td>'`, where `<label>` and `<note>` are the two expressions below (same cell — no new column, so `colspan="15"` at `:15544` and `min-width:1080px` at `:15507` are unchanged). The reviewer's scratch build confirmed the label placement, the `\'` quoting in `onchange` and the `checked` rendering are valid:
```js
+ '<label style="display:block;font-size:.42rem;color:var(--m);white-space:nowrap;" title="Pass-through: sold at landed cost with no markup — for costs you pass on at cost (customs, fees)"><input type="checkbox" id="ql-pt-' + l.rid + '"' + (pt ? ' checked' : '') + ' onchange="qlPassThrough(\'' + l.rid + '\')"> Pass-through</label>'
+ ((pt && !mkpIsZero) ? '<div style="font-size:.4rem;color:#a15c00;">Flagged pass-through but markup is not 0</div>' : '')
```
`rQLT()` **displays the stored `l.markup` and never forces a value** (REQ-QTE7-002): the existing `mkpVal` (`:15516`) is unchanged. A disabled input still yields its `.value` to `syncQLFromDOM()` (`:15303`) and `qlEffectiveMarkupInput()` (`:15235`), so a ticked line's `0` round-trips.

### C5 — `qlPassThrough(rid)`
New function after `qlCbmTyped()` (`:15309`):
```js
// REQ/SPEC-QTE-007. The checkbox is read DIRECTLY (.checked), never through qlFld() — the mock DOM has no .type. Sync FIRST in both directions.
function qlPassThrough(rid) {
  syncQLFromDOM();                                  // other lines' typed values survive the re-render (the old addQteLine() bug class)
  var l = qlLine(rid); if (!l) return;
  var cb = G('ql-pt-' + rid);
  if (cb && cb.checked) { l.passThrough = true; l.markup = 0; }
  else { delete l.passThrough; delete l.markup; }   // delete AFTER the sync, or the still-'0' DOM value would be read back as an explicit 0
  rQLT(); calcQte();
}
```

### C6 — `saveQte()`
(a) **Carry.** After the existing `QTE_LINK_KEYS.forEach(...)` line (`:15720`), inside the same `cQL.map` callback and before `return out;`:
```js
QTE_MKP_KEYS.forEach(function(k){ if (l[k]) out[k] = l[k]; });   // conditional: only when truthy — a legacy line must never gain passThrough:false/undefined
```
(b) **Promotion exclusion.** The Accepted-transition block (`:15851`) iterates the saved `lines` (`lines.forEach(function(l) {`, `:15852`); its three push sites are `:15867`, `:15886`, `:15898`. Add, as the **first statement of that callback**: `if (l.passThrough) return;` — `return` is `continue` inside a `forEach` callback, so other lines in the same save are still processed (asserted by T-12).
(c) `markup` (`:15729`), the `priceHistory` trigger (`:15740`, `lastV.markup !== effM`) and every other `saveQte()` path are unchanged. **Stated consequence:** ticking Pass-through changes a line's effective markup, so the next save appends a `priceHistory` entry with the new `markup` — correct and intended.

### C7 — snapshot
`qteFormSnapshot()` per-line array (`:16494`, currently ending `…, l.lid || '', !!l.costManual, !!l.cbmManual ]`): append `, !!l.passThrough` before the closing `]`. Read from `cQL` state (like `lid`/`costManual`), not via `qlFld`.

### C8 — warnings
In `qteCustWarnings()` (`:16394`), inside the existing `m.rows.forEach(function(r, i) {...})`, after the `zeroPrice` line:
```js
var qMk = +q.markup || 0;                                   // identical coercion to qteCustomerModel() (index.html:16328) — warning and price cannot diverge
var effMk = qteEffectiveMargin(r.l, qMk);
if (effMk < 0) out.push({ k: 'bc:' + i, lvl: 'ack', t: 'Line ' + (i+1) + ' is priced BELOW cost' });
else if (effMk === 0 && !r.l.passThrough) out.push({ k: 'nm:' + i, lvl: 'ack', t: 'Line ' + (i+1) + ' has no margin — tick Pass-through on the line if this is intentional' });
```
`NaN` satisfies neither branch (no warning). The `t` strings contain only an integer and fixed text; the dialog renders them through `san()` (`qteCustRefresh()`, `:16432`) like every other warning. Keys `nm:<i>`/`bc:<i>` are unique against `sup:`, `sku:`, `bd:`, `nc:`, `zp:`, `frzero`, `frest`, `frexc`, `val`, `past`, `dt`, `st`, `cur`, `drift`, `ph:`, `long`, `mail`, `nol`, `zero`. `qteCustBlocked()` (`:16430`) and `qteCustGenerate()` (`:16476`) already enforce any `ack` key (re-checked at generate time), and `qteCustRefresh()` prunes ticks for warnings that no longer exist — no change needed in either. `qteCustomerModel()` gains no field.

### C9 — internal costing sheet
`prevQteDoc()` has no per-line markup or sell column (`:16514-16526`: supplier, description, qty, cost, freight, ins, duty, landed). Append the marker to the **description cell** (`:16518`): `san(l.desc||'') + (l.passThrough ? ' <em style="color:#8a7f82;">(pass-through)</em>' : '')`. The customer document (`qteCustomerDocHtml()`) is **not** touched, so the flag can never print on it.

### C10 — documentation and housekeeping (standing checklist)
- `AI_SYSTEM_PROMPT` (`index.html:12882`): **edit the existing Insurance paragraph at `:12926` (v2.9.89)**, which says insurance defaults to 0.5% and a blank override means inherit, so it does not read as contradicting the new default — append "(since v2.9.108 a NEW quote starts with the override at 0; existing quotes are unchanged)" — **and** add one new paragraph (no apostrophes in the single-quoted strings): the customer quote now asks you to acknowledge any line with no margin or priced below cost; the **Pass-through** checkbox in the Markup cell marks a line sold at landed cost on purpose (and exempts it from the no-margin acknowledgement); a blank quote-level Markup % is now an error (enter 0 if none); new quotes default insurance to 0 — clearing the Insurance % Override field means "use the global rate". Update its self-description line (`:12883`) to v2.9.108.
- **Three version strings**: `<title>` (`index.html:9`), the **nav-bar badge — the `.42rem` button on `index.html:226`** (v1 of this SPEC wrongly cited `:1396`, which is the changelog modal's top heading), and the `AI_SYSTEM_PROMPT` self-description (`:12883`). **Plus** the changelog modal's header at `:1396-1397` (a Rajdhani span showing the version next to a "Current release" label): when the new v2.9.108 block is prepended, that header and its "Current release" label move to the new block and the old block's label is removed. Then `grep -n "v2\.9\.107"` to confirm none remain outside history text.
- In-app changelog: prepend a v2.9.108 block (and move the header per the bullet above) (bullets: acknowledgement on no-margin/below-cost lines; Pass-through checkbox; blank markup error; insurance defaults to 0 on new quotes; existing quotes unchanged).
- `docs/version-history.md` row; `docs/user-guide.md` → **Quotes** section (`:105`): the four behaviours, the "clear the insurance field = global rate" caution, and that unticking Pass-through blanks the line's markup (reverts to the quote-level markup); `docs/data-model.md` (Quote optional fields, ~`:62-68`, updated for the freight fields in v2.9.107): list `lines[].passThrough` (optional boolean, key absent unless true) and note that a new quote stores `insRate: 0`; `docs/known-gaps.md` new gaps **QTE-GAP-009** (warning fires only at customer-document generation, not at Accepted/PO conversion), **-010** (legacy deliberate explicit-0 lines newly warn; unticking Pass-through blanks the markup), **-011** (`rfqLandedGBP()` still folds in 0.5% insurance; global `QR.insRate` unchanged, so setting it to 0 in Settings reprices inheriting legacy quotes), **-012** (AI-created and RFQ-derived lines keep the silent quote-level markup fallback), and **-013** (*Fixed v2.9.108*: a blank quote-level Markup % silently saved as 0 and priced every inheriting line at landed — a candidate cause of QTE-XXXX, unproven). REQ gap (f) (no admin role in the app) is **deliberately recorded in `REQ-QTE-008`'s gap list, not here**; `CLAUDE.md` (version, test count, a v2.9.108 paragraph, gaps table); `STACKD_CONTEXT.md` backlog rows (add `REQ-QTE-008` as next, mark this shipped); `docs/requirements-tracker.md` row; Notion tracker row (aggregate wording only).

---

## 3. Data flow and state
- **State:** `l.passThrough` lives on the `cQL` entry, written only by `qlPassThrough()` (and copied by `editQte()`'s `Object.assign`, `:15180`). It is read by `rQLT()`, `saveQte()` (carry) and `qteFormSnapshot()` from `cQL`, never from the DOM.
- **Persistence:** `out.passThrough = true` inside the saved line; the four Cloud row builders carry `lines` opaquely (reviewer-confirmed), so no builder change.
- **Pricing:** unchanged. The flag does not enter `cQte()`; the stored/typed Mkp does.
- **Insurance:** `openQte()` writes `'0'` to the field; `cQteLine()` (`:15049`) treats a stored `0` as an override of the global rate; blank inherits.

---

## 4. Test plan (`tests/run.js`)
**Step 0 (before any code change): capture goldens** by running the *unmodified* app on a fixed legacy quote fixture and recording `cQte()` totals/`lineCalcs` and `qteCustomerModel()` rows/total as **hard-coded literals** in the new tests (T-16). The fixture is a QTE-XXXX-shaped legacy quote (3 lines, quote markup 0, no line overrides) **and** a normal legacy quote (markup 15, insurance inherited). A test cannot run "before and after"; these literals are the before.

**Test mechanics (spec-gate findings 7–8):** `qteCustWarnings(q, m, text)` needs `m = qteCustomerModel(q)` and `text = {pb, terms, notes}`; the fixture must have a total above 0 (else a `zero` block appears) and `calc_sellUSD` set to `'AUTO'` via `qcQuote`/`qcFx` (`tests/run.js:15405`) (else the `drift` ack also blocks); acknowledgements are written as `ctx._qdocAcks[q.id + '|nm:0'] = true` (`_qdocAcks` is a module `var`, precedent `:15764`); the internal costing sheet is captured with `makePreviewMock()` (`:2575`, used at `:15486`). **Golden pins (T-4, T-15, T-16) depend on the module-level `QR`**, which other tests mutate (`qtFx` sets the fx rates), so each golden test **sets every `QR` field it depends on explicitly** (`insRate: 0.005`, `lclPerCBM`, `fcl20GP`, `fcl40HQ`, `dgSurcharge`, the three overhead values, `fxGBPUSD`) and restores them, so the literals do not depend on test order.

**Harness hygiene:** every new test that depends on them sets/resets `qf-insRate`, `qf-mkp`, `qf-st` and the pass-through mock input (`ql-pt-<rid>`) itself, in addition to `saveQteSetup()` (`:907`), `qtFx` (`:15094`), `qtForm` (`:15114`). `openQte()` leaves `'0'` in the module-level mock. `qtMirror()` (`:15102`) must be extended to mirror `ql-pt-<rid>` `.checked = !!l.passThrough` (the mock has no `.type`); `qtMirror()` is called before anything that syncs. `testAsync` for any async test. **No existing test is expected to change** (verified by the REQ-gate reviewer on a scratch copy: 1300/1300 after each change); the full suite is re-run after every step.

| T | AC | Test |
|---|---|---|
| T-1 | 1 | Quote markup 0, no overrides: `qteCustWarnings` returns `nm:0`.. each `lvl:'ack'`; `qteCustBlocked` true until acknowledged (`_qdocAcks[q.id+'\|nm:0']`), then false |
| T-2 | 2 | Line `passThrough:true`, markup 0 → no `nm:` for it; an unflagged sibling still gets `nm:` |
| T-3 | 3 | `markup:-10` line → `bc:i`, no `nm:`; flagged negative line → still `bc:i` |
| T-4 | 4 | QTE-XXXX-shaped fixture: one `nm:` per line, `qteCustomerModel` rows/total **equal the pinned literals** |
| T-5 | 5 | Legacy explicit-0 line warns; `qlPassThrough` tick then re-save → warning gone |
| T-5b | — | Positive markup → no new warning; `markup:NaN`/non-numeric → neither branch |
| T-5c | — | Cost-0 + markup-0 line yields both `nc:` and `nm:`; all new keys distinct from the existing key list |
| T-6 | 6 | Tick: `cQL[i].passThrough === true`, `markup === 0`; `rQLT()` html contains `id="ql-pt-<rid>" checked` **and `%" disabled>`** (the disabled attribute inside the Mkp tag) |
| T-6b | 6b | Two lines; type a new description into line 2's mock input; tick line 1 → line 2's typed description is in `cQL` after the re-render (sync-first); untick likewise. **Then call `addQteLine()` (another re-render) with `qtMirror()` between every step** and assert the flag, Mkp `0` and `disabled` persist |
| T-6c | 6c | Flagged line with stored markup 20: `rQLT()` html shows value 20, **does not contain `%" disabled>`** (assert that exact substring is absent — not any "disabled"), contains "Flagged pass-through but markup is not 0"; `saveQte` persists 20 unchanged; `cQte` prices at 20. **Second case: flagged line with blank markup** — enabled, note shown, no `nm:` when the effective markup (quote-level) is 15 and an `nm:`-exempt result when the effective markup is exactly 0 |
| T-7 | 7 | Tick, then **re-run `qtMirror()` so the mock Mkp reads `'0'`**, then untick: `'passThrough' in line === false`, `'markup' in line === false`; Mkp renders blank (without the re-mirror the delete-before-sync mutation M11 cannot be caught) |
| T-8 | 8 | Save with a flagged and an unflagged line: saved flagged line `passThrough === true`; saved unflagged line `'passThrough' in line === false` (assert on `saveQte()` output); `editQte()` reload → `cQL` has the flag |
| T-9 | 9 | Flagged linked line `qteUnlink` → `lid*` cleared, `passThrough` still true |
| T-10 | 10 | Fixture line already explicit Mkp 0: `qteFormSnapshot()` differs after toggling only `passThrough` |
| T-11 | 11 | Customer document html for a flagged line contains no "pass-through" text (T-2-sentinel style); `prevQteDoc` html contains "(pass-through)" |
| T-12 | 12 | Two supplier-attributed lines in one Accepted-transition save, one flagged: exactly **one** `DB.liPending` candidate (the unflagged one) — proves the skip is per-line |
| T-13 | 13 | `qf-mkp` `''` and `'abc'` → `saveQte` aborts, `qt-verr` contains the message, `DB.qt` unchanged; `'0'` saves with `markup === 0` |
| T-13b | 13b | `editQte` of a quote with `markup: null` → `qf-mkp` is `'null'`; `saveQte` blocked |
| T-13c | 13c | Quote with the `markup` key absent → `qf-mkp` `'15'`; not blocked |
| T-14 | 14 | `openQte()` → `qf-insRate === '0'`; fill the other header fields **individually, NOT via `qtForm()`** (`qtForm()` resets `qf-insRate` to `''`, `tests/run.js:15114-15116`, which would erase the prefill and make `qt.insRate === 0` unproven), push a `cQL` line, `qtMirror()` (it does not touch `qf-insRate`), `saveQte` → `qt.insRate === 0`; `ctx.QR.insRate === 0.005` |
| T-14b | 14b | AI `create_quote` action (precedent `tests/run.js:15867`) and `openConvertToQuote` (precedent `:5013`; `ordConvertToQuote` at `index.html:3774` reaches it) → `qf-insRate === '0'`; again without calling `qtForm()` afterwards |
| T-15 | 15 | Legacy quote (no `insRate`): `editQte` → `qf-insRate === ''`; `cQte` equals the pinned literal (0.5% inherited) |
| T-15b | 15b | Re-save a legacy quote untouched → `'insRate' in qt === false` |
| T-15c | 15c | New quote, field cleared → `'insRate' in qt === false` |
| T-16 | 16 | Legacy fixtures vs pinned literals for `cQte()` and `qteCustomerModel()`; `Object.keys(qteCustomerModel(q))` equals the pre-change key list |

**Mutation tests (each run in a scratch copy; each must fail exactly the listed tests, then be restored):**
**Predictions corrected after the reviewer's scratch run — several mutations legitimately fail more than one test; the rule is "fails the listed tests and nothing unrelated":** M1 revert C2 (`'0'` → `''`) → T-14, T-14b. M2 drop `QTE_MKP_KEYS.forEach` (C6a) → T-8, T-12, **T-5** (the re-saved quote loses the flag so `nm:` reappears). M3 remove the `nm:` branch → T-1, T-4, T-5, **T-2** (the unflagged sibling no longer warns), **T-5c**. M4 remove the `!r.l.passThrough` exemption → T-2, **T-5**. M5 remove the `bc:` branch → T-3. M6 remove the C3 check → T-13, **T-13b**. M7 remove the C6b skip → T-12. M8 remove `!!l.passThrough` from the snapshot → T-10. M9 make `qlPassThrough` skip `syncQLFromDOM()` → T-6b. M10 force `disabled` for every flagged line (drop `mkpIsZero`) → T-6c. **M11** in `qlPassThrough` delete `passThrough`/`markup` *before* `syncQLFromDOM()` → T-7 (needs the re-mirror step). **M12** add `'passThrough'` to `QTE_LINK_KEYS` → T-9. **M13** make the carry unconditional (`out[k] = l[k]`, emitting `passThrough:false`) → T-8's absence assertion. Expected final count: 1300 + 25 (T-1, 2, 3, 4, 5, 5b, 5c, 6, 6b, 6c, 7, 8, 9, 10, 11, 12, 13, 13b, 13c, 14, 14b, 15, 15b, 15c, 16).

**Real-browser check (mandatory at build-gate, Playwright, recorded) — the mock cannot prove any of these:** (1) the checkbox `onchange` really fires `qlPassThrough`; (2) a **disabled Mkp input's `.value` is read back by `syncQLFromDOM()`**: tick, click Add Line, then Save → persisted markup is 0 and the line is still ticked; (3) untick leaves a blank Mkp that inherits the quote-level markup; (4) **layout**: the 50px Mkp input plus the nowrap `.42rem` "Pass-through" label inside the fixed 15-column, 1080px-minimum table must not wrap, cause horizontal scroll, or misalign the `colspan="15"` history row; (5) a flagged line with a non-zero or blank markup renders enabled with the note; (6) toggling Pass-through on a saved quote whose line already has an explicit 0 triggers the unsaved-changes prompt (AC-10); (7) the customer-quote dialog shows the `nm:`/`bc:` checkboxes and keeps Generate disabled until ticked; (8) a real `<input type=number>` yields `''` for blank/non-numeric text in `qf-mkp` and shows the error; (9) a new quote opens with Insurance % Override `0`; (10) the internal costing sheet shows "(pass-through)" and the customer document does not.

---

## 5. Gate checklist
`spec-gate` (this doc) → implement → `build-gate` (spec compliance + the Playwright evidence) → `security-gate` (new `innerHTML` strings use only integers/fixed text and the existing `san()`; no new input is stored as text) → `schema-migration-reviewer` (confirm no schema change) → PR (not auto-created without the operator's say-so, per repo instruction). Citation script re-run on this SPEC.

---

## 6. Risks and rollback
- **Pricing change on all future quotes:** new quotes price insurance at 0 unless the operator enters a rate (intended; `REQ-QTE7-004`).
- **New friction:** quotes with a deliberate explicit-0 line now show an acknowledgement until the line is flagged (disclosed, `QTE-GAP-010`).
- **Rollback:** revert the commit; no data migration was run, no stored key changes shape. A quote saved with `passThrough: true` simply carries an ignored key on a reverted build (and is dropped on its next save there).

## 7. Older-client note (disclosed, same class as `QTE-GAP-007`)
A device still running the previous cached build will, on re-saving a quote that has a pass-through line, **drop `passThrough`** (its `saveQte()` line literal does not know the key), and will create new quotes with a blank insurance field (inheriting 0.5%). Hard-refresh every device after deploy.

---

## 9. Disposition of spec-gate round 1 (v1: CONDITIONAL PASS, 0 blocking, 11 advisory)
**1** nav-badge anchor corrected to `:226`; changelog-header move stated (C10). **2** C4 literal-split spelled out; T-6/T-6c assert the exact `%" disabled>` substring. **3** mutation predictions corrected (M2, M3, M4, M6) and the rule restated. **4** M11–M13 added for the load-bearing guards (T-7 re-mirror step added). **5** T-6b extended through `addQteLine()`; T-6c blank case added. **6** T-14/T-14b no longer use `qtForm()` after `openQte()`. **7** warning-test mechanics specified (fixture total > 0, `calc_sellUSD`, `_qdocAcks`, `makePreviewMock`). **8** golden tests set `QR` explicitly. **9** `docs/data-model.md`, gap (c)→QTE-GAP-013, gap (f) deliberately in REQ-QTE-008, and the existing `:12926` prompt paragraph edit added. **10** Playwright list expanded to ten checks. **11** test count corrected to 25.

## 8. Self-review (author — NOT independent)
Verified against live code this session: every `index.html` anchor cited above (`openQte`, `editQte`, `rQLT` and its `colspan`/`min-width`, `syncQLFromDOM`, `qlFld`/`qlEffectiveMarkupInput`, `vQte`, `saveQte` literal/promotion/price-history, `qteFormSnapshot`, `qteCustWarnings`/`qteCustBlocked`/`qteCustRefresh`/`qteCustGenerate`, `prevQteDoc` columns), and the test helpers `saveQteSetup`, `qtFx`, `qtMirror`, `qtForm` in `tests/run.js`.
**Not verified (at SPEC time; resolved at build, see §10):** the exact golden literals (captured in Step 0 at build time); the precise mock behaviour of `disabled` and `.checked` (hence the Playwright check); whether the three `rQLT` insertion points are byte-exact (the implementer re-reads `:15516-15530` before editing); the final new-test count (~26 estimated). Independent review: spec-gate rounds 1–2 (CONDITIONAL PASS then PASS).

---

## 10. Build errata (recorded at build, not a change of design)
- **`+''` is `0`, not `NaN`.** The REQ/SPEC say `calcQte()`/`rQLT()` read `+G('qf-mkp').value`, "which is NaN while the field is blank". It is `0`: the editor's live totals treat a blank quote-level markup as 0% while it is being edited. The saving rule is unaffected — `vQte()` blocks the save — and the known gap (QTE-GAP-013) states it correctly.
- **Test count:** 22 new tests (several T-ids are combined: T-5b/5c, T-13b/13c, T-15b/15c); 1300 → 1322.
- **M2** (dropping the carry list) also fails T-6c, which asserts the persisted flag.
- **Real-browser check:** the app is behind a client-side password overlay; the check ran against a scratch copy with only that overlay removed (no network, empty storage), compared with a pre-change baseline copy for layout (table 1170 → 1186 px, row 33 → 46 px). The browser evidence is 23/23.
- **Mutation record corrections (build-gate advisory 3):** M4 (remove the exemption) also fails T-6c (a flagged line inheriting a 0 quote markup expects no `nm:`), in addition to T-2 and T-5. M2 also fails T-6c. Both extras are legitimate. T-3 is the only test M5 fails.
- **Test fixtures contain no real data (security-gate):** the first draft of the golden fixture reused the real buyer name, quote number and supplier unit prices from the live incident; this is a public repo, so they were replaced with synthetic numbers (unit prices 20 / 10 / 5, quote total 4250) and the pinned literals were **re-proven against the unmodified app** (`T-16`, `T-15`, `T-15b/15c` pass on the pre-change `index.html`; the new-behaviour tests fail there, as they should).
- **Carry-list order (build-gate advisory 1):** the first build placed the `QTE_MKP_KEYS` carry before the `QTE_LINK_KEYS` line; it now follows it, as C6(a) specifies (no functional difference — the key sets are disjoint).
- **Layout numbers (reconciled, build-gate advisory 5):** measured like-for-like in the same populated state (three lines, typed descriptions/costs, one Markup override) on the pre-change baseline and on the new build: **table 1170 → 1186 px (+16), Markup column 66 → 82 px (+16), row height 33 → 46 px (+13)**. The grid already scrolled horizontally inside its 916 px wrapper before this change. A figure of 1214 px seen in a browser-script run was taken after saving and re-opening a quote, a different state with no matching baseline, so it is not comparable; the real-browser script's layout check is now an absolute row-height bound (<= 48 px) and the relative numbers above come from the separate like-for-like measurement.
- **Process:** security-gate PASS (two LOW observations: unescaped `l.rid` in inline handlers is a pre-existing class, now logged as SEC-GAP-028; the real quote number QTE-XXXX appears in docs, consistent with the repo's existing practice of citing real invoice numbers, no buyer/supplier/amount named). build-gate CONDITIONAL PASS, 0 blocking, 6 advisory, applied.
