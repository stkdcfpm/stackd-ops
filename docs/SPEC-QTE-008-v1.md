# SPEC-QTE-008: Catalogue-linked quote lines take their markup from the Line Item — derivation, prompt, below-cost override, drift/Refresh, save backstop

**Status:** v1 — DRAFT, **not yet spec-gated**. Implements `docs/REQ-QTE-008-v6.md` (requirements-gate: PASS after five rounds). Run `node scripts/check-req-citations.js docs/SPEC-QTE-008-v1.md` before submission.
**Version target:** v2.9.109. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none — the new per-line keys (`lidPrice`, `mkpSrc`, `belowCostReason`) ride inside the existing `lines` jsonb; no localStorage key, no entity, no Supabase column. `schema-migration-reviewer` to confirm.
**Deploy order:** no migration, so none. Hard-refresh every device after deploy (§7, older-client note).
**GDPR / data flow:** one new free-text field, `belowCostReason` (≤ 200 characters), stored in localStorage, in the quote's `lines` jsonb (Supabase when Cloud Data is configured) and in `DB.events` (local only). Controls are requirements (REQ-QTE8-016): in-dialog notice, cap, `san()`, never on any document or webhook; `AI_SYSTEM_PROMPT` corrected (C16). `SEC-GAP-022` applies.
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
  if (pm < cm) return { kind: 'below', markup: qteR6((p - c) / c * 100) };
  var mk = (pm === cm) ? 0 : qteR6((p - c) / c * 100);
  return mk > 500 ? { kind: 'over500', markup: mk } : { kind: 'ok', markup: mk };
}
// the same, from a line's own snapshot (lidCost, lidPrice — both in the catalogue's currency, no FX)
function qteDeriveFromSnapshot(l) { return qteDeriveMarkup({ cost: l.lidCost, price: l.lidPrice }); }
// D3: a line governed by this feature
function qteGoverned(l) { return !l.passThrough && !!(l.mkpSrc || (qteIsLinked(l) && l.lidPrice !== undefined)); }
// D6: dialog value rule — {ok:true, value} | {ok:false, why:'neg'|'zero'|'over'|'nan'}
function qteMarkupValueCheck(v) { v = +v; if (!isFinite(v)) return {ok:false,why:'nan'}; if (v < 0) return {ok:false,why:'neg'}; if (v === 0) return {ok:false,why:'zero'}; if (v > 500) return {ok:false,why:'over'}; return {ok:true,value:qteR6(v)}; }
function qteReasonCheck(r) { r = String(r == null ? '' : r).trim(); return (r !== '' && r.length <= 200) ? {ok:true,value:r} : {ok:false,why: r === '' ? 'blank' : 'long'}; }
function qteBelowCostSummary(num, n, rid, markup, reason) { return 'Below-cost markup set on ' + num + ' line ' + n + ' [' + rid + '] (' + markup + '%) — reason: ' + reason; }
```
`qteMarkupValueCheck` rounds to 6 dp (REQ D6); the 500 cap is compared **after** rounding (`500.0000004` rounds to `500` and is accepted; AC-6d). `qteDeriveMarkup` uses exact values for the markup once the thousandths classification says "not below, not equal" (D1); a price whose thousandths equal the cost's gives exactly `0` (AC-1c).

### C3 — pair rule in `qteApplyLink` (`:15293`)
One added statement, after `l.lidCost = …` (`:15302` region):
```js
if (!snapshotOnly || l.lidPrice !== undefined) l.lidPrice = +li.price || 0;   // REQ-QTE8 D3 pair rule
```
Every link (`snapshotOnly` falsy) stamps `lidPrice` (`0` when the price is absent); a Refresh (`snapshotOnly`) rewrites it **only** for a line that already has it, so a legacy linked line never gains it and never becomes governed. `qteApplyLink` still never touches `markup`/`mkpSrc` — those decisions live in the three callers. Its three callers are the only call sites (`qteAddFromCatalogue` `:15462`, `qteLinkExisting` `:15478`, `qteRefreshLine` `:15503`).

### C4 — `#ov-qmk` and `qteAskMarkup(ctx)`
**HTML** — placed **after** `#ov-qrate` (all `.ov` share one z-index; an overlay placed earlier renders under the Quote modal), same `.ov > .modal > .mh/.mb` structure and button classes as `#ov-qrate`:
`#qmk-title`, `#qmk-item` (item name, via `textContent`), `#qmk-why` (reason text, `textContent`), `#qmk-val` (`type=number step=any`), buttons `#qmk-bval` ("Use this markup"), `#qmk-bpt` ("Mark as pass-through"), `#qmk-bcancel`, and a below-cost block `#qmk-below` (hidden unless offered) with `#qmk-confirm` (type `CONFIRM`), `#qmk-reason` (`maxlength="200"`), the visible notice **"Do not enter personal data — this reason is stored with the quote, synced to Cloud Data when configured, and written to the local event log."**, and `#qmk-bbelow` ("Allow below cost"). All dynamic text uses `textContent` or `san()`.
**JS** — mirrors `qteAskRate` (`:15429`) including its "never leave an earlier prompt hanging" rule:
```js
var _qmkResolve = null;
function qteAskMarkup(ctx) {   // THE function tests replace. ctx = {item, kind:'noprice'|'nocost'|'over500'|'below'|'typedneg', allowBelow:bool, belowValue:number|null}
  return new Promise(function(resolve) { if (_qmkResolve) _qmkResolve({action:'cancel'}); _qmkResolve = resolve; /* fill the dialog from ctx; open #ov-qmk */ });
}
function qmkDone(r) { G('ov-qmk').classList.remove('on'); var f = _qmkResolve; _qmkResolve = null; if (f) f(r); }
function qmkValue()  { var c = qteMarkupValueCheck(G('qmk-val').value); /* refuse + message per D6 (neg → "link first and type a negative into the grid" when !allowBelow) */ if (c.ok) qmkDone({action:'value', value:c.value}); }
function qmkPass()   { qmkDone({action:'passthrough'}); }
function qmkBelow()  { if (G('qmk-confirm').value !== 'CONFIRM') { toast('Type CONFIRM exactly to proceed.'); return; } var r = qteReasonCheck(G('qmk-reason').value); if (!r.ok) { toast(r.why === 'long' ? 'Reason is longer than 200 characters.' : 'A reason is required.'); return; } qmkDone({action:'belowcost', reason:r.value}); }
function qmkCancel() { qmkDone({action:'cancel'}); }
```
Contexts that offer `#qmk-below` (REQ D6): `kind:'below'` (value = `belowValue`, the derived negative) and `kind:'typedneg'` (value = the typed number). For `noprice`/`nocost`/`over500` the block is hidden and a negative entry in `#qmk-val` is refused with the "link first, type the negative in the grid" message. `nocost` shows the zero-cost explanation (AC-6e). The modal's backdrop click and ✕ call `qmkCancel()`.

