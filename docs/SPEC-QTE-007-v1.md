# SPEC-QTE-007: Quote pricing safety net — zero-margin guard, pass-through flag, blank-markup block, insurance default of zero on new quotes

**Status:** v1 — DRAFT, not yet spec-gated. Implements `docs/REQ-QTE-007-v5.md` (requirements-gate: round 1 FAIL → rounds 2–3 CONDITIONAL PASS, 0 blocking). Run `node scripts/check-req-citations.js docs/SPEC-QTE-007-v1.md` before submission.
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
In the existing Mkp `<td>` (`:15529`, which ends `…inherit quote-level ' + quoteMarkup + '%"></td>'`): add `(mkpDisabled ? ' disabled' : '')` to the `<input id="ql-mkp-…">` attributes, and, **before the closing `</td>`**, append (same cell — no new column, so `colspan="15"` at `:15544` and `min-width:1080px` at `:15507` are unchanged):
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
- `AI_SYSTEM_PROMPT` (`index.html:12882`): add one paragraph (no apostrophes in the single-quoted strings): the customer quote now asks you to acknowledge any line with no margin or priced below cost; the **Pass-through** checkbox in the Markup cell marks a line sold at landed cost on purpose (and exempts it from the no-margin acknowledgement); a blank quote-level Markup % is now an error (enter 0 if none); new quotes default insurance to 0 — clearing the Insurance % Override field means "use the global rate". Update its self-description line (`:12883`) to v2.9.108.
- **Three version strings**: `<title>` (`:9`), the nav badge (`:1396`), `AI_SYSTEM_PROMPT` self-description (`:12883`) — then `grep -n "v2\.9\.107"` to confirm none remain outside history text.
- In-app changelog: prepend a v2.9.108 block (bullets: acknowledgement on no-margin/below-cost lines; Pass-through checkbox; blank markup error; insurance defaults to 0 on new quotes; existing quotes unchanged).
- `docs/version-history.md` row; `docs/user-guide.md` → **Quotes** section (`:105`): the four behaviours, the "clear the insurance field = global rate" caution, and that unticking Pass-through blanks the line's markup (reverts to the quote-level markup); `docs/known-gaps.md` new gaps **QTE-GAP-009** (warning fires only at customer-document generation, not at Accepted/PO conversion), **-010** (legacy deliberate explicit-0 lines newly warn; unticking Pass-through blanks the markup), **-011** (`rfqLandedGBP()` still folds in 0.5% insurance; global `QR.insRate` unchanged, so setting it to 0 in Settings reprices inheriting legacy quotes), **-012** (AI-created and RFQ-derived lines keep the silent quote-level markup fallback); `CLAUDE.md` (version, test count, a v2.9.108 paragraph, gaps table); `STACKD_CONTEXT.md` backlog rows (add `REQ-QTE-008` as next, mark this shipped); `docs/requirements-tracker.md` row; Notion tracker row (aggregate wording only).

---

