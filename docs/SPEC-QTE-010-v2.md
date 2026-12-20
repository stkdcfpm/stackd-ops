# SPEC-QTE-010: Quote margin guard

**Status:** v2 — `spec-gate` round 1 on v1: CONDITIONAL PASS (B1–B3 blocking, A1–A9 advisory; map in §7). v1 was DRAFT, not yet gated. Implements `docs/REQ-QTE-010-v4.md` (requirements-gate round 3 CONDITIONAL PASS, C-1 and A-1…A-6 folded into v4; A-7 resolved by the operator 2026-12-20: **unchanged lines on an already Sent/Accepted quote are grandfathered**). Run `node scripts/check-req-citations.js docs/SPEC-QTE-010-v1.md` before submission.
**Version target:** next free version after `main` (v2.9.127 at time of writing; renumber at build). **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none — two new optional per-line keys ride inside the existing `lines` jsonb; one new local Settings key on `AS` (`K.as`, local-only). No Supabase migration; `schema-migration-reviewer` expected to confirm "no change".
**Baseline:** `main` v2.9.127, `1460/1460`. Citations measured against that tree and **must be re-measured at build** (the file moves).

---

## 1. Change list

| ID | What | Where (`index.html`, v2.9.127) |
|---|---|---|
| C1 | Pure helpers: `qteMinMargin()`, `qteLineMargin(m)`, `qteMinMarkupFor(floor)`, `qteLineFlag(m, landed, passThrough, floor)` | immediately after `qteEffectiveMargin()` (`:16185`) |
| C2 | `qteFormCalc()` — the single form→`{lines, lineCalcs, markup}` computation shared by badge, load-time capture and `vQte()` | before `calcQte()` (`:16910`) |
| C3 | `qteLineGuardState(l, landed, quoteMarkup)` — flag + justified decision, returns `{state, margin, floor, minMarkup, why}` | after C1 |
| C4 | Badge: `qteGuardBadgeHtml(rid)` rendered in the Mkp cell by `rQLT()` (`:16798`), refreshed **in place** by `calcQte()`; whole-quote Margin figure beside `qt-mkp-disp` (`:3249`) | `rQLT()`, `calcQte()`, HTML `:3249` |
| C5 | `qteAskJustify(ctx)` + overlay `#ov-qjust` placed **after** `#ov-qt`/`#ov-qmk` (`:3292`); handlers `qjCancel/qjOk/qjCount` | next to `qteAskMarkup()` (`:16615`) |
| C6 | `qlJustify(rid)` — the badge button handler: routes `m ≥ 0`/no-price/no-cost → `qteAskJustify`; `m < 0` → below-cost reason dialog (A-2: sets **only** `belowCostReason`) | after `qlMarkupChanged()` (`:16482`) |
| C7 | `editQte()` captures transient `_qGuardLoaded` (`rid → {mk, pt, landed}`); `openQte()` clears it; every `_qOpenSnap = null` site (`:17245`, `:17291`, `:17636`) clears it | `:16265`, `:16297` |
| C8 | `vQte()` gate (a): new check after the per-line rule (`:17009`) | `:16995` |
| C9 | `qteCustWarnings()` gate (b): replaces `nm:`/`bc:` `ack` keys (`:17743-17744`) with `block`/`warn` keys | `:17729` |
| C10 | `saveQte()`: carry `lowMarginReason`/`lowMarginMk` with a **non-truthy** rule (`:17040`); log `low_margin_justified`; strip on creation paths | `:17017` |
| C11 | `qteFormSnapshot()` adds the two keys (`:17871`) | `:17871` |
| C12 | `qlPassThrough()` tick/untick clears the keys (`:16461`) | `:16461` |
| C13 | Settings: `c-minmargin` input, `rCfg()` prefill, `saveCfg()` validate-then-assign, `doImport()` normalise | `:14840`, `:14947`, `:15405`, HTML `:647` |
| C14 | Documentation, `AI_SYSTEM_PROMPT`, version strings, in-app changelog | below |
| C15 | Tests, retargeted tests, mutation list | `tests/run.js` |

## 2. Detailed design