### C5 — `qteAddFromCatalogue` (`:15445`)
Three phases; **an `await` executes only on the branch that needs a prompt**, so with stored rates and usable prices the function still completes synchronously (the shipped helper `qtLinked()`, `tests/run.js:15118`, calls it without `await` and reads `cQL[0]` immediately — that property is part of the contract, AC-1/T-2).
1. *Rates* — unchanged loop.
2. *Decisions* — for each item with a rate: `d = qteDeriveMarkup(li)`; `ok` → plan `{li, markup:d.markup, src:'catalogue'}`; `nocost|noprice|over500` → `a = await qteAskMarkup({item, kind:d.kind, allowBelow:false})`; `below` → `a = await qteAskMarkup({item, kind:'below', allowBelow:true, belowValue:d.markup})`. Map `a`: `value` → `{markup:a.value, src:'prompt'}`; `belowcost` → `{markup:d.markup, src:'belowcost', reason:a.reason}`; `passthrough` → `{pass:true}`; `cancel` → skipped with reason "no markup entered". A prompt is asked at most once per item.
3. *Build* — **one** `syncQLFromDOM()` (the grid may have changed while a rate prompt was open), then for each plan: `l = {rid:uid(), dutyPct:0}; qteApplyLink(l, li, 1, r.rate, r.src);` then apply the plan (`l.markup`/`l.mkpSrc`/`l.belowCostReason`, or `l.passThrough = true; l.markup = 0`), `cQL.push(l)`; finally `rQLT(); calcQte();`.
Toast: `Skipped (no rate entered): …` and `Skipped (no markup entered): …` (two clauses, either may be empty). The loop over `items` is a `for` loop; any former callback `return` becomes `continue` (documented repo trap).

