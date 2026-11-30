# SPEC-QTE-008: Catalogue-linked quote lines take their markup from the Line Item — derivation, prompt, below-cost override, drift/Refresh, save backstop

**Status:** v3 — DRAFT, **not yet re-verified**. Implements `docs/REQ-QTE-008-v7.md`. Spec-gate: round 1 (v1) FAIL, 9 blocking (§9); round 2 (v2) CONDITIONAL PASS, 3 narrow blocking (N1–N3) and twelve advisories, all verified against the code/SPEC text before acceptance and addressed here (§9b); the gate stated a plain verification of these edits is enough. Run `node scripts/check-req-citations.js docs/SPEC-QTE-008-v3.md` before submission.
**Version target:** v2.9.109. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none — the new per-line keys (`lidPrice`, `mkpSrc`, `belowCostReason`) ride inside the existing `lines` jsonb; no localStorage key, no entity, no Supabase column. `schema-migration-reviewer` to confirm.
**Deploy order:** no migration, so none. Hard-refresh every device after deploy (§7, older-client note).
**GDPR / data flow:** one new free-text field, `belowCostReason` (≤ 200 characters), stored in localStorage, in the quote's `lines` jsonb (Supabase when Cloud Data is configured) and in `DB.events` (local only). Controls are requirements (REQ-QTE8-016): in-dialog notice, cap, `san()`, never on any document or webhook; `AI_SYSTEM_PROMPT` corrected (C16). `SEC-GAP-022` applies. The reason also travels in **JSON backup/export** (`DB.events` and the quote `lines`, `index.html:14244`) and can re-enter through restore; an over-200-character reason brought in by a restore is caught by `vQte()` at the next save.
**Baseline:** main (v2.9.108) + the REQ/SPEC docs, 1322/1322. Citations below were measured against that tree.

---

## 1. Change list

| ID | What | Where |
|---|---|---|
| C1 | Constants: `lidPrice` into `QTE_LINK_KEYS`; `mkpSrc`, `belowCostReason` into `QTE_MKP_KEYS` | `index.html:15287`, `:15290` |
| C2 | Pure helpers: `qteDeriveMarkup(li)`, `qteDeriveFromSnapshot(l)`, `qteGoverned(l)`, `qteMarkupValueCheck(v)`, `qteReasonCheck(r)`, `qteBelowCostSummary(...)` | new, after `qteIsLinked` (`:15268`) |
| C3 | Pair rule in `qteApplyLink` (stamp `lidPrice`) | `:15293` |
| C4 | New modal `#ov-qmk` and `qteAskMarkup(ctx)` | HTML after `#ov-qrate` (`:3116`–`:3126`); JS after `qteAskRate` (`:15429`) |
| C5 | `qteAddFromCatalogue`: derive / prompt, phased so it stays synchronous when no prompt is needed | `:15445` |
| C6 | `qteLinkExisting`: precedence, widened single confirm, derive / prompt | `:15468` |
| C7 | `qteUnlink`: re-stamp `'catalogue'` → `'manual'` | `:15481` |
| C8 | `qteRefreshLine`: atomic re-derive | `:15486` |
| C9 | `qteDrift` / `qteLineInfoHtml`: price drift, both-drift message, label | `:15348`, `:15359` |
| C10 | `rQLT` Mkp cell: attributes, handlers, title; Unlink tooltip | `:15561`, `:15572` |
| C11 | `qlMarkupFocus(rid)` / `qlMarkupChanged(rid)` handlers | new, after `qlPassThrough` (`:15330`) |
| C12 | `qlPassThrough`: tick removes provenance; untick derives synchronously from the snapshot | `:15330` |
| C13 | `vQte()` per-line rules; `editQte()` sets `markupLoaded` | `:15719`, `:15192` |
| C14 | `saveQte()`: below-cost event after successful persistence; promotion exclusion | `:15735`, `:15886`–`:15891` |
| C15 | `qteFormSnapshot()` covers `mkpSrc` / `belowCostReason` | `:16531` |
| C16 | Documentation and housekeeping (standing checklist) | below |

---

## 2. Detailed changes

### C1 — carry lists
```js
var QTE_LINK_KEYS = [ …existing…, 'lidPrice' ];                       // :15287 — a link snapshot: qteUnlink() deletes it
var QTE_MKP_KEYS  = ['passThrough', 'mkpSrc', 'belowCostReason'];     // :15290 — survive Unlink; written only when truthy
```
The shipped carries already do the right thing: link keys are emitted when `!== undefined` (`:15757`, so a stored `lidPrice` of `0` persists); MKP keys when truthy (`:15758`, so empty strings and `false` are never written and a legacy line never gains a key). **No change to `saveQte()`'s literal.** `belowCostLoggedAt` of the REQ's v1/v2 does not exist (REQ-QTE8-005).

### C2 — pure helpers (all synchronous, no DOM)
```js
// markup on cost; classification on integer thousandths (D1). Returns {kind, markup?}
function qteDeriveMarkup(li) {
  var c = +li.cost || 0, p = +li.price || 0;
  if (!(c > 0)) return { kind: 'nocost' };
  if (!(p > 0)) return { kind: 'noprice' };
  var cm = liHistMilli(c), pm = liHistMilli(p);
  if (pm < cm) { var raw = (p - c) / c * 100; return raw < -99.9999995 ? { kind: 'noprice' } : { kind: 'below', markup: qteR6(raw) }; }   // a raw markup that would round to -100 means the price is effectively 0: treated as no price (REQ D6 floor)
  var mk = (pm === cm) ? 0 : qteR6((p - c) / c * 100);
  return mk > 500 ? { kind: 'over500', markup: mk } : { kind: 'ok', markup: mk };
}
// the same, from a line's own snapshot (lidCost, lidPrice — both in the catalogue's currency, no FX)
function qteDeriveFromSnapshot(l) { return qteDeriveMarkup({ cost: l.lidCost, price: l.lidPrice }); }
// D3: a line governed by this feature
function qteGoverned(l) { return !l.passThrough && !!(l.mkpSrc || (qteIsLinked(l) && l.lidPrice !== undefined)); }
// D6: dialog value rule — {ok:true, value} | {ok:false, why:'neg'|'zero'|'over'|'nan'}
function qteMarkupValueCheck(v) {   // ROUND FIRST, then classify (REQ D6: 0 < value <= 500 after 6 dp rounding)
  v = +v; if (!isFinite(v)) return {ok:false,why:'nan'};
  var r = qteR6(v);
  if (r < 0) return {ok:false,why:'neg'}; if (r === 0) return {ok:false,why:'zero'}; if (r > 500) return {ok:false,why:'over'};
  return {ok:true,value:r};
}   // 500.0000004 -> 500 accepted; 0.0000001 -> 0 refused ('zero'); -0.0000001 -> -0 === 0 -> 'zero'
function qteReasonCheck(r) { r = String(r == null ? '' : r).trim(); return (r !== '' && r.length <= 200) ? {ok:true,value:r} : {ok:false,why: r === '' ? 'blank' : 'long'}; }
function qteBelowCostSummary(num, n, rid, markup, reason) { return 'Below-cost markup set on ' + num + ' line ' + n + ' [' + rid + '] (' + markup + '%) — reason: ' + reason; }
function qteBelowCostKey(sum, rid) { var t = '[' + rid + '] ', i = String(sum).indexOf(t); return i < 0 ? String(sum) : String(sum).slice(i + t.length); }   // value + reason only, cut at THIS line's own [rid] tag (a quote number containing "] " cannot break it)
```
`qteMarkupValueCheck` is **rounded first and then classified** (zero / over 500 / ok): `500.0000004` is accepted as `500`, `500.0001` is refused and `0.0000001` is refused as zero (AC-6d, AC-6f). `qteDeriveMarkup` uses exact values for the markup once the thousandths classification says "not below, not equal" (D1); a price whose thousandths equal the cost's gives exactly `0` (AC-1c); a derived `below` markup whose raw value is below −99.9999995 (it would round to −100) is treated as `noprice`.