### C1 — pure helpers (no DOM, no globals except `AS`)
```js
// REQ-QTE-010: the ONLY places the floor and the margin formula live.
function qteMinMargin() { var v = AS && AS.minMarginPct; return (typeof v === 'number' && isFinite(v) && v >= 0 && v < 100) ? v : 10; }
function qteLineMargin(m) { m = +m; return (isFinite(m) && 100 + m > 0) ? m / (100 + m) * 100 : NaN; }   // margin on price, percentage points
function qteMinMarkupFor(f) {   // displayed minimum markup, rounded UP to 2 dp, float-noise-safe
  if (!(f > 0)) return null;                                           // floor 0 -> caller prints "more than 0%"
  return Math.ceil((f * 100 / (100 - f)) * 100 - 1e-9) / 100;          // f=10 -> 11.12, f=20 -> 25.00
}
// Flag only; justification is decided in qteLineGuardState(). tol = 1e-5 pp (REQ §2.2 C-1: absorbs qteR6 storage rounding).
function qteLineFlag(m, landed, pt, f) {
  if (pt && !(+m < 0)) return null;                                    // pass-through exempts every NON-negative state; below-cost is never exempt (REQ §2.6)
  m = +m; landed = +landed;
  if (!isFinite(m) || !isFinite(landed)) return 'nan';
  if (landed <= 0) return 'nolanded';
  if (landed * (1 + m / 100) <= 0) return 'noprice';                  // S <= 0 (covers m <= -100)
  if (m < 0) return 'below';
  if (m <= 0) return 'zero';
  return qteLineMargin(m) < f - 1e-5 ? 'low' : null;
}
```
`m <= 0` for `m === 0` is reached only when `m` is not `< 0`; the explicit `'zero'` clause keeps floor 0 flagging exactly zero. A `NaN`/non-finite input is flagged (`'nan'`) rather than silently passing — fail closed.

### C2 — `qteFormCalc()` (A-1: one code path)
Returns `{ mode, markup, lines, lineCalcs, ff, totalCBM }` built **exactly** as `calcQte()` (`:16910-16922`) and `saveQte()` (`:17019-17048`) do: `lines[i] = {cost, cbm, dg, dutyPct, markup: qlEffectiveMarkupInput(rid), insRate: qlEffectiveInsInput(rid)}`, `totalCBM` summed from `qlFld(rid,'cbm')`, `lineCalcs = lines.map(cQteLine(l, QR, mode, totalCBM, G('qf-insRate').value, ff.ft))`, `markup = +G('qf-mkp').value || 0`. **`calcQte()` and `saveQte()` are not refactored onto it** (their output is pinned by goldens; touching them is risk for no benefit); instead test **T-C2-EQ** asserts `qteFormCalc().lineCalcs` deep-equals the lineCalcs `calcQte()`/`saveQte()` compute for several fixtures (included/separate/excluded, insurance override, DG, linked lines). Any future drift fails that test.

### C2b — one source for the line the guard reads (B1)
`cQL` markup is stale until `syncQLFromDOM()` (the Mkp input is `oninput="calcQte()"` only), while `saveQte()` persists `qlEffectiveMarkupInput(rid)`. The guard therefore **never reads `l.markup` from `cQL`**. New helper:
```js
function qteGuardView(l, fcLine) { var v = Object.assign({}, l); v.markup = fcLine.markup; return v; }   // fcLine = qteFormCalc().lines[i]: the live-form markup (blank -> '' -> inherits), exactly what saveQte() persists
```
`cQL` still supplies the non-DOM state (`passThrough`, `belowCostReason`, `lowMarginReason`, `lowMarginMk`). **Every** caller — the badge refresh (C4), `qlJustify()` (C6), the load capture (C7), `vQte()` gate (a) (C8) — builds `qteGuardView(cQL[i], fc.lines[i])` and passes the view to `qteLineGuardState()`. `qteCustWarnings()` (C9) works on a saved quote, so it passes the stored line. Test T-G13b: set the mock Mkp input **without** syncing; the guard and `vQte()` judge the typed value (and a mutation that passes the raw `cQL` line fails it, M20).