## 3. Data flow and state
- **State:** `l.passThrough` lives on the `cQL` entry, written only by `qlPassThrough()` (and copied by `editQte()`'s `Object.assign`, `:15180`). It is read by `rQLT()`, `saveQte()` (carry) and `qteFormSnapshot()` from `cQL`, never from the DOM.
- **Persistence:** `out.passThrough = true` inside the saved line; the four Cloud row builders carry `lines` opaquely (reviewer-confirmed), so no builder change.
- **Pricing:** unchanged. The flag does not enter `cQte()`; the stored/typed Mkp does.
- **Insurance:** `openQte()` writes `'0'` to the field; `cQteLine()` (`:15049`) treats a stored `0` as an override of the global rate; blank inherits.

---

## 4. Test plan (`tests/run.js`)
**Step 0 (before any code change): capture goldens** by running the *unmodified* app on a fixed legacy quote fixture and recording `cQte()` totals/`lineCalcs` and `qteCustomerModel()` rows/total as **hard-coded literals** in the new tests (T-16). The fixture is a QTE-0003-shaped legacy quote (3 lines, quote markup 0, no line overrides) **and** a normal legacy quote (markup 15, insurance inherited). A test cannot run "before and after"; these literals are the before.

**Harness hygiene:** every new test that depends on them sets/resets `qf-insRate`, `qf-mkp`, `qf-st` and the pass-through mock input (`ql-pt-<rid>`) itself, in addition to `saveQteSetup()` (`:907`), `qtFx` (`:15094`), `qtForm` (`:15114`). `openQte()` leaves `'0'` in the module-level mock. `qtMirror()` (`:15102`) must be extended to mirror `ql-pt-<rid>` `.checked = !!l.passThrough` (the mock has no `.type`); `qtMirror()` is called before anything that syncs. `testAsync` for any async test. **No existing test is expected to change** (verified by the REQ-gate reviewer on a scratch copy: 1300/1300 after each change); the full suite is re-run after every step.

| T | AC | Test |
|---|---|---|
| T-1 | 1 | Quote markup 0, no overrides: `qteCustWarnings` returns `nm:0`.. each `lvl:'ack'`; `qteCustBlocked` true until acknowledged (`_qdocAcks[q.id+'\|nm:0']`), then false |
| T-2 | 2 | Line `passThrough:true`, markup 0 → no `nm:` for it; an unflagged sibling still gets `nm:` |
| T-3 | 3 | `markup:-10` line → `bc:i`, no `nm:`; flagged negative line → still `bc:i` |
| T-4 | 4 | QTE-0003-shaped fixture: one `nm:` per line, `qteCustomerModel` rows/total **equal the pinned literals** |
| T-5 | 5 | Legacy explicit-0 line warns; `qlPassThrough` tick then re-save → warning gone |
| T-5b | — | Positive markup → no new warning; `markup:NaN`/non-numeric → neither branch |
| T-5c | — | Cost-0 + markup-0 line yields both `nc:` and `nm:`; all new keys distinct from the existing key list |
| T-6 | 6 | Tick: `cQL[i].passThrough === true`, `markup === 0`; `rQLT()` html contains `id="ql-pt-<rid>" checked` and the Mkp input has `disabled` |
| T-6b | 6b | Two lines; type a new description into line 2's mock input; tick line 1 → line 2's typed description is in `cQL` after the re-render (sync-first); untick likewise |
| T-6c | 6c | Flagged line with stored markup 20: `rQLT()` html shows value 20, **no** `disabled`, contains "Flagged pass-through but markup is not 0"; `saveQte` persists 20 unchanged; `cQte` prices at 20 |
| T-7 | 7 | Untick: `'passThrough' in line === false`, `'markup' in line === false`; Mkp renders blank |
| T-8 | 8 | Save with a flagged and an unflagged line: saved flagged line `passThrough === true`; saved unflagged line `'passThrough' in line === false` (assert on `saveQte()` output); `editQte()` reload → `cQL` has the flag |
| T-9 | 9 | Flagged linked line `qteUnlink` → `lid*` cleared, `passThrough` still true |
| T-10 | 10 | Fixture line already explicit Mkp 0: `qteFormSnapshot()` differs after toggling only `passThrough` |
| T-11 | 11 | Customer document html for a flagged line contains no "pass-through" text (T-2-sentinel style); `prevQteDoc` html contains "(pass-through)" |
| T-12 | 12 | Two supplier-attributed lines in one Accepted-transition save, one flagged: exactly **one** `DB.liPending` candidate (the unflagged one) — proves the skip is per-line |
| T-13 | 13 | `qf-mkp` `''` and `'abc'` → `saveQte` aborts, `qt-verr` contains the message, `DB.qt` unchanged; `'0'` saves with `markup === 0` |
| T-13b | 13b | `editQte` of a quote with `markup: null` → `qf-mkp` is `'null'`; `saveQte` blocked |
| T-13c | 13c | Quote with the `markup` key absent → `qf-mkp` `'15'`; not blocked |
| T-14 | 14 | `openQte()` → `qf-insRate === '0'`; fill + `saveQte` → `qt.insRate === 0`; `ctx.QR.insRate === 0.005` |
| T-14b | 14b | AI `create_quote` action and `openConvertToQuote` → `qf-insRate === '0'` |
| T-15 | 15 | Legacy quote (no `insRate`): `editQte` → `qf-insRate === ''`; `cQte` equals the pinned literal (0.5% inherited) |
| T-15b | 15b | Re-save a legacy quote untouched → `'insRate' in qt === false` |
| T-15c | 15c | New quote, field cleared → `'insRate' in qt === false` |
| T-16 | 16 | Legacy fixtures vs pinned literals for `cQte()` and `qteCustomerModel()`; `Object.keys(qteCustomerModel(q))` equals the pre-change key list |

**Mutation tests (each run in a scratch copy; each must fail exactly the listed tests, then be restored):**
M1 revert C2 (`'0'` → `''`) → T-14, T-14b. M2 drop `QTE_MKP_KEYS.forEach` (C6a) → T-8 (and T-12 if it relies on the saved flag). M3 remove the `nm:` branch → T-1, T-4, T-5. M4 remove the `!r.l.passThrough` exemption → T-2. M5 remove the `bc:` branch → T-3. M6 remove the C3 check → T-13. M7 remove the C6b skip → T-12. M8 remove `!!l.passThrough` from the snapshot → T-10. M9 make `qlPassThrough` skip `syncQLFromDOM()` → T-6b. M10 force `disabled` for every flagged line (drop `mkpIsZero`) → T-6c. Expected final count: 1300 + ~26.

**Real-browser check (mandatory at build-gate, Playwright, recorded):** tick/untick Pass-through and re-render; a flagged line with a non-zero markup renders enabled with the note; the customer-quote dialog shows the `nm:`/`bc:` checkboxes and blocks Generate until ticked; blank quote-level Markup % shows the error; a new quote opens with Insurance % Override `0`.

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

## 8. Self-review (author — NOT independent)
Verified against live code this session: every `index.html` anchor cited above (`openQte`, `editQte`, `rQLT` and its `colspan`/`min-width`, `syncQLFromDOM`, `qlFld`/`qlEffectiveMarkupInput`, `vQte`, `saveQte` literal/promotion/price-history, `qteFormSnapshot`, `qteCustWarnings`/`qteCustBlocked`/`qteCustRefresh`/`qteCustGenerate`, `prevQteDoc` columns), and the test helpers `saveQteSetup`, `qtFx`, `qtMirror`, `qtForm` in `tests/run.js`.
**Not verified:** the exact golden literals (captured in Step 0 at build time); the precise mock behaviour of `disabled` and `.checked` (hence the Playwright check); whether the three `rQLT` insertion points are byte-exact (the implementer re-reads `:15516-15530` before editing); the final new-test count (~26 estimated). No independent review of this SPEC has run.