### C3 — pair rule in `qteApplyLink` (`:15293`)
One added statement, after `l.lidCost = …` (`:15302` region):
```js
if (!snapshotOnly || l.lidPrice !== undefined) l.lidPrice = +li.price || 0;   // REQ-QTE8 D3 pair rule
```
Every link (`snapshotOnly` falsy) stamps `lidPrice` (`0` when the price is absent); a Refresh (`snapshotOnly`) rewrites it **only** for a line that already has it, so a legacy linked line never gains it and never becomes governed. `qteApplyLink` still never touches `markup`/`mkpSrc` — those decisions live in the three callers. Its three callers are the only call sites (`qteAddFromCatalogue` `:15462`, `qteLinkExisting` `:15478`, `qteRefreshLine` `:15503`).

### C4 — `#ov-qmk` and `qteAskMarkup(ctx)`
**HTML** — placed **after** `#ov-qrate` (all `.ov` share one z-index; an overlay placed earlier renders under the Quote modal), same `.ov > .modal > .mh/.mb` structure and button classes as `#ov-qrate`:
`#qmk-title`, `#qmk-item` (item name, via `textContent`), `#qmk-why` (explanation, `textContent`), `#qmk-err` (refusal text, `textContent`, cleared on every open), `#qmk-val` (`type=number step=any`), buttons `#qmk-bval` ("Use this markup"), `#qmk-bpt` ("Mark as pass-through"), `#qmk-bcancel`, and a below-cost block `#qmk-below` (hidden unless offered) with `#qmk-confirm` (type `CONFIRM`), `#qmk-reason` (**no `maxlength`**: a pasted value must be refused visibly, never silently cut — REQ-QTE8-016(b)) with a live counter `#qmk-count` ("n / 200", amber above 200) updated by `qmkCount()`, the visible notice **"Do not enter personal data — this reason is stored with the quote, synced to Cloud Data when configured, and written to the local event log."**, and `#qmk-bbelow` ("Allow below cost"). All dynamic text uses `textContent` or `san()`.
**JS** — mirrors `qteAskRate` (`:15429`) including its "never leave an earlier prompt hanging" rule:
```js
var _qmkResolve = null;
function qteAskMarkup(ctx) {   // THE function tests replace. ctx = {item, kind:'noprice'|'nocost'|'over500'|'below'|'typedneg', allowBelow:bool, belowValue:number|null}
  return new Promise(function(resolve) { if (_qmkResolve) _qmkResolve({action:'cancel'}); _qmkResolve = resolve; /* (module scope: `var _qmkCtx = null;`) _qmkCtx = ctx; RESET on EVERY open: G('qmk-err').textContent=''; G('qmk-val').value=''; G('qmk-confirm').value=''; G('qmk-reason').value=''; qmkCount(); hide #qmk-below unless ctx.allowBelow; fill #qmk-item/#qmk-why via textContent; open #ov-qmk — a retained CONFIRM from an earlier accepted dialog would defeat the deliberate-action gate (D5), and the relink dialog must open with a blank reason (D3b) */ });
}
function qmkDone(r) { G('ov-qmk').classList.remove('on'); var f = _qmkResolve; _qmkResolve = null; if (f) f(r); }
var QMK_ERR = { nan: 'Enter a number.', zero: 'A markup of 0 would sell at landed cost — use Mark as pass-through instead.', over: 'Markup cannot be more than 500%.',
  negBelow: 'A negative markup needs the below-cost option below: type CONFIRM and give a reason.',
  negNoBelow: 'A negative markup needs the below-cost option. Link the line first, then type the negative into the markup box.' };
function qmkValue() {
  var raw = String(G('qmk-val').value).trim(), c = (raw === '') ? { ok: false, why: 'nan' } : qteMarkupValueCheck(raw);   // a blank entry is 'nan', not 'zero'
  if (!c.ok) { G('qmk-err').textContent = (c.why === 'neg') ? (_qmkCtx.allowBelow ? QMK_ERR.negBelow : QMK_ERR.negNoBelow) : QMK_ERR[c.why]; return; }
  G('qmk-err').textContent = ''; qmkDone({ action: 'value', value: c.value });
}
function qmkPass()   { qmkDone({action:'passthrough'}); }
function qmkBelow() {
  if (G('qmk-confirm').value !== 'CONFIRM') { G('qmk-err').textContent = 'Type CONFIRM exactly to proceed.'; return; }
  var r = qteReasonCheck(G('qmk-reason').value); if (!r.ok) { G('qmk-err').textContent = (r.why === 'long') ? 'Reason is longer than 200 characters (' + String(G('qmk-reason').value).trim().length + ').' : 'A reason is required.'; return; }
  G('qmk-err').textContent = ''; qmkDone({ action: 'belowcost', reason: r.value });
}
function qmkCancel() { qmkDone({action:'cancel'}); }
var QMK_WHY = {   // #qmk-why, by ctx.kind (i = the item name, via textContent)
  nocost:   function(i) { return i + ' has no cost in the catalogue, so a markup would give a zero price until freight, duty or insurance are added. Enter a markup anyway, mark the line as pass-through, or cancel and fix the catalogue cost.'; },
  noprice:  function(i) { return i + ' has no selling price in the catalogue, so a markup cannot be derived. Enter one, mark the line as pass-through, or cancel.'; },
  over500:  function(i) { return i + ': the catalogue price gives a markup above 500%. Enter a markup, mark the line as pass-through, or cancel.'; },
  below:    function(i) { return i + ': the catalogue price is below its cost. Enter a markup, mark the line as pass-through, allow below cost, or cancel.'; },
  typedneg: function(i) { return 'A negative markup was typed on ' + i + '. Enter a markup, mark the line as pass-through, allow below cost, or cancel.'; } };
function qmkCount() { var n = String(G('qmk-reason').value).trim().length; G('qmk-count').textContent = n + ' / 200'; G('qmk-count').style.color = n > 200 ? '#a15c00' : ''; }
```
**All refusal and explanation texts are the exact strings above (`QMK_ERR`, `QMK_WHY`); refusals are written to `#qmk-err`, never to `toast`, so tests assert `mockEl('qmk-err').textContent`.** Contexts that offer `#qmk-below` (REQ D6): `kind:'below'` (value = `belowValue`, the derived negative) and `kind:'typedneg'` (value = the typed number). For `noprice`/`nocost`/`over500` the block is hidden and a negative entry in `#qmk-val` is refused with the "link first, type the negative in the grid" message. `nocost` shows the zero-cost explanation (AC-6e). The modal's backdrop click and ✕ call `qmkCancel()`.