### C3 — `qteLineGuardState(l, landed, quoteMarkup)`
```js
function qteLineGuardState(l, landed, quoteMarkup) {
  var f = qteMinMargin(), m = qteEffectiveMargin(l, quoteMarkup), flag = qteLineFlag(m, landed, !!l.passThrough, f);
  var out = { state: 'ok', margin: qteLineMargin(m), floor: f, minMarkup: qteMinMarkupFor(f), markup: m, flag: flag };
  if (l.passThrough && !flag) { out.state = 'pt'; return out; }
  if (!flag) return out;
  var below = (m < 0);                                              // B2: ONE rule for every flag - a negative effective markup is below-cost whatever else is wrong with the line
  if (flag === 'nan') { out.state = 'low'; out.nojustify = true; return out; }   // non-finite markup/landed: never justifiable; the operator must enter a valid value
  var okBelow = l.belowCostReason && qteReasonCheck(l.belowCostReason).ok;
  var okLow = l.lowMarginReason && String(l.lowMarginReason).trim().length >= 10 && qteReasonCheck(l.lowMarginReason).ok
              && l.lowMarginMk !== undefined && l.lowMarginMk !== null && l.lowMarginMk !== '' && qteR6(+l.lowMarginMk) === qteR6(m);
  out.state = (below ? okBelow : okLow) ? 'justified' : 'low';
  return out;
}
```
`below` is exactly `m < 0` for **every** flag (a cost-0 line with a legacy negative markup is below-cost and is satisfied only by `belowCostReason`, matching C6's routing); a `'nan'` flag is never justifiable (`nojustify`), shows "enter a valid markup" and **no** Justify… button, and `lowMarginMk` is never stored for it. `lowMarginReason` never satisfies below-cost and `belowCostReason` never satisfies a non-negative flag (REQ §2.4/AC-5e). `qteReasonCheck` is the existing 1–200 check; the **10 minimum** is the local `length >= 10` on the trimmed string. `lowMarginMk` compares via `qteR6` to the **current effective** markup — for an inheriting line that is the quote markup *now* (REQ A-3), so moving the quote-level Markup % invalidates every inheriting line's justification.

### C4 — badge and Margin figure
`rQLT()` appends, inside the existing Mkp `<td>` after the Pass-through control (no new column, `colspan="15"` unchanged), `<div class="qg" id="qg-{rid}"></div>`; `calcQte()` ends with `qteGuardRefresh()` which, using `qteFormCalc()` and `qteGuardView()` (C2b), sets `innerHTML` of each `#qg-{rid}` **in place** (no grid re-render, no focus loss). Badge content (all text through `san()`; the reason only in `title="…"` via `san()`):
- `ok` — "Margin x.x%"; `pt` — "Pass-through"; `justified` — "Justified · x.x%" (amber, reason in tooltip); `low` — "Low x.x% (min markup 11.12%) · <button class="btn btn-g" onclick="qlJustify('{rid}').catch(function(){})">Justify…</button>"; for `nolanded`/`noprice`/`nan` flags the text is "n/a" **and still shows Justify…** (REQ A-3). Floor 0 prints "more than 0%". A non-finite margin renders "n/a" and `qteAskJustify`'s `ctx.margin` is shown as "n/a" in that case.
- `rid` is interpolated in `onclick` — **same unescaped-`rid` class as `SEC-GAP-028`**; follow the existing `qlPassThrough('rid')` pattern exactly, add this site to the SEC-GAP-028 list in `known-gaps.md`, and do not introduce a new escaping scheme.
Whole-quote Margin: new element `qt-margin-disp` in the totals strip beside `qt-mkp-disp`; value `(totals.sellUSD − costBasis) ÷ totals.sellUSD × 100`, `costBasis = totalLanded + overheadEff.total + fig.freightLine`; `'n/a'` when `sellUSD ≤ 0` or non-finite; labelled "Whole-quote margin"; **display only, never gated**. It reuses the variables already computed in `calcQte()` (insert the two assignments before `calcFeasibility()`), so no second cost basis exists. The empty-`cQL` branch of `calcQte()` clears it like the others.

### C5 — `qteAskJustify(ctx)` and `#ov-qjust`
`ctx = {item, margin, floor, minMarkup, markup}`; returns `Promise<{action:'ok', reason}|{action:'cancel'}>`. Overlay markup mirrors `#ov-qmk` (placed **after** it, same z-index rule): title, item, one-line explanation, `<textarea id="qj-reason" rows="3">` (**no `maxlength`**), `#qj-count`, `#qj-err`, Cancel/OK, and the line "Do not enter personal data — this reason is stored with the quote, synced to Cloud Data when configured, and written to the local Activity log." **Resets every field on every open** (a retained value would defeat the deliberate action). OK validates `trim().length` in `[10, 200]`; failure writes to `#qj-err` (never `toast`) and keeps the dialog open. Single module-level resolver like `qteAskMarkup()`; `qjCancel()` resolves cancel; a second open while pending resolves the first as cancel.

### C6 — `qlJustify(rid)`
```js
async function qlJustify(rid) {
  syncQLFromDOM(); var l = qlLine(rid); if (!l) return;                 // sync FIRST: reads the live markup/cost the badge was computed from
  var fc = qteFormCalc(), i = cQL.indexOf(l), g = qteLineGuardState(qteGuardView(l, fc.lines[i]), fc.lineCalcs[i].landed, fc.markup);
  if (g.state === 'ok' || g.state === 'pt' || g.nojustify) return;
  var m = g.markup;
  if (m < 0) { /* below-cost: reuse the existing qmk 'below' panel against the CURRENT value, text "is priced below cost" */
    var a = await qteAskMarkup({ item: l.desc || 'this line', kind: 'belowcurrent', allowBelow: true, belowValue: m });
    if (a.action !== 'belowcost') return;                              // cancel / anything else changes nothing
    l.belowCostReason = a.reason;                                      // ONLY this key (A-2): no mkpSrc, markup or passThrough change
  } else {
    var a2 = await qteAskJustify({ item: l.desc || 'this line', margin: g.margin, floor: g.floor, minMarkup: g.minMarkup, markup: m });
    if (a2.action !== 'ok') return;
    syncQLFromDOM();                                                   // read the effective markup at OK time, not open time (REQ §2.4)
    var fc2 = qteFormCalc(), g2 = qteLineGuardState(qteGuardView(l, fc2.lines[cQL.indexOf(l)]), fc2.lineCalcs[cQL.indexOf(l)].landed, fc2.markup);
    if (g2.state === 'ok' || g2.state === 'pt') { toast('Line no longer needs a reason'); rQLT(); calcQte(); return; }
    l.lowMarginReason = a2.reason; l.lowMarginMk = qteR6(g2.markup);   // g2.nojustify lines never reach here
  }
  rQLT(); calcQte();
}
```
`qteAskMarkup` gets one new `kind:'belowcurrent'` — a **small, additive** branch: a new `QMK_WHY.belowcurrent` entry (an unknown kind otherwise falls back to the `noprice` text) saying "This line is priced below cost"; it **hides** `#qmk-val`, the "Use this markup" and "Mark as pass-through" controls and shows only the CONFIRM + reason panel, and the dialog's per-open reset **restores** those controls for every other kind (otherwise the four existing dialogs are disturbed). It resolves `{action:'belowcost', reason}` or cancel; `qlJustify()` treats **any other action as cancel**. Test T-G12 opens each of the four existing kinds after a `belowcurrent` open and asserts their controls are visible; existing kinds' tests are the regression guard. A line at `m < 0` with only `lowMarginReason` stays unjustified (C3).

### C7 — loaded capture and grandfathering state
```js
var _qGuardLoaded = null;   // transient, never persisted: rid -> {mk, pt, landed}; null for a new quote
```
A named function `qteGuardCapture()` does the capture: `_qGuardLoaded = {}; var fc = qteFormCalc(); cQL.forEach(function(l,i){ var v = qteGuardView(l, fc.lines[i]); _qGuardLoaded[l.rid] = { mk: qteR6(qteEffectiveMargin(v, fc.markup)), pt: !!l.passThrough, landed: qteR6(fc.lineCalcs[i].landed) }; });`. It is called at the **end of `editQte()`, after the form DOM has been populated from the loaded quote** (in the browser `rQLT()` populates the inputs; the capture reads them, so it equals the loaded record). **Test mechanics (B3b):** in the harness the mock inputs are not populated from `cQL`, so grandfathering fixtures call `qtMirror()` and then `qteGuardCapture()` explicitly (never rely on `editQte()` having captured a populated form), or assign `_qGuardLoaded` directly for a pure-`vQte()` case; one end-to-end test drives the real `editQte()` in a way that populates the mocks and asserts the capture equals the loaded markups/landed. `openQte()` sets `_qGuardLoaded = null`. It is cleared at every `_qOpenSnap = null` site. **Why not reuse `markupLoaded`:** it only exists for explicit negatives (`:16301`) and holds no landed.

### C8 — gate (a) in `vQte()`
After the existing per-line loop (`:17009`) and before `if (errs.length)`:
```js
var st = G('qf-st').value;
if (st === 'Sent' || st === 'Accepted') {
  var persisted = EI.qt ? DB.qt.find(function(x){ return x.id === EI.qt; }) : null;
  var entering = !persisted || (persisted.status !== 'Sent' && persisted.status !== 'Accepted');   // blank legacy status => entering
  var fc = qteFormCalc();
  cQL.forEach(function(l, i) {
    var g = qteLineGuardState(qteGuardView(l, fc.lines[i]), fc.lineCalcs[i].landed, fc.markup);
    if (g.state !== 'low') return;
    var ld = _qGuardLoaded && _qGuardLoaded[l.rid];
    var changed = !ld || qteR6(g.markup) !== ld.mk || !!l.passThrough !== ld.pt || qteR6(fc.lineCalcs[i].landed) !== ld.landed;
    if (entering || changed) errs.push('Line ' + (i+1) + ': margin ' + (isFinite(g.margin) ? g.margin.toFixed(1) + '%' : 'n/a') + ' is below the ' + g.floor + '% minimum' + (g.minMarkup ? ' (minimum markup ' + g.minMarkup.toFixed(2) + '%)' : '') + ' — click Justify… on the line, or mark it Pass-through');
  });
}
```
`persisted` is the saved record (never the form); a stale Cloud copy is the disclosed limit (REQ §2.5). `!ld` covers new lines and a new quote (`_qGuardLoaded === null`). Newly-flagged-by-cost-edit is covered because `landed` is compared. Draft/Declined/Expired never run the block. The existing `markupLoaded` short-circuit at `:17009` is **unchanged** (REQ precedence): a loaded negative passes the old rule but, when *entering* Sent/Accepted without a valid `belowCostReason`, fails here.

### C9 — gate (b) in `qteCustWarnings()`
Replace the two `ack` pushes (`:17743-17744`). For each row `i`: obtain landed from `cQte(q).lineCalcs[i].landed` (compute `cQte(q)` **once** before the `forEach`; `qteCustomerModel()` gains **no** field, AC-11), `g = qteLineGuardState(r.l, landed, +q.markup || 0)`. `g.state === 'low'` → `{k:'lm:'+i, lvl:'block', t:'Line N margin x.x% is below the y% minimum — open the quote and click Justify…, or mark it Pass-through'}`; `'justified'` → `{k:'lj:'+i, lvl:'warn', t:'Line N is below the minimum margin — justified: ' + reason}` (rendered by the existing warning list, which must already `san()` — verified at build; add if not). The reason is **never** passed into `qteCustomerDocHtml()`. `nc:`/`zp:`/`bd:` unchanged. Remove the `nm:`/`bc:` keys: `qteCustWarnings` tests that asserted them are retargeted (§4). `qteCustGenerate()`'s existing block re-check (`:17853-17854`) is unchanged and is the **only** protection of `qteMarkSent()`; pinned by mutation M12.

### C10 — `saveQte()` persistence
- Carry: after the `QTE_MKP_KEYS` line (`:17040`) add `['lowMarginReason','lowMarginMk'].forEach(function(k){ var v = l[k]; if (v !== undefined && v !== null && v !== '') out[k] = v; });` — **not truthiness**, so `lowMarginMk === 0` survives. `QTE_MKP_KEYS` itself is **not** changed (its truthy carry is correct for its booleans/strings and its behaviour is pinned).
- A reason is only carried together with its `Mk`: if `lowMarginReason` present and `lowMarginMk` absent, carry neither (defence against hand-edited data; AC-5c still treats it as unjustified).
- Logging, after the existing `below_cost_set` block: for each saved line whose guard state is `'justified'` **by `lowMarginReason`** (i.e. both keys present, `m ≥ 0`), `sum = 'Low-margin justification on ' + num + ' line ' + n + ' [' + rid + '] markup ' + qteR6(l.lowMarginMk) + '%: ' + reason` (the **markup, not a 1-dp margin**, is in the key, so two different markups never collapse); de-dupe exactly as the `below_cost_set` block (scan `DB.events` newest→oldest for `verb==='low_margin_justified'` containing `'[' + rid + ']'`, compare via `qteBelowCostKey(sum, rid)` — cut at the `[rid]` tag, so a removed-line renumber does not change the key); `logEv('quote', qt.id, 'low_margin_justified', sum, 'operator')`. Runs only after persistence on both branches (same placement as `below_cost_set`); wrapped in try/catch.
- **Creation paths strip the keys (REQ A-2):** the lines built by `qteToPoConvert`'s reverse (n/a), `ordToQuote`/RFQ-derived creation, AI `create_quote`, and any "duplicate line" helper must not copy them. Implementation: because those paths build line literals from known fields (whitelist), no code change is expected; **test T-STRIP** asserts each creation path's output has neither key even when the source line carries them. If a path is found that clones with `Object.assign`, add `delete` of both keys there.

### C11 — snapshot
`qteFormSnapshot()` per-line array (`:17871`) appends `l.lowMarginReason || ''` and `nb(l.lowMarginMk)`. Test: setting a justification changes the snapshot string.

### C12 — `qlPassThrough()`
Tick branch: add `delete l.lowMarginReason; delete l.lowMarginMk;`. Untick branch: keeps them absent (A-6). `qteUnlink()`/`qteRefreshLine()` unchanged (`QTE_LINK_KEYS` does not contain the new keys, so Unlink and Refresh keep them).

### C13 — Settings
- HTML: `<input type="number" id="c-minmargin" step="any" min="0" max="99.99">` with help text ("Margin on price. Lines below this need a reason or Pass-through. Default 10.") in the Quote section near `c-qterms` (`:647`).
- `rCfg()`: `G('c-minmargin').value = qteMinMargin();` (the **resolved** value, so a first-ever save persists 10).
- `saveCfg()`: **first statements, before the `AS={…}` reassignment**: `var mmRaw = String(G('c-minmargin').value).trim(), mm = +mmRaw; if (mmRaw === '' || !isFinite(mm) || mm < 0 || mm >= 100) { toast('Minimum quote margin must be a number from 0 to under 100'); return; }` then add `minMarginPct: mm` to the whitelist literal. Nothing else is saved on abort and there is no second toast.
- `doImport()`: the existing statement at `:15405` is `if (data.company) { AS = data.company; AS.priceBasis = …; AS.quoteTerms = …; … sv(K.as, AS) … }` — insert the normalisation **before the `sv(K.as, AS)` in that same statement** (a trailing placement would persist the bad value): `if (!(typeof AS.minMarginPct === 'number' && isFinite(AS.minMarginPct) && AS.minMarginPct >= 0 && AS.minMarginPct < 100)) delete AS.minMarginPct;`.
- `AS` is local-only; not in Cloud/Sheets sync (verified: `K.as`).

### C14 — documentation (all mandatory)
`AI_SYSTEM_PROMPT` (floor, badge states, two gates, pass-through rules, which reason satisfies which case, grandfathering; **no apostrophes**, the self-description version line), the three version strings + in-app changelog, `docs/user-guide.md` (Quotes + Settings, incl. the markup↔margin table and the "11.12%" note), `docs/version-history.md`, `docs/known-gaps.md` (new: QTE-GAP-017 typed reason is not approval; QTE-GAP-018 no gate at PO conversion; QTE-GAP-019 global floor only; QTE-GAP-020 legacy Accepted quotes caught only at document generation; the REQ §2.5 bypass paths; SEC-GAP-028 +1 instance; `QTE-GAP-009` marked partly superseded), `docs/requirements-tracker.md`, Notion rows, `CLAUDE.md` (version, test count, a v2.9.12x paragraph), `STACKD_CONTEXT.md` backlog. `AI_SYSTEM_PROMPT` has a test pinning its content classes — extend, do not weaken.

## 3. Behaviour changes disclosed to the operator
1. A legacy quote with a 0% line now **blocks** customer-document generation (was a tick-box) until the line is justified or marked Pass-through.
2. A quote cannot be saved as Sent/Accepted with an unjustified thin line unless that line is untouched on an already Sent/Accepted quote.
3. Lines priced at exactly the floor via the catalogue (`qteR6` rounding) pass (tolerance 1e-5 pp).
4. A typed 11.11% markup at a 10% floor is flagged; the UI says 11.12%.
5. Under LCL, adding or removing a line changes total CBM and therefore other lines' freight/landed; an otherwise untouched flagged line on an already Sent/Accepted quote then counts as changed (intended; stated in the user guide).
6. A justified line shows no Justify button; to change the reason, change the markup (re-justify), stated in the user guide.

## 4. Tests (`tests/run.js`)

**Conventions:** synthetic fixtures only; `testAsync` for anything async, placed after the last existing sync `test()` and after the last older `testAsync`; `qtMirror()` before anything that syncs; `qteAskJustify` and the below-cost reason dialog are the replaced seams (`qtMkAnswer`-style); reset `c-minmargin`, `qj-reason`, and every new mock input in the shared setup helper (`saveQteSetup()`/`qcFx()`); `qsWithQR()` for any pricing golden.

**Retarget (old → new, in place):** the two shipped `saveCfg` tests at `tests/run.js` ~15706 and ~15709 call `ctx.saveCfg()` with `c-minmargin` unset, which now **aborts** the save; each sets `mockEl('c-minmargin').value = '10'` first, and the shared setup helper resets `c-minmargin` to a **valid `'10'`** (not blank).  `tests/run.js` ~18265–18322 `nm:`/`bc:` tests — T-1..T-6c: the asserted keys become `lm:<i>` (`block`) / `lj:<i>` (`warn`); T-3 (`bc:0,bc:1` flagged negatives) now asserts `lm:` for unjustified negatives and `lj:` with a valid `belowCostReason`; T-5b/5c (`nc:0`+`nm:0` for cost 0 + markup 0) asserts `nc:0` (warn) **and** `lm:0` (block). `qteCustWarnings` tests ~15587 and ~15656 asserting `nc:`/`bd:`/`zp:` are expected unchanged — re-run and confirm. Any test that generates a customer document for a quote containing a thin line without a reason needs a pass-through flag or justification added to its fixture (listed by running the suite after C9 and fixing only what fails — no assertion weakened).

**New tests (ID → AC):**
| ID | Covers |
|---|---|
| T-G1 | `qteMinMargin()`: absent, `12`, `0`, `"12"`, `null`, `NaN`, `-1`, `100`, `150` (AC-1/1c) |
| T-G2 | `qteLineMargin`, `qteMinMarkupFor`: 15→13.043; floor 10→11.12, 20→25.00, 0→null, 99→9900 (AC-2/2b) |
| T-G3 | `qteLineFlag` table: 11.12/11.1112/11.1111 pass; 11.111/11.11 flag; markup −100/−150; floor 0 (0,−5,1); landed 0; NaN (AC-2b/2c/2d/2e) |
| T-G4 | Catalogue item cost 90/price 100 → `qteDeriveMarkup` 11.111111 → not flagged (AC-2g) |
| T-G5 | Cost 0 + CBM freight markup 30 not flagged, `nc:` still `warn`; cost 0 markup 0 flagged (AC-2f) |
| T-G6 | `qteLineGuardState`: reason validity (9/10/200/201), `lowMarginMk` binding incl. `0`/negative, inheriting-line quote-markup move invalidates, belowCost vs lowMargin satisfy only their own case (AC-5…5e) |
| T-G7 | Pass-through: exempt non-negative, **not** below-cost; tick clears keys; untick leaves cleared; Unlink/Refresh keep (AC-3/5f) |
| T-G8 | `qteFormCalc()` equals `calcQte()`/`saveQte()` lineCalcs across freight modes/insurance/DG/linked (T-C2-EQ) |
| T-G9 | Badge: states, in-place update (grid element identity unchanged across `calcQte()`), Justify… present for n/a-flagged, `san()`/XSS reason (AC-4/12) |
| T-G10 | Whole-quote Margin figure per freight mode, overhead override, may be negative with OK badges, `sellUSD 0` → n/a (AC-4c/4d) |
| T-G11 | `qteAskJustify` dialog: reset on open, 9/201 rejected in `#qj-err` not toast, 10/200 accepted, second-open cancels first |
| T-G12 | `qlJustify`: positive/zero/no-cost line → `lowMarginReason`+`lowMarginMk` (0 preserved); `m<0` → only `belowCostReason`, `mkpSrc`/`markup`/`passThrough` untouched; same-value (no change event) works (AC-4b) |
| T-G13 | `vQte()` gate (a): Draft/Declined/Expired pass; Draft→Sent rejects; new quote rejects; Sent↔Accepted re-save with unchanged flagged line passes; changed markup, new line, quote-level markup moved (inheriting line), cost edited to 0, freight treatment changed → reject; legacy blank status = entering; loaded negative passes Draft save but rejects Draft→Sent without `belowCostReason` (AC-6…6f, 3b) |
| T-G13c | REQ §2.5 "newly flagged" has no route other than mk/pt/landed: loaded-unflagged line becoming flagged by markup, by cost, by freight/insurance each reported changed |
| T-G14 | `qteCustWarnings` gate (b): `lm:` block / `lj:` warn with reason; pass-through-only low line does not block; legacy 0% quote blocks; `nm:`/`bc:` absent; `nc:`/`zp:`/`bd:` unchanged; reason absent from generated HTML (sentinel) (AC-7/7b/7c) |
| T-G15 | `qteCustGenerate()` with the button forced enabled refuses and **`qteMarkSent` is never called** (AC-7c, M12) |
| T-G16 | `qteFormSnapshot()` differs when only a justification changes; unsaved-change path (AC-8) |
| T-G17 | `saveQte()` round trip: keys persist incl. `0`/`-5`; legacy line gains no keys; reason without `Mk` carried by neither; creation paths strip (AC-5b/10, T-STRIP) |
| T-G18 | Events: one `low_margin_justified` per distinct (markup, reason); re-save no duplicate; A→B→A logs again; failed save / removed line none; renumber does not duplicate (AC-9) |
| T-G19 | Settings: `rCfg` prefills resolved value; invalid abort leaves `AS` byte-identical and shows one toast; valid persist; `doImport` deletes invalid key, keeps valid (AC-1b) |
| T-G20 | Pinned goldens: `cQte()`/`qteCustomerModel()` for two legacy fixtures equal to literals captured from the **unmodified** app (AC-11); no new model fields |

**Mutations (each run in a scratch copy, each must fail exactly its predicted tests, then restored):** M1 floor ignored (`f` → 0); M2 tolerance removed (fails T-G3 11.1111, T-G4); M3 tolerance widened to 1e-3 (fails T-G3 11.111); M4 pass-through exempts `m<0`; M5 gate (a) removed; M6 gate (b) removed; M7 grandfathering removed (always `changed`); M8 landed dropped from `changed`; M9 inheriting-line capture removed (only explicit markups captured); M10 `lowMarginMk` binding removed; M11 truthy carry for the new keys; M12 `qteCustGenerate()` block re-check removed (fails T-G15 **and** the shipped "a block cannot be bypassed by a direct call" (~15672) and ack-gating (~15904) tests — the new test is the one that proves `qteMarkSent` is never reached); M13 min-length 10→1; M14 snapshot keys removed; M15 event de-dupe removed; M16 Settings validation moved **after** `AS =`; M17 `qteMinMargin()` accepts strings; M18 `qlJustify` below-cost branch writes `mkpSrc`; M19 `qteFormCalc()` insurance source changed (fails T-G8); M20 guard passes the raw `cQL` line instead of `qteGuardView()` (fails T-G13b); M21 rounding added to the margin compare (fails T-G3 11.1111/11.111 boundary, covering REQ AC-13 "rounding added"); M22 `'nan'` flag treated as justifiable (fails T-G6).

**Real-browser check** (Playwright, scratch copy with only the login overlay removed, never guess the password): badge states while typing, no focus loss, Justify… dialogs (both kinds), the Settings round-trip, a Draft→Sent rejection message, document-dialog block/warn, grandfathered re-save, table/column width comparison against a pre-change baseline (REQ-QTE-007 precedent).

Accepted and disclosed: a below-cost Justify on a legacy line sets only `belowCostReason` (`mkpSrc` untouched, A-2 of the REQ), and `below_cost_set` logs only for `mkpSrc === 'belowcost'`, so **no event is written for that action**; logged as a known gap (`QTE-GAP-021`), not widened here.

## 5. Risks and what this does not do
- `qteFormCalc()` duplicates `calcQte()`/`saveQte()` logic by design (goldens pinned); drift is caught only by T-G8.
- A typed reason is a speed bump, not an approval (`REQ-RBAC-001`); Sheets pull, backup restore, older cached clients and PO conversion are not gated (REQ §2.5).
- `lm:`/`lj:` ack-state is not persisted (blocks are not tick-able by design); no `_qdocAcks` change.
- The `qteAskMarkup` `'belowcurrent'` kind touches shared code; the four existing kinds' tests are the regression guard.
- Self-review only until `spec-gate`.

## 6. Self-review (author — NOT independent)
Verified against `main` v2.9.127 while writing: `calcQte()` body (`:16910-16945`), `saveQte()` line literal and carry (`:17019-17048`), `qlPassThrough()`/`qlMarkupChanged()` (`:16461-16505`), the `below_cost_set` logging block, the three `_qOpenSnap = null` sites, `qteFormSnapshot()` start, `#ov-qmk` markup, `saveCfg()`/`doImport()` assignments. **Not verified:** that the document-warning list already escapes `t` with `san()`; exact shape of `ordToQuote`/AI/RFQ line creation (T-STRIP will settle it); whether `qteAskMarkup()` can take a new `kind` without disturbing its title/panel logic (read at build); the retarget count; real-browser behaviour.

## 7. Round-1 resolution map
B1 §C2b (`qteGuardView`, one live-form source for badge/capture/gate, T-G13b, M20); B2 §C3 (`below ≡ m<0`, `nan` never justifiable, T-G6, M22); B3a §4 retarget (saveCfg tests, valid `'10'` in setup); B3b §C7 (`qteGuardCapture()` after DOM populated, tests call `qtMirror()` then capture); A1 §C6 (belowcurrent hides/restores controls, `QMK_WHY`); A2 §C10 (log definition, markup in key, QTE-GAP-021); A3 §C13 (normalise before `sv`); A4 §4 (M12 wording, M21); A5 §C4/C6 (`.catch`, n/a rendering); A6/A8 §3; A7 T-G13c; A9 T-STRIP retained; `known-gaps` gains QTE-GAP-021.