### C6 — `qteLinkExisting` (`:15468`)
After the first `syncQLFromDOM()` (`l.markup` is now the live value or absent):
```
exMk = (l.passThrough || l.markup === undefined) ? undefined : +l.markup
precheck (before any prompt): exMk > 500            → toast "Markup above 500%"; return          (AC-5d)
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
Return `{kind:'both', …}` when both, else the existing `{kind:'cost', …}` unchanged, else `{kind:'price', was:+l.lidPrice||0, now:+li.price||0, cur}`. `qteLineInfoHtml` adds texts: `price` → "Catalogue price changed since quoted: was X, now Y (markup not changed)"; `both` → one message naming both; the cost text is byte-identical to today. An absent `lidPrice` never produces price drift (AC-11).

### C10 — `rQLT` Mkp cell and Unlink tooltip (`:15561`, `:15572`)
```html
<input type="number" id="ql-mkp-RID" value="…raw l.markup…" placeholder="Q" min="-99.999999" max="500" step="any"
       style="…width:80px;" oninput="calcQte()" onfocus="qlMarkupFocus('RID')" onchange="qlMarkupChanged('RID').catch(function(){})" title="…">
```
`value` is unchanged (raw `l.markup`, `:15543`); `min` is `-99.999999` (a negative is not `:invalid`); `step="any"` (33.333333 is not `:invalid`); width widened (final width fixed at the Playwright check). **`title` by state** (all text through `san()`, which escapes `"`/`'`, `:4810`): governed `'catalogue'` → "Derived from the catalogue: (price − cost) ÷ cost, applied on landed cost. Editing makes it a typed value."; `'manual'`/`'prompt'` → "Typed markup, applied on landed cost."; `'belowcost'` → "Below-cost markup. Reason: " + `san(l.belowCostReason)` (the one in-editor render site of the reason); ungoverned → the shipped "Blank = inherit quote-level N%". Unlink button `title` (`:15572`) → "Detach from the catalogue; the markup stays as a typed value".