### C5 — `qteAddFromCatalogue` (`:15445`)
Three phases; **an `await` executes only on the branch that needs a prompt**, so with stored rates and usable prices the function still completes synchronously (the shipped helper `qtLinked()`, `tests/run.js:15118`, calls it without `await` and reads `cQL[0]` immediately — that property is part of the contract, AC-1/T-2).
1. *Rates* — unchanged loop.
2. *Decisions* — for each item with a rate: `d = qteDeriveMarkup(li)`; `ok` → plan `{li, markup:d.markup, src:'catalogue'}`; `nocost|noprice|over500` → `a = await qteAskMarkup({item, kind:d.kind, allowBelow:false})`; `below` → `a = await qteAskMarkup({item, kind:'below', allowBelow:true, belowValue:d.markup})`. Map `a`: `value` → `{markup:a.value, src:'prompt'}`; `belowcost` → `{markup:d.markup, src:'belowcost', reason:a.reason}`; `passthrough` → `{pass:true}`; `cancel` → skipped with reason "no markup entered". A prompt is asked at most once per item.
3. *Build* — **one** `syncQLFromDOM()` (the grid may have changed while a rate prompt was open), then for each plan: `l = {rid:uid(), dutyPct:0}; qteApplyLink(l, li, 1, r.rate, r.src);` then apply the plan (`l.markup`/`l.mkpSrc`/`l.belowCostReason`, or `l.passThrough = true; l.markup = 0`), `cQL.push(l)`; finally `rQLT(); calcQte();`.
Toast: `N item(s) added` when any were added, followed by `; Skipped (no rate entered): …` and/or `; Skipped (no markup entered): …` (each clause only if non-empty; all-skipped shows just the skipped clauses). The loop over `items` is a `for` loop; any former callback `return` becomes `continue` (documented repo trap).

### C6 — `qteLinkExisting` (`:15468`)
After the first `syncQLFromDOM()` (`l.markup` is now the live value or absent):
```
exMk = (l.passThrough || l.markup === undefined) ? undefined : +l.markup
precheck (before any prompt; the `<= -100` clause is a SPEC addition consistent with REQ D6's floor): exMk > 500            → toast "Markup above 500%"; return          (AC-5d)
                              exMk <= -100          → toast "Markup must be above -100%"; return
confirm gate: nonDefault  ||  exMk !== undefined    — ONE dialog; the existing sentence verbatim + (exMk !== undefined ? ' The kept markup (' + exMk + '%) stays as a typed value.' : '')   (REQ-QTE8-011; AC-5)
rate: unchanged
decision: l.passThrough                → keep passThrough/markup 0; no mkpSrc
          exMk in [0,500]              → keep, mkpSrc = 'manual'; NO price prompt (AC-5)
          exMk < 0                     → a = await qteAskMarkup({kind:'typedneg', allowBelow:true, belowValue:exMk}); belowcost → mkpSrc 'belowcost' + reason (reason box starts blank; the stored reason is replaced only now);
                                         value/passthrough per D3b; cancel → return, nothing applied (AC-5c)
          exMk undefined               → derive/prompt exactly as C5
then: syncQLFromDOM(); qteApplyLink(l, li, qty, rate, src);   // pair rule stamps lidPrice
      apply decision; rQLT(); calcQte();
```
The widened gate is the same single `confirm` call (the shipped test `tests/run.js:15357` counts exactly one). Whether a pass-through line (markup `0`, non-blank) triggers the widened gate: **it does not** — `exMk` is `undefined` for pass-through lines, so only `nonDefault` governs (decided here; REQ §10f(1)).

### C7 — `qteUnlink` (`:15481`)
After the `QTE_LINK_KEYS` deletion: `if (l.mkpSrc === 'catalogue') l.mkpSrc = 'manual';`. Nothing else changes: markup, `belowCostReason`, `passThrough` and the other provenances are untouched, so **Unlink never changes a price** (AC-10b). A legacy line (no `mkpSrc`, no `lidPrice`) takes exactly the shipped path; a post-feature line left with a blank markup loses `lidPrice` and so stops being governed (D3b rows).

### C8 — `qteRefreshLine` (`:15486`) — atomic
Order inside the function (existing confirms and rate resolution unchanged and first):
```
… existing: Accepted/PO confirm, costManual confirm, rate r resolved (stored or qteAskRate) …
isCat = (l.mkpSrc === 'catalogue' && !l.passThrough)
d = isCat ? qteDeriveMarkup(li) : null
if (isCat && d.kind !== 'ok') { a = await qteAskMarkup({item, kind:d.kind, allowBelow:(d.kind === 'below'), belowValue:d.markup}); if (a.action === 'cancel') return; }   // NOTHING modified yet
syncQLFromDOM(); keepCbm…; qteApplyLink(l, li, qty, r.rate, r.src, true);                                                   // pair rule rewrites lidCost + lidPrice together (only if lidPrice existed)
apply: isCat ? (ok → l.markup = d.markup; value → markup+'prompt'; belowcost → markup+'belowcost'+reason; passthrough → passThrough true, markup 0, delete mkpSrc & belowCostReason) : (markup untouched)
rQLT(); calcQte();
```
The cancel `return` precedes `qteApplyLink`, so a cancelled Refresh leaves cost, CBM, snapshot, markup and `lidPrice` exactly as they were (AC-12a). A legacy line is `isCat === false` and `lidPrice` is not added (AC-12c). Label: `qteLineInfoHtml` "Refresh cost" → "Refresh from catalogue".

### C9 — `qteDrift` / `qteLineInfoHtml` (`:15348`, `:15359`)
After the existing `removed` and `cur` returns, compute `costDrift` (as shipped) and
`priceDrift = (l.mkpSrc === 'catalogue' && !l.passThrough && l.lidPrice !== undefined && Math.abs(liHistMilli(li.price) - liHistMilli(l.lidPrice)) >= 1)`.
Return `{kind:'both', …}` when both, else the existing `{kind:'cost', …}` unchanged, else `{kind:'price', was:+l.lidPrice||0, now:+li.price||0, cur}`. `qteLineInfoHtml` is refactored so the cost text is built by one helper `qteDriftText(label, was, now, cur)` that holds the **only two `fmtN(` call sites** (today the two inline calls in the cost message): cost → `qteDriftText('Catalogue cost changed since quoted', …)` (**byte-identical to today's text**), price → `qteDriftText('Catalogue price changed since quoted', …)` + " (markup not changed)", both → the two texts joined by "; ". The `fmtN(` count guard at `tests/run.js:14798` therefore stays 17 and no `fmt(` is added; the link label becomes "Refresh from catalogue". An absent `lidPrice` never produces price drift (AC-11).

### C10 — `rQLT` Mkp cell and Unlink tooltip (`:15561`, `:15572`)
```html
<input type="number" id="ql-mkp-RID" value="…raw l.markup…" placeholder="Q" min="-99.999999" max="500" step="any"
       style="…width:84px;" oninput="calcQte()" onfocus="qlMarkupFocus('RID')" onchange="qlMarkupChanged('RID').catch(function(){})" title="…">
```
`value` is unchanged (raw `l.markup`, `:15543`); `min` is `-99.999999` (a negative is not `:invalid`); `step="any"` (33.333333 is not `:invalid`); **`width:84px`** (fixed here: nine characters at `.5rem`; the Playwright check only confirms readability and may not change the value without a SPEC note). **`title` by state** — with `m` = the line's markup when finite and above −100, `m2 = (+m).toFixed(2)`, `g1 = (m / (100 + m) * 100).toFixed(1)` (plain `toFixed`, **not** `fmt(`/`fmtN(`, so the call-count guards are untouched), all text through `san()` (which escapes `"`/`'`, `:4810`): governed `'catalogue'` → "Derived from the catalogue ((price − cost) ÷ cost, on landed cost): " + m2 + "% markup = " + g1 + "% margin on price. Editing makes it a typed value." (AC-1: a 3.00 / 4.00 item shows "33.33% markup = 25.0% margin on price"); `'manual'`/`'prompt'` → "Typed markup on landed cost: " + m2 + "% markup = " + g1 + "% margin on price."; `'belowcost'` → "Below-cost markup (" + m2 + "%). Reason: " + `san(l.belowCostReason)` (the one in-editor render site of the reason); ungoverned → the shipped "Blank = inherit quote-level N%"; a **governed line with a blank markup** → "Enter a markup %, mark it as pass-through, or allow below cost"; a **pass-through line** → the shipped Pass-through wording ("Sold at landed cost with no markup"); `m` non-finite or ≤ −100 → plain "Markup %" with no computed figures. Unlink button `title` (`:15572`) → "Detach from the catalogue; the markup stays as a typed value".

### C11 — handlers
```js
var MSG_MK = 'Enter a markup %, mark it as pass-through, or allow below cost';
function qlMarkupFocus(rid) { var l = qlLine(rid); if (l) l._mkBefore = String(qlFld(rid, 'mkp')); }       // transient; saveQte()'s whitelist literal drops it
function qlMarkupRestore(rid, before) {                                                                    // `before` is captured at handler START, never read back from cQL after a sync
  var l = qlLine(rid); if (!l) return; var inp = G('ql-mkp-' + rid); if (inp) inp.value = before;           // write the DOM input FIRST (syncQLFromDOM reads the DOM)
  if (before === '') delete l.markup; else l.markup = +before; l._mkBefore = String(before); calcQte();
}
async function qlMarkupChanged(rid) {
  var l = qlLine(rid); if (!l) return;
  var before = (l._mkBefore !== undefined) ? l._mkBefore : (l.markup === undefined ? '' : String(l.markup));   // the PRE-EDIT value: captured BEFORE any sync or await
  var raw = String(qlFld(rid, 'mkp')), gov = qteGoverned(l), name = l.desc || 'this line';
  if (raw === '') { if (gov) { toast(MSG_MK); qlMarkupRestore(rid, before); } else { syncQLFromDOM(); l._mkBefore = ''; calcQte(); } return; }   // a plain line may be blanked (inherit)
  var v = +raw;
  if (!isFinite(v) || v <= -100) { toast('Markup must be above -100%'); qlMarkupRestore(rid, before); return; }
  if (v > 500 && gov)            { toast('Markup above 500% is not allowed'); qlMarkupRestore(rid, before); return; }
  if (v < 0) {                                                                                               // typed negative -> the dialog (REQ D3b typed-negative rows)
    var a = await qteAskMarkup({ item: name, kind: 'typedneg', allowBelow: true, belowValue: v });
    if (a.action === 'cancel') { qlMarkupRestore(rid, before); return; }                                      // restores the pre-edit value, never the typed negative
    syncQLFromDOM();                                                                                         // AFTER the await and only on a non-cancel outcome
    if (a.action === 'belowcost')        { l.markup = qteR6(v); l.mkpSrc = 'belowcost'; l.belowCostReason = a.reason; delete l.passThrough; }
    else if (a.action === 'value')       { l.markup = a.value; l.mkpSrc = 'prompt';    delete l.belowCostReason;     delete l.passThrough; }       // REQ v7 row (a)
    else if (a.action === 'passthrough') { l.passThrough = true; l.markup = 0; delete l.mkpSrc; delete l.belowCostReason; }                           // REQ v7 row (b)
    l._mkBefore = String(l.markup); rQLT(); calcQte(); return;
  }
  syncQLFromDOM();                                                                                           // v in [0, 500]
  if (l.passThrough && v !== 0) { delete l.passThrough; delete l.belowCostReason; if (qteIsLinked(l) && l.lidPrice !== undefined) l.mkpSrc = 'manual'; else delete l.mkpSrc; }
  else if (gov) { if (l.mkpSrc === 'belowcost') delete l.belowCostReason; l.mkpSrc = 'manual'; }             // ungoverned plain/legacy line: nothing stamped
  l._mkBefore = String(l.markup === undefined ? '' : l.markup); rQLT(); calcQte();   // always re-render: the checkbox, the flagged note and the title are drawn from state
}
```
Ordering rules the pseudo-code enforces: `before` is read first; `syncQLFromDOM()` runs only after a non-cancel outcome (it would otherwise overwrite `l.markup` with the typed negative, and a cancel would restore it — the v1 bug); every restore writes the DOM input before touching `cQL`. After each handled `change` the capture is the last committed value (spinner-arrow repeats restore to it, AC-17h); `change` with no prior capture falls back to `l.markup` read at the start. A typed value above 500 on a flagged pass-through line is not refused at `change` (the line is not governed; typing a non-zero value clears pass-through, and if it then becomes governed `vQte()` catches it at save). The prompt is modal, so no re-render can occur while it is open. **AC-7e reconciled:** a grid-typed value ≤ −100 is refused earlier, by the `change` toast, so it never reaches the dialog and the dialog's below-cost path cannot receive it; `vQte()` is the backstop (T-7, T-9).

### C12 — `qlPassThrough` (`:15330`) — stays synchronous
```js
// existing: syncQLFromDOM() first, read cb.checked …
if (cb && cb.checked) { l.passThrough = true; l.markup = 0; delete l.mkpSrc; delete l.belowCostReason; }       // REQ-QTE8-014 (lidPrice KEPT)
else {
  delete l.passThrough; delete l.markup;                                                                      // existing, after the sync
  if (qteIsLinked(l) && l.lidPrice !== undefined) {                                                           // REQ-QTE8-013, synchronous
    var d = qteDeriveFromSnapshot(l);
    if (d.kind === 'ok') { l.markup = d.markup; l.mkpSrc = 'catalogue'; }                                     // else: blank; vQte() blocks the save
  }
}
rQLT(); calcQte();
```
It remains a plain function called from the inline `onchange` and from the 8 shipped sync test call sites (`tests/run.js:18125`…`18188`); **it must not become `async`.**

### C13 — `vQte()` (`:15719`) and `editQte()` (`:15192`)
After the existing checks, one loop over `cQL`, reading each line's **live** value from the input (the source `saveQte()` itself uses via `qlEffectiveMarkupInput`, `:15251`) and provenance from `cQL`:
```js
cQL.forEach(function(l, i) {
  var raw = qlFld(l.rid, 'mkp'), live = (raw === '') ? undefined : +raw, n = 'Line ' + (i + 1) + ': ';
  if (qteGoverned(l) && (live === undefined || !isFinite(live) || live > 500 || live <= -100)) errs.push(n + 'Enter a markup %, mark it as pass-through, or allow below cost');
  else if (live !== undefined && isFinite(live) && live < 0 && !(l.belowCostReason && String(l.belowCostReason).trim()) && !(l.markupLoaded !== undefined && +l.markupLoaded === live)) errs.push(n + 'Enter a markup %, mark it as pass-through, or allow below cost');   // REQ-QTE8-006 wording for both rules
  if (l.belowCostReason && String(l.belowCostReason).length > 200) errs.push(n + 'Below-cost reason is longer than 200 characters');
});
```
`editQte()`: `cQL = (q.lines||[]).map(function(l){ var c = Object.assign({}, l); if (c.markup !== undefined && c.markup !== null && c.markup !== '' && +c.markup < 0) c.markupLoaded = +c.markup; return c; })` — set **only here** (`openQte`, RFQ-derived and AI-created paths set none, correctly: they carry no loaded negative); never persisted (the `saveQte()` literal drops it). Legacy plain/linked lines that are non-negative are never newly rejected (they are neither governed nor negative).

### C14 — `saveQte()` (`:15735`)
**Event** — placed with the existing post-persistence code (after both the local and Cloud branches, where `qt.id`/`qt.num` are final, **outside** the `isAccepted && !wasAccepted` guard so a Draft save also logs, and before the modal closes), so it runs only after a successful save (the failed-`ensureSbAuth` path returns at `index.html:15825`, `if (!(await ensureSbAuth())) return;`, and the Cloud-error path at `:15845`):
```js
lines.forEach(function(l, idx) {
  if (l.mkpSrc !== 'belowcost' || !l.belowCostReason) return;
  var sum = qteBelowCostSummary(qt.num, idx + 1, l.rid, l.markup, l.belowCostReason), tag = '[' + l.rid + ']', last = null;
  for (var k = DB.events.length - 1; k >= 0; k--) { var e = DB.events[k]; if (e.entityType === 'quote' && e.entityId === qt.id && e.verb === 'below_cost_set' && String(e.summary).indexOf(tag) !== -1) { last = e; break; } }
  if (!last || qteBelowCostKey(last.summary, l.rid) !== qteBelowCostKey(sum, l.rid)) logEv('quote', qt.id, 'below_cost_set', sum, 'operator');   // key = value + reason only; no persisted stamp
});
```
The dedupe compares **only the value and reason** (the text after `[rid] `), against the **latest** event for that line, so a renumbered line (an earlier line removed) or an edited quote number does **not** duplicate (AC-8, REQ-QTE8-005), while a changed value or reason, or a revert A→B→A, does log. `logEv` (`:4715`) pushes newest-last and persists; there is no entity-type whitelist. A removed line or a failed/cancelled save never reaches this code, so logs nothing.
**Promotion exclusion** — immediately after the `if (l.passThrough) return;` line (`:15891`): `if (l.mkpSrc === 'belowcost' || qteEffectiveMargin(l, markup) < 0) return;` (`markup` is the quote-level value already in scope there).

### C15 — snapshot (`:16531`)
Append `String(l.mkpSrc || '')` and `String(l.belowCostReason || '')` to each line tuple in `qteFormSnapshot()`; the Mkp DOM value and `passThrough` are already covered.

### C16 — documentation and housekeeping (standing checklist)
- **`AI_SYSTEM_PROMPT` (index.html)** — replace, with no apostrophes in the single-quoted strings: (1) `:12936` the sentences `Refresh cost updates cost and CBM only, not supplier, description, UOM or DG. Duty % stays manual. Unlink returns a line to a plain typed line.` → a new text stating that linking brings the catalogue **markup on cost** ((price − cost) ÷ cost, applied on landed cost; not the Line Items tab's margin on price), that a missing or unusable price prompts for a markup or Pass-through, that below cost needs the **below-cost override** (type CONFIRM and give a reason; there is **no admin role**), that **Refresh from catalogue** updates cost, CBM and snapshot and re-derives a catalogue-derived markup but never touches a typed markup or the supplier/description/UOM/DG, and that **Unlink keeps the markup as a typed value**; (2) `:12942` the Pass-through sentence `unticking blanks the markup so the line inherits the quote-level markup again` → for a line linked under this version, unticking re-derives the markup from the catalogue snapshot (or leaves it blank and the save asks for a value); a plain line still inherits; (3) `:13138` the verb list gains `below_cost_set` and the entity types gain `quote`, and `summary (plain operational text — no personal names)` → operational text, with operator-entered reasons possible (**do not enter personal data**); (4) `:13139` and `:13168` the coverage sentences add the below-cost markup event on a quote line; and the two corrected statements at `:13137`–`:13138` (events may carry an operator-entered below-cost reason, which is **also stored in the quote's `lines`, synced when Cloud Data is configured**). The pinned test at `tests/run.js:15368` is edited accordingly (§4).
- **`docs/user-guide.md`** — `:111` ("**Unlink** turns a line back into a plain typed line (its values stay)": the markup also stays, as a typed value), `:114` ("**Refresh cost**" → "**Refresh from catalogue**", cost/CBM/snapshot and, for a catalogue-derived markup, the markup), `:133` (the Pass-through paragraph: "unticking blanks the box so the line goes back to the quote-level markup" → the new untick behaviour for linked lines), plus new text for linking and the markup prompt, the below-cost override (CONFIRM + reason, 200 characters, no personal data) and the price-drift badge.
- **In-app changelog**: a new v2.9.109 block (the older v2.9.108 entry at `:1402` that repeats the untick sentence is historical and stays).
- The three hardcoded version strings → v2.9.109 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description), `docs/version-history.md`, `CLAUDE.md` (version, test count, a QTE-008 paragraph, and **the pinned branch-row test at `tests/run.js:2356`**), `STACKD_CONTEXT.md` (the "Backlog carried forward" table: the QTE-008 row and the new gaps), `docs/known-gaps.md` (REQ §7 gaps (a)–(m), and a note adding the two new inline handlers' unescaped `l.rid` to `SEC-GAP-028`), `docs/requirements-tracker.md` + the Notion mirror (aggregate wording, no real figures), and the PR step at delivery.

## 3. Data flow and state
Line states and transitions are exactly REQ D3b. Persisted per line: `markup`, `mkpSrc` (`'catalogue'|'prompt'|'manual'|'belowcost'`, absent for pass-through/plain/legacy), `belowCostReason`, `passThrough`, `lidPrice` (+ the shipped `lid*`). Transient (never saved): `_mkBefore`, `markupLoaded`. Governed predicate `qteGoverned()` is evaluated on `cQL` state and the live input; pricing needs no change (`qteEffectiveMargin` `:15080` already prefers `line.markup`). Cloud Data carries `lines` opaquely (`refreshQteFromSupabase`, `persistQteChange`), so no builder changes. Events stay local.

## 4. Test plan (`tests/run.js`)
**Harness changes.** At suite load (before any `qtFx()`), `const realAskMarkup = ctx.qteAskMarkup;` is captured so dialog tests can restore the real function (`qtRealMk()` sets `ctx.qteAskMarkup = realAskMarkup`); `qkItems()` is installed by `qkFx()` = `qtFx()` + `ctx.DB.li = qkItems()` (supplier `s1` exists). `qtFx()` (`:15092`) also stubs `qteAskMarkup` with a default answer `{action:'cancel'}` (a test that reaches the real modal would otherwise hang), records calls in `qtMkCalls`, and accepts an answer function; `qtMirror()` (`:15103`) already mirrors `ql-mkp-` and `ql-pt-`; reset every new per-line mock input and `ov-qmk` fields in `saveQteSetup()` (`:899`) / `qtFx()`; a helper `qtType(rid, v)` sets `mockEl('ql-mkp-'+rid).value` then `await ctx.qlMarkupChanged(rid)`. **Async tests use `testAsync`** (a sync `test()` with an async body never fails). Fixtures (synthetic only) `qkItems()`: `k1` cost 3 / price 4; `k2` 3 / 2.5 (below); `k3` 3 / 3 (equal); `k4` 3 / 2.9996; `k5` 3 / 0; `k6` 0 / 4; `k7` 1 / 7 (600%); `k8` 1 / 6 (exactly 500); `k9` GBP 3 / 4; `k10` 1 / 6.000001 (500.0001% → over500); `k12` 1 / 6.00000001 (500.000001% → over500, the literal AC-6d boundary); `k11` 3 / 0.00000001 (derived markup would reach −100 → treated as no price). `qtFx()` also resets every `ql-mkp-*` mock value (a leaked negative would trip the new `vQte` rule in a later save). The `ov-qmk` mock elements reset on every `qtFx()` (`qmk-err` included): `qmk-val`, `qmk-confirm`, `qmk-reason` (value `''`), `qmk-count`, `qmk-item`, `qmk-why` (`textContent`), `qmk-below` (display). Existing `qtItems()` are left as is.

| Test | Covers | Assertions (summary) |
|---|---|---|
| T-1 | `qteDeriveMarkup` and `qteMarkupValueCheck` tables | value check: 500.0000004 ok(500), 500.0001 over, 0.0000001 zero, −0.0000001 zero, −5 neg, NaN; derive: k10 over500 (500.0001), **k12 over500 (500.000001, the literal AC-6d boundary)**, k11 noprice (A1); k1 → ok 33.333333; k2 → below −16.666667; k3, k4 → ok 0; k5 noprice; k6 nocost; k7 over500; k8 ok 500 (AC-1, 1c, 6d) |
| T-2 | AC-1, 1b | link k1 **without `await`**: markup, `mkpSrc:'catalogue'`, `lidPrice` 4 present immediately; `syncQLFromDOM` round trip leaves markup unchanged |
| T-3 | AC-2, 3, 4 | `cQte` unit sell within 5×10⁻⁴ of 4.00; freight/duty move it; GBP item same markup as USD, cost FX-converted |
| T-4 | AC-5, 5b, 5c, 5d | typed 20 kept `'manual'`, no prompt even for k5; blank derives; typed −5 → prompt, accept `'belowcost'`, cancel → unlinked/unchanged; typed 600 → toast, not applied; one confirm call |
| T-5 | AC-6, 6b, 6c, 6d, 6e, 6f, 6g **(6e via the real dialog: `qtRealMk()`, then assert `mockEl('qmk-why').textContent` equals the exact zero-cost string (`QMK_WHY.nocost`); the refusal strings are asserted on `mockEl('qmk-err').textContent` for −5 (both contexts, `QMK_ERR.negBelow`/`negNoBelow`), 0, 600, blank and NaN; `qmkCancel()` resolves; fields (incl. `qmk-err`) are reset on every open — a retained CONFIRM/reason is cleared)** | prompt per unusable item once; no silent 15%; cancel → skipped toast "no markup entered"; value → `'prompt'`; price 0 offers no below-cost; value check −5/0/600/12.3456789; contexts offering (d) |
| T-6 | AC-7, 7b, 7c | k2 → prompt with below-cost; without `CONFIRM`/blank/201-char reason refused (dialog functions); accepted → negative markup, reason stored; **`cQte` unit sell within 5×10⁻⁴ of the catalogue price 2.50 (AC-7c)**; refusals asserted on `mockEl('qmk-err').textContent` |
| T-7 | AC-7d, **7e**, 17h, typed-negative dialog outcomes | `qlMarkupFocus`/`qlMarkupChanged` direct calls: typed −12.5 → one prompt; cancel restores the pre-edit value in the DOM input **and** `cQL` (**fixture: `cQL` markup 20, DOM value `'25'` at focus, type −5, cancel → `'25'`**, so a restore from `cQL` would fail); **AC-7e: grid-typed −100 and −150 are refused by a toast at `change`, the pre-edit value restored, and `vQte` rejects them at save (T-9);** dialog outcomes (a) value → `'prompt'`, reason removed; (b) pass-through; (d) below-cost;  repeat change restores last committed; no capture → `cQL` fallback; blank/600 on a governed line refused + restored |
| T-8 | AC-8 | **Draft save logs too; a renumbered line (an earlier line removed) and an edited quote number do not duplicate; only value+reason are compared;** save twice → one `below_cost_set` event; changed value/reason → second; A→B→A → third; failed save and removed line → none; Cloud-created quote logs after id exists; no log-stamp key on the line |
| T-9 | AC-9…9j **(incl. AC-9c: typing on a plain line stamps nothing and it can be blanked)** | `vQte` rules, each branch: governed blank/NaN/600/−100/−150; plain blank passes; legacy linked (no `lidPrice`) blank passes; plain line −12 blocked; legacy saved negative unchanged vs changed; post-feature line untick-blank blocked; pass-through exempt; typed 12 → `'manual'`; below-cost typed 5 → `'manual'` + reason removed + event stays |
| T-10 | AC-10, 10b–10e | save/reopen carries `mkpSrc`, `belowCostReason`, `lidPrice`; legacy line gains **no** key (assert on `saveQte()` output); Unlink table for every provenance: no price changes, `'catalogue'`→`'manual'`; relink keeps typed markup with the clause; relink of `'belowcost'` re-runs the flow (stored reason untouched until resolved); legacy Unlink unchanged; blank-markup line → plain; **the rendered Unlink button's `title` is `Detach from the catalogue; the markup stays as a typed value`** |
| T-11 | AC-11…11c | no badge without `lidPrice`; price drift for `'catalogue'` only; both-drift single message; suppression for others |
| T-12 | AC-12, 12a–12d | Refresh `'catalogue'` re-derives + rewrites pair; cancel changes nothing (deep-equal before/after); other provenances untouched markup, pair rewritten together; legacy gains no `lidPrice`; prompt outcomes |
| T-13 | AC-13 | below-cost and negative-markup legacy lines not queued; others still queue |
| T-14 | AC-14 | snapshot changes when `mkpSrc`/`belowCostReason`/markup change |
| T-15 | AC-15 | legacy fixtures → hard-coded golden `cQte`/`qteCustomerModel` values; no new fields on the customer model |
| T-16 | AC-17…17g **(incl. AC-17d: untick on a non-post-feature line behaves as `REQ-QTE-007`; AC-17e: a non-zero typed on a pass-through line clears the flag, `'manual'` only if post-feature linked; `ctx.qlPassThrough(rid) === undefined`, i.e. not thenable)** | tick removes provenance (keeps `lidPrice`); untick derives synchronously (called **without `await`**, state asserted immediately); unusable snapshot → blank; consistent-pair cases (prompt-linked, typed-wins, pass-through-linked, refreshed pass-through); link-existing on a pass-through line |
| T-17 | AC-18 | notice text present; 200-char cap (dialog + `vQte`); `san()` escapes HTML in the `title`; reason absent from the customer document and the internal sheet (sentinel) |
| T-18 | AC-19 | `AI_SYSTEM_PROMPT` contains the new substrings (incl. the corrected event/Cloud statements); user-guide updated |
| T-19 | AC-20a, AC-1 title | extract the `ql-mkp-RID` input's own tag (`/<input[^>]*id="ql-mkp-RID"[^>]*>/`) and assert **that tag** contains `onfocus`, `onchange`, `step="any"`, a `min` below 0, `width:84px`; for a `'catalogue'` k1 line its `title` contains `33.33% markup = 25.0% margin on price`; a `'belowcost'` line's title contains the escaped reason; governed-blank, pass-through and non-finite titles per C10 |
| T-20 | hygiene | `qtFx` stub default; `mockElements` reset for `ql-mkp-*`, `qmk-*`; `fmtN(` call-count guard re-checked |
| Manual | AC-20 | **Playwright at build-gate**: link → value shown (6 dp readable) → typed negative → CONFIRM + reason dialog → below-cost line → drift → Refresh → customer-quote warning; the scratch copy has the `#auth-gate` overlay removed (never guess the password) |

**Existing tests (enumerated at spec time; the build-time suite run is the confirmation, not the first look).**
| Existing test | Impact |
|---|---|
| `tests/run.js:15363`–`15368` (SPEC-QTE-004 T-17, AI prompt) | **Edited**: pins `Refresh cost updates cost and CBM only, not supplier, description, UOM or DG.` — replaced by the new Refresh sentence (C16); the other four pinned substrings stay true because only the Refresh/Unlink sentences change |
| `tests/run.js:14793`–`14798` (`fmt(`/`fmtN(` call-count guard, `fmtN` = 17) | **Unchanged** by design: C9's helper `qteDriftText()` carries the only two `fmtN(` sites; the title uses `toFixed`; no `fmt(` added. Re-run at build |
| `tests/run.js:15287`–`15303` (T-10a–e typed values survive; Refresh of a linked line) | Unchanged: the assertions read the typed line A only; the Refresh now re-derives the linked line's markup silently (price 20, cost 12, no prompt) |
| `tests/run.js:15316`–`15320` (T-12, customer document shows no catalogue/Refresh text) | Unchanged: "Refresh from catalogue" lives in `qteLineInfoHtml`, not `prevQteDoc` |
| `tests/run.js:15354`–`15359` (typed markup 20 survives link-existing; one confirm) | Unchanged (typed-wins; the widened gate is the same single confirm) |
| `tests/run.js:15209`, `:15348`, `:15360` (unlink key-absence lists) | Unchanged: they omit `lidPrice`, which Unlink also removes |
| `tests/run.js:15276`, `:16967`–`:16983` (promotion `suggestedPrice`) | Unchanged: expected values are computed from the line's own `sellP` |
| `tests/run.js:18125`–`:18188` (pass-through, synchronous calls) | Unchanged; T-16 adds cases |
| `tests/run.js:18141`–`18156`, `:1462`–`:1463`, `:18165` (Mkp input attribute assertions) | Unchanged **provided** C10 keeps the attribute order: `id`, `value`, the other attributes, `title` last, ` disabled` after it (these tests assert `%" disabled>` and `id=… value=…` adjacency); recorded as a build constraint |
| Tests linking `z1` (cost 0) | None exist (`z1` appears only in `qtItems()`), so no shipped test reaches the new prompt |
The new `## Quotes` prompt text must not contain `Unit Cost` (`tests/run.js:15369`–`15370`). Any other failure the build-time run reveals is recorded in §10 (build errata) with its reason, never edited blindly.

**Mutation tests (each reverted in a scratch copy; the predicted test must fail, then restore).**
M1 thousandths → float comparison (T-1) · M2 pair rule removed (T-2, T-12) · M3 pair rule applied to a legacy refresh (T-12) · M4 `lidPrice`/`lidCost` rewritten separately (T-12) · M5 prompt fallback to quote-level restored (T-5) · M6 `CONFIRM`/reason/200 checks removed (T-6) · M7 value check compares before rounding (T-1) · M8 `qteAskMarkup` does not reset on open (T-5, the real-dialog case) · M9 option (d) offered in the unusable-price prompt (T-5) · M10 `vQte` governed rule removed (T-9) · M11 negative-needs-reason rule removed (T-9) · M12 `markupLoaded` grandfather removed (T-9) · M13 typed-wins reversed (T-4) · M14 typed 0–500 on a governed line not stamping `'manual'` (T-9) · M15 `'belowcost'`→`'manual'` reason removal removed (T-9) · M16 typed-blank/over-500 refusal at `change` removed (T-7) · M17 focus-capture restore removed (T-7, the 20-vs-25 fixture) · M18 restore reads `cQL` after the sync (T-7) · M19 `'catalogue'`→`'manual'` re-stamp removed (T-10) · M20 Unlink removes `mkpSrc` for non-catalogue lines (T-10) · M21 Unlink changes a price (T-10) · M22 relink of a kept negative skips the below-cost flow (T-10) · M23 `mkpSrc`/`belowCostReason` dropped from `QTE_MKP_KEYS` (T-10) · M24 `lidPrice` dropped from `QTE_LINK_KEYS` (T-10) · M25 absent-`lidPrice` drift guard removed (T-11) · M26 drift gate on `mkpSrc` removed (T-11) · M27 Refresh atomic guard removed (T-12) · M28 event dedupe compares the whole summary (T-8, the renumber case) · M29 event dedupe removed (T-8) · M30 unconditional `await` in `qteAddFromCatalogue` (T-2 immediate read) · M31 an `await Promise.resolve()` inserted at the start of `qlPassThrough` (T-16: return value not `undefined`, state not yet set) · M32 synchronous untick derivation removed (T-16) · M33 `onchange`→`oninput` on the `ql-mkp-` tag (T-19, scoped to that tag) · M34 promotion exclusion removed (T-13) · M35 snapshot not extended (T-14) · M36 the `v <= -100` refusal at `change` removed (T-7) · M37 typed-negative option (a) not stamping `'prompt'` or not clearing the stale reason (T-7) · M38 typed-negative option (b) branch removed (T-7) · M39 derivation reverted to the quote-level markup fallback (T-2).

## 5. Gate checklist
spec-gate (this document) → build → build-gate (mutations, Playwright) → `security-gate` (dialog/`title`/`san()`, the reason's data flow) → `schema-migration-reviewer` (expect no schema change; lines-jsonb keys only). Mandatory citation script before every submission.

## 6. Risks and rollback
Rollback is a revert of the commit; no data migration to undo. Risk: a stored quote saved by this version, re-saved by an **older cached client**, loses `mkpSrc`/`lidPrice`/`belowCostReason` (§7). Risk: the modal flow is not faithfully observable in the mock DOM — mitigated by the pure helpers, the replaceable seam and the mandatory real-browser check.

The two new inline handlers (`onfocus`, `onchange`) interpolate `l.rid` unescaped, two more instances of `SEC-GAP-028` (disclosed, to be fixed with the others).

## 7. Older-client note (disclosed, same class as `QTE-GAP-007`)
An older client's `saveQte()` whitelist literal drops the three new keys on re-save: the line keeps its markup value but loses its provenance and (for `lidPrice`) its governed status, i.e. it degrades to today's behaviour. Hard-refresh every device after deploy.

## 8. Self-review (author — NOT independent)
Verified against the live file: `qteApplyLink` `:15293` (always writes `lidCost`), `qteAddFromCatalogue` `:15445`, `qteLinkExisting` `:15468` (confirm gate `:15472`–`:15473`), `qteUnlink` `:15481`, `qteRefreshLine` `:15486`, `qteDrift` `:15348`, `qteLineInfoHtml` `:15359`, `qlEffectiveMarkupInput` `:15251`, `qlFld` `:15245` (missing element → `''`), `qlPassThrough` `:15330`, Mkp cell `:15561`, `vQte` `:15719`, `editQte` `:15192`, promotion block `:15886`–`:15906`, `logEv` `:4715`, `san` `:4810`, `#ov-qrate` `:3116`, `qteAskRate` `:15429`, test helpers `:15078`–`:15118`. **Not verified / weaknesses:** real-browser focus/blur/Save ordering and the final input width; whether any existing test outside `:15060`–`:15520` asserts a linked line's sell number (the build-time suite run is the check); the `title`-attribute copy; the exact toast wording; price-history: a derived markup versions a line on its first save (`:15775`–`:15780`) — the expected `priceHistory[0]` has `markup` = the derived value, asserted in T-2/T-3. **v3: both spec-gate rounds are dispositioned in §9 and §9b; the verification of v3 is pending.**

## 9. Disposition of spec-gate round 1 (v1: FAIL, 9 blocking, 10 advisory; every finding verified against the SPEC text and the code before acceptance)
**B1** (`qteMarkupValueCheck` compared before rounding) → C2 rewritten (round first, then classify) + T-1 cases. **B2** (dedupe on the whole summary duplicated on renumber/quote-number edit) → C14 `qteBelowCostKey` (value + reason only) + T-8 cases. **B3** (`syncQLFromDOM()` ran before the cancel restore, restoring the typed negative; elided branches) → C11 rewritten: `before` captured first, sync only after a non-cancel outcome, every branch written out; the typed-negative (a)/(b) outcomes are **REQ v7's two new D3b rows**. **B4** (`maxlength` silently cut a pasted reason; no reset on open) → C4: no `maxlength`, live counter, reset on every open. **B5** (title lacked the 2 dp markup and margin; width unfixed) → C10: formulas, strings, `width:84px`, T-19. **B6** (mutation list incomplete; M15/M16/M17 not guaranteed to fail) → §4 rebuilt to M1–M35 with scoped/strengthened assertions. **B7** (existing-test list deferred) → §4 enumerates every touchpoint; the `fmtN` guard is kept at 17 by the `qteDriftText` helper; the pinned AI-prompt test is edited. **B8** (uncovered ACs) → `k10`/`k11`, T-5/T-7/T-8/T-9/T-16 additions, the real-dialog test via `qtRealMk()`. **B9** (documentation targets) → C16 names `user-guide.md:111/:114/:133`, `AI_SYSTEM_PROMPT` `:12936`/`:12942`/`:13138`/`:13139`/`:13168`, the verb list and entity type. **Advisories:** A1 → derive floor; A2 → REQ wording for rule 2; A3 → §6 note; A4 → harness section; A5 → C14 placement + Draft-save test; A6 → GDPR flow; A7 → C11 prose; A8 → C5 toast; A9 → C16; A10 → C6 comment.

## 9b. Disposition of spec-gate round 2 (v2: CONDITIONAL PASS, 3 narrow blocking, 12 advisory; verified against the code and the SPEC text before acceptance)
**N1** (false citation `index.html:15782`, which is a `}`) → C14 now cites `:15825` (`ensureSbAuth`) and `:15845` (Cloud error). **N2** (dialog refusal and explanation texts were a comment) → C4 gives the exact `QMK_ERR` and `QMK_WHY` strings, the `#qmk-err` channel (not `toast`) and the real-dialog assertions in T-5/T-6. **N3** (uncovered AC clauses) → T-1 `k12` (the literal 500.000001 boundary), T-6 sell assertion (AC-7c), T-7 AC-7e case + reconciliation note, T-10/T-19 Unlink-tooltip assertion. **Advisories:** A1 derive floor on the raw value; A2 `rQLT()` always after a handled change; A3 titles for governed-blank / pass-through / non-finite; A4 `qteBelowCostKey(sum, rid)` cuts at the line's own tag; A5 counter uses trimmed length; A6 the typed negative is rounded to 6 dp; A7 attribute-order build constraint recorded; A8 M37/M38 added for the typed-negative (a)/(b) branches; A9 the `Unit Cost` constraint recorded; A10 M39 (derivation reverted); A11 a blank dialog entry is `'nan'`; A12 `ql-mkp-*` mocks reset in `qtFx()`.

## 9c. Disposition of spec-gate round 3 (v3: PASS, no blocking, 6 advisory)
A (C10 sample width) → 84px. B (`_qmkCtx` undeclared) → module-scope `var _qmkCtx = null;` named; the open-reset sequence is real code, not a comment, at build (M8 depends on it). C (C9 test line) → `:14798`. D (derive floor not in REQ) → accepted as a disclosed SPEC decision, no REQ change. E (`negBelow` wording in the `below` context steers to the derived value) → build note: that context's text says below cost applies the catalogue-derived value. F → build constraint: no literal `fmt(`/`fmtN(` in new `index.html` comments.