### C11 — handlers
```js
function qlMarkupFocus(rid) { var l = qlLine(rid); if (l) l._mkBefore = qlFld(rid, 'mkp'); }       // transient; saveQte()'s whitelist literal drops it
function qlMarkupRestore(rid) { var l = qlLine(rid); if (!l) return; var b = (l._mkBefore !== undefined) ? l._mkBefore : (l.markup === undefined ? '' : l.markup);
  G('ql-mkp-' + rid).value = b; if (b === '') delete l.markup; else l.markup = +b; calcQte(); }    // writes the DOM input FIRST (syncQLFromDOM reads the DOM)
async function qlMarkupChanged(rid) {
  var l = qlLine(rid); if (!l) return; var raw = qlFld(rid, 'mkp'), gov = qteGoverned(l);
  if (raw === '')                       { if (gov) { toast('Enter a markup %, mark it as pass-through, or allow below cost'); qlMarkupRestore(rid); } else { syncQLFromDOM(); l._mkBefore = ''; calcQte(); } return; }
  var v = +raw; if (!isFinite(v) || v <= -100 || (v > 500 && gov)) { toast(…); qlMarkupRestore(rid); return; }
  if (v < 0) { var a = await qteAskMarkup({item:…, kind:'typedneg', allowBelow:true, belowValue:v});
               syncQLFromDOM();
               if (a.action === 'belowcost') { l.markup = v; l.mkpSrc = 'belowcost'; l.belowCostReason = a.reason; delete l.passThrough; }
               else if (a.action === 'value') { l.markup = a.value; if (gov) l.mkpSrc = 'manual'; … }
               else if (a.action === 'passthrough') { l.passThrough = true; l.markup = 0; delete l.mkpSrc; delete l.belowCostReason; }
               else { qlMarkupRestore(rid); return; }
               l._mkBefore = String(l.markup); rQLT(); calcQte(); return; }
  syncQLFromDOM();                                                                                  // v in [0, 500]
  if (l.passThrough && v !== 0) { delete l.passThrough; if (qteIsLinked(l) && l.lidPrice !== undefined) l.mkpSrc = 'manual'; else delete l.mkpSrc; }
  else if (gov) { if (l.mkpSrc === 'belowcost') delete l.belowCostReason; l.mkpSrc = 'manual'; }   // ungoverned plain/legacy line: nothing stamped
  l._mkBefore = String(raw); calcQte();
}
```
`qlMarkupFocus`/`onfocus` capture the committed value; after every handled `change` the capture is updated to the last committed value (spinner-arrow repeats restore to the last committed value, AC-17h); `change` without a capture falls back to `l.markup` (REQ D7). The prompt is modal, so no re-render can occur while it is open; `qteAskMarkup` is the one replaceable seam. Blank typed on a plain line is allowed (inherit).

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
  else if (live !== undefined && isFinite(live) && live < 0 && !(l.belowCostReason && String(l.belowCostReason).trim()) && !(l.markupLoaded !== undefined && +l.markupLoaded === live)) errs.push(n + 'A negative markup needs a below-cost reason');
  if (l.belowCostReason && String(l.belowCostReason).length > 200) errs.push(n + 'Below-cost reason is longer than 200 characters');
});
```
`editQte()`: `cQL = (q.lines||[]).map(function(l){ var c = Object.assign({}, l); if (c.markup !== undefined && c.markup !== null && c.markup !== '' && +c.markup < 0) c.markupLoaded = +c.markup; return c; })` — set **only here** (`openQte`, RFQ-derived and AI-created paths set none, correctly: they carry no loaded negative); never persisted (the `saveQte()` literal drops it). Legacy plain/linked lines that are non-negative are never newly rejected (they are neither governed nor negative).

### C14 — `saveQte()` (`:15735`)
**Event** — placed with the existing post-persistence block (after both the local and Cloud branches, where `qt.id`/`qt.num` are final and the promotion block already sits, `:15886`), so it runs only after a successful save:
```js
lines.forEach(function(l, idx) {
  if (l.mkpSrc !== 'belowcost' || !l.belowCostReason) return;
  var sum = qteBelowCostSummary(qt.num, idx + 1, l.rid, l.markup, l.belowCostReason), tag = '[' + l.rid + ']', last = null;
  for (var k = DB.events.length - 1; k >= 0; k--) { var e = DB.events[k]; if (e.entityType === 'quote' && e.entityId === qt.id && e.verb === 'below_cost_set' && String(e.summary).indexOf(tag) !== -1) { last = e; break; } }
  if (!last || last.summary !== sum) logEv('quote', qt.id, 'below_cost_set', sum, 'operator');   // dedupe against the LATEST event for this line; no persisted stamp
});
```
`logEv` (`:4715`) pushes newest-last and persists; there is no entity-type whitelist. A removed line or a failed/cancelled save never reaches this block, so logs nothing (AC-8). A revert A→B→A logs again; a renumbered line or edited quote number still matches by `[rid]` (the comparison is against the latest event for that rid; the summary differs only if its content differs, in which case a new event is correct).
**Promotion exclusion** — immediately after the `if (l.passThrough) return;` line (`:15891`): `if (l.mkpSrc === 'belowcost' || qteEffectiveMargin(l, markup) < 0) return;` (`markup` is the quote-level value already in scope there).

### C15 — snapshot (`:16531`)
Append `String(l.mkpSrc || '')` and `String(l.belowCostReason || '')` to each line tuple in `qteFormSnapshot()`; the Mkp DOM value and `passThrough` are already covered.

### C16 — documentation and housekeeping (standing checklist)
- `AI_SYSTEM_PROMPT`: linking brings the catalogue markup (**markup on cost** vs the Line Items tab's margin on price); the no-price prompt; the **below-cost override** and that there is **no admin role**; drift and **Refresh from catalogue**; Unlink keeps the markup as a typed value; and the two corrected event statements (`index.html:13137`–`:13138`): events may carry operator-entered free text (a below-cost reason — **do not enter personal data**), and the reason is also stored in the quote's `lines`, which is synced when Cloud Data is configured. No apostrophes in the single-quoted strings.
- `docs/user-guide.md`: the Quote-lines section — `:111` ("Unlink … its values stay": the derived markup now stays as a typed value), `:114` ("Refresh cost" → "Refresh from catalogue"), plus linking, the markup prompt, below-cost override (CONFIRM + reason) and drift.
- The three hardcoded version strings → v2.9.109 (`<title>`, nav badge `.42rem`, `AI_SYSTEM_PROMPT` self-description), in-app changelog, `docs/version-history.md`, `CLAUDE.md` (version, test count, a QTE-008 paragraph), `STACKD_CONTEXT.md`, `docs/known-gaps.md` (REQ §7 gaps (a)–(m)), `docs/requirements-tracker.md` + Notion mirror (aggregate wording, no real figures).

---

## 3. Data flow and state
Line states and transitions are exactly REQ D3b. Persisted per line: `markup`, `mkpSrc` (`'catalogue'|'prompt'|'manual'|'belowcost'`, absent for pass-through/plain/legacy), `belowCostReason`, `passThrough`, `lidPrice` (+ the shipped `lid*`). Transient (never saved): `_mkBefore`, `markupLoaded`. Governed predicate `qteGoverned()` is evaluated on `cQL` state and the live input; pricing needs no change (`qteEffectiveMargin` `:15080` already prefers `line.markup`). Cloud Data carries `lines` opaquely (`refreshQteFromSupabase`, `persistQteChange`), so no builder changes. Events stay local.

## 4. Test plan (`tests/run.js`)
**Harness changes.** `qtFx()` (`:15092`) also stubs `qteAskMarkup` with a default answer `{action:'cancel'}` (a test that reaches the real modal would otherwise hang), records calls in `qtMkCalls`, and accepts an answer function; `qtMirror()` (`:15103`) already mirrors `ql-mkp-` and `ql-pt-`; reset every new per-line mock input and `ov-qmk` fields in `saveQteSetup()` (`:899`) / `qtFx()`; a helper `qtType(rid, v)` sets `mockEl('ql-mkp-'+rid).value` then `await ctx.qlMarkupChanged(rid)`. **Async tests use `testAsync`** (a sync `test()` with an async body never fails). Fixtures (synthetic only) `qkItems()`: `k1` cost 3 / price 4; `k2` 3 / 2.5 (below); `k3` 3 / 3 (equal); `k4` 3 / 2.9996; `k5` 3 / 0; `k6` 0 / 4; `k7` 1 / 7 (600%); `k8` 1 / 6 (exactly 500); `k9` GBP 3 / 4. Existing `qtItems()` are left as is.

| Test | Covers | Assertions (summary) |
|---|---|---|
| T-1 | `qteDeriveMarkup` table | k1 → ok 33.333333; k2 → below −16.666667; k3, k4 → ok 0; k5 noprice; k6 nocost; k7 over500; k8 ok 500 (AC-1, 1c, 6d) |
| T-2 | AC-1, 1b | link k1 **without `await`**: markup, `mkpSrc:'catalogue'`, `lidPrice` 4 present immediately; `syncQLFromDOM` round trip leaves markup unchanged |
| T-3 | AC-2, 3, 4 | `cQte` unit sell within 5×10⁻⁴ of 4.00; freight/duty move it; GBP item same markup as USD, cost FX-converted |
| T-4 | AC-5, 5b, 5c, 5d | typed 20 kept `'manual'`, no prompt even for k5; blank derives; typed −5 → prompt, accept `'belowcost'`, cancel → unlinked/unchanged; typed 600 → toast, not applied; one confirm call |
| T-5 | AC-6, 6b, 6c, 6e, 6f, 6g | prompt per unusable item once; no silent 15%; cancel → skipped toast "no markup entered"; value → `'prompt'`; price 0 offers no below-cost; value check −5/0/600/12.3456789; contexts offering (d) |
| T-6 | AC-7, 7b, 7c | k2 → prompt with below-cost; without `CONFIRM`/blank/201-char reason refused (dialog functions); accepted → negative markup, reason stored |
| T-7 | AC-7d, 17h | `qlMarkupFocus`/`qlMarkupChanged` direct calls: typed −12.5 → one prompt; cancel restores the focus value in the DOM input **and** `cQL`; repeat change restores last committed; no capture → `cQL` fallback; blank/600 on a governed line refused + restored |
| T-8 | AC-8 | save twice → one `below_cost_set` event; changed value/reason → second; A→B→A → third; failed save and removed line → none; Cloud-created quote logs after id exists; no log-stamp key on the line |
| T-9 | AC-9…9j | `vQte` rules, each branch: governed blank/NaN/600/−100/−150; plain blank passes; legacy linked (no `lidPrice`) blank passes; plain line −12 blocked; legacy saved negative unchanged vs changed; post-feature line untick-blank blocked; pass-through exempt; typed 12 → `'manual'`; below-cost typed 5 → `'manual'` + reason removed + event stays |
| T-10 | AC-10, 10b–10e | save/reopen carries `mkpSrc`, `belowCostReason`, `lidPrice`; legacy line gains **no** key (assert on `saveQte()` output); Unlink table for every provenance: no price changes, `'catalogue'`→`'manual'`; relink keeps typed markup with the clause; relink of `'belowcost'` re-runs the flow (stored reason untouched until resolved); legacy Unlink unchanged; blank-markup line → plain |
| T-11 | AC-11…11c | no badge without `lidPrice`; price drift for `'catalogue'` only; both-drift single message; suppression for others |
| T-12 | AC-12, 12a–12d | Refresh `'catalogue'` re-derives + rewrites pair; cancel changes nothing (deep-equal before/after); other provenances untouched markup, pair rewritten together; legacy gains no `lidPrice`; prompt outcomes |
| T-13 | AC-13 | below-cost and negative-markup legacy lines not queued; others still queue |
| T-14 | AC-14 | snapshot changes when `mkpSrc`/`belowCostReason`/markup change |
| T-15 | AC-15 | legacy fixtures → hard-coded golden `cQte`/`qteCustomerModel` values; no new fields on the customer model |
| T-16 | AC-17…17g | tick removes provenance (keeps `lidPrice`); untick derives synchronously (called **without `await`**, state asserted immediately); unusable snapshot → blank; consistent-pair cases (prompt-linked, typed-wins, pass-through-linked, refreshed pass-through); link-existing on a pass-through line |
| T-17 | AC-18 | notice text present; 200-char cap (dialog + `vQte`); `san()` escapes HTML in the `title`; reason absent from the customer document and the internal sheet (sentinel) |
| T-18 | AC-19 | `AI_SYSTEM_PROMPT` contains the new substrings (incl. the corrected event/Cloud statements); user-guide updated |
| T-19 | AC-20a | `rQLT()` HTML contains `onfocus`, `onchange`, `step="any"`, a `min` below 0 |
| T-20 | hygiene | `qtFx` stub default; `mockElements` reset for `ql-mkp-*`, `qmk-*`; `fmtN(` call-count guard re-checked |
| Manual | AC-20 | **Playwright at build-gate**: link → value shown (6 dp readable) → typed negative → CONFIRM + reason dialog → below-cost line → drift → Refresh → customer-quote warning; the scratch copy has the `#auth-gate` overlay removed (never guess the password) |

**Existing tests that change.** Audit at spec time: linking fixtures now derive their own markup instead of inheriting 15% — `qtItems()` pairs are 2×, 5/9, 50/90 (and `z1` cost 0, which now reaches the prompt, so any test linking `z1` becomes `testAsync` with a stubbed answer). Touchpoints checked: `tests/run.js:15122`–`15360` (T-1…, assert costs/keys, not sell values), `:15276` and `:16967`–`:16983` (expected values are computed from the line's own `sellP`, so they follow the markup), `:15356`–`15359` (typed 20 survives — unchanged), `:15209`/`:15348`/`:15360` (key-absence lists omit `lidPrice`, which Unlink also removes — still true), `:18125`–`:18188` (pass-through, synchronous). **The exact list is produced at build by running the suite after the change and recording every failure; none is edited blindly.**
**Mutation tests (each reverted in a scratch copy; the predicted test must fail, then restore):** M1 `qteDeriveMarkup` thousandths → float comparison (T-1); M2 pair rule removed (T-2, T-12); M3 pair rule applied to legacy refresh (T-12); M4 prompt fallback to quote-level restored (T-5); M5 `CONFIRM`/reason/200 checks removed (T-6); M6 `vQte` governed rule removed (T-9); M7 negative-needs-reason rule removed (T-9); M8 `markupLoaded` grandfather removed (T-9); M9 typed-wins reversed (T-4); M10 `'catalogue'`→`'manual'` re-stamp removed (T-10); M11 Refresh atomic guard removed (T-12); M12 drift gate on `mkpSrc` removed (T-11); M13 event dedupe removed (T-8); M14 `await` made unconditional in `qteAddFromCatalogue` (T-2 sync assertion); M15 `qlPassThrough` made `async` (T-16 sync assertion); M16 `onchange`→`oninput` (T-19); M17 focus-capture restore removed (T-7); M18 promotion exclusion removed (T-13); M19 snapshot not extended (T-14); M20 `lidPrice` dropped from `QTE_LINK_KEYS` (T-10).

## 5. Gate checklist
spec-gate (this document) → build → build-gate (mutations, Playwright) → `security-gate` (dialog/`title`/`san()`, the reason's data flow) → `schema-migration-reviewer` (expect no schema change; lines-jsonb keys only). Mandatory citation script before every submission.

## 6. Risks and rollback
Rollback is a revert of the commit; no data migration to undo. Risk: a stored quote saved by this version, re-saved by an **older cached client**, loses `mkpSrc`/`lidPrice`/`belowCostReason` (§7). Risk: the modal flow is not faithfully observable in the mock DOM — mitigated by the pure helpers, the replaceable seam and the mandatory real-browser check.

## 7. Older-client note (disclosed, same class as `QTE-GAP-007`)
An older client's `saveQte()` whitelist literal drops the three new keys on re-save: the line keeps its markup value but loses its provenance and (for `lidPrice`) its governed status, i.e. it degrades to today's behaviour. Hard-refresh every device after deploy.

## 8. Self-review (author — NOT independent)
Verified against the live file: `qteApplyLink` `:15293` (always writes `lidCost`), `qteAddFromCatalogue` `:15445`, `qteLinkExisting` `:15468` (confirm gate `:15472`–`:15473`), `qteUnlink` `:15481`, `qteRefreshLine` `:15486`, `qteDrift` `:15348`, `qteLineInfoHtml` `:15359`, `qlEffectiveMarkupInput` `:15251`, `qlFld` `:15245` (missing element → `''`), `qlPassThrough` `:15330`, Mkp cell `:15561`, `vQte` `:15719`, `editQte` `:15192`, promotion block `:15886`–`:15906`, `logEv` `:4715`, `san` `:4810`, `#ov-qrate` `:3116`, `qteAskRate` `:15429`, test helpers `:15078`–`:15118`. **Not verified / weaknesses:** real-browser focus/blur/Save ordering and the final input width; whether any existing test outside `:15060`–`:15520` asserts a linked line's sell number (the build-time suite run is the check); the `title`-attribute copy; the exact toast wording; price-history: a derived markup versions a line on its first save (`:15775`–`:15780`) — the expected `priceHistory[0]` has `markup` = the derived value, asserted in T-2/T-3. **No independent review of this SPEC has run.**
