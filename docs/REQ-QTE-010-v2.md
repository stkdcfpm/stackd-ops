# REQ-QTE-010: Quote margin guard — a minimum margin, a live margin indicator, and a typed justification for any non-pass-through line below it

**Status:** v2 — DRAFT, resubmitted after `requirements-gate` round 1 on v1 (FAIL, 8 blocking B1–B8, 10 advisory A1–A10; resolution map in §10). Self-review is **not** a substitute for the gate. Run `node scripts/check-req-citations.js docs/REQ-QTE-010-v2.md` before submission.
**Priority:** high — revenue protection at the point of quoting. Follows `REQ-QTE-007` (v2.9.108) and `REQ-QTE-008` (v2.9.109). Those stop *zero* and *negative* margins being sent silently; nothing yet stops a **low** margin, and the zero-margin check is a tick-box with no reason.
**Type:** change to the Quote editor, the Settings screen and the customer-quote gate. `index.html` and `tests/run.js` only. **No Supabase migration** (new per-line keys ride in the existing `lines` jsonb; the floor is a local Settings value). Version target: next free version after `main` (v2.9.127 at time of writing).
**Depends on / does not duplicate:** `REQ-QTE-007` (pass-through flag; its `nm:`/`bc:` acknowledgements are replaced, §2.5), `REQ-QTE-008` (`belowCostReason`, `qteReasonCheck()`, below-cost event pattern). **Forward link:** `REQ-RBAC-001` (v3.0) replaces the typed reason with per-user permission and approval; §2.9 keeps that a swap.

---

## 1. Problem (verified against `index.html` on `main`, v2.9.127)

- **Zero margin = a tick-box.** `qteCustWarnings()` pushes an `ack`-level `nm:<i>` warning for a non-pass-through line whose effective markup is exactly 0 and a `bc:<i>` warning below 0 (`index.html:17743-17744`). Ticking it needs no reason and leaves no record of why.
- **It only fires when the customer document is generated.** A quote can still be saved, marked Sent or Accepted, and converted to a Purchase Order without that dialog opening (`QTE-GAP-009`).
- **Low margin is not checked at all.** There is no minimum-margin setting. A line at 2% margin goes out silently. The only "bands" in the app (20% / 10%) are cosmetic and live in the Line Item history modal (`liHistBand()`, `index.html:9182`).
- **The editor shows markup, not margin.** The operator prices in *markup on landed cost* (`qt-mkp-disp`, `index.html:3249`; per-line Mkp input); the equivalent margin on price is only in a tooltip. The business and the dashboard talk in margin, so a 15% markup (13.0% margin) is easy to misread — the user guide already warns about this.
- **What is already right:** below cost needs `CONFIRM` + a typed reason, stored on the line and logged (`belowCostReason`, `below_cost_set`, `qteReasonCheck()`, `index.html:16399`, `:17170`). This REQ extends that proven pattern to low and zero margin.

## 2. Requirements

### REQ-QTE10-001 — A minimum margin, set once in Settings; fail-closed
**Minimum quote margin (%)**, stored as `AS.minMarginPct`. **Absent means 10** (operator decision 2026-12-19). It is resolved **at read time** by a single function `qteMinMargin()`: it returns the stored value only if it is a finite number with `0 ≤ v < 100`, **otherwise 10** — so a corrupt, hand-edited, restored or Sheets-pulled value can never silently disable the guard (fail-closed). It is never snapshotted onto a quote: raising it flags existing quotes at the next gate rather than rewriting them.
`saveCfg()` (`index.html:14947`) is a **synchronous whole-form rebuild of `AS` from a whitelist with a single toast**: an invalid value (blank, non-numeric, negative, ≥ 100) **aborts the whole Settings save** with a message (nothing else on the form is half-saved, previous value kept); `0` is allowed ("only zero and negative margins need a reason"). The field is added to `saveCfg()`, `rCfg()` (pre-filled with the *resolved* floor, so saving Settings for the first time persists `10` for an existing operator), the Settings form, and the backup-restore path (which assigns `AS = data.company` wholesale, `index.html:15405`): restore **validates and normalises** the field, and a backup lacking it resolves to 10. `AS` is local-only (`K.as`).

### REQ-QTE10-002 — One margin definition, and a sub-floor predicate defined from the numbers
A line's **margin %** is margin on selling price. With `L` = the line's landed cost (`cQteLine().landed`), `m` = its *effective markup* from `qteEffectiveMargin(line, quoteMarkup)` (`index.html:16185`) and `S = L × (1 + m/100)` the engine's selling price: margin = `(S − L) ÷ S × 100 = m ÷ (100 + m) × 100`. A single helper (`qteLineMargin()`) is the **only** place this formula lives; the badge, gates, warnings and later consumers (`REQ-RPT-004`) call it. Nothing about pricing changes.
**Sub-floor** (the single predicate, `qteLineGuardState()`): a line is flagged when it is **not pass-through** and any of: `L ≤ 0` (no cost basis — a zero-cost line is not "free margin"), `S ≤ 0` (this covers `m ≤ −100`, where the formula is undefined or negative), `S − L ≤ 0` (zero or negative margin, i.e. `m ≤ 0`), or margin `< floor`. Comparison is **strict, in floating point with a 1e-9 tolerance and no rounding**: a margin of 9.9996% is below a 10% floor and is flagged. At floor 10 the equivalent minimum markup is `floor ÷ (100 − floor) × 100` = 11.1111…%; the UI states it rounded **up** to 2 dp (**11.12%**), because a typed 11.11 yields 9.999% and fails (stated in the badge tooltip and the error message so the operator is never surprised). The integer-thousandths rule of `liHistMilli()` is deliberately **not** used here: it exists to ignore float noise in cost/price comparison; here rounding would let a 9.9996% line through.
Flagged-for-zero-price/zero-cost lines **preserve the existing gating** of the `nc:`/`nm:` warnings (a cost-0 line previously needed acknowledging at document generation; it now needs a reason or pass-through). The separate `nc:` (no cost) acknowledgement of `REQ-QTE-007` still exists unchanged.

### REQ-QTE10-003 — Live margin indicator in the quote editor
Each line's Markup cell shows, under the input and Pass-through checkbox, a badge: **OK**; **Low — needs a reason** (red); **Justified** (amber, reason in tooltip via `san()`/`textContent`); **Pass-through** (grey); **n/a** (display only: no cost basis or no price — the *gate* still treats it as flagged per §2.2). It is updated **in place** from `cQL` plus the live DOM in the existing `calcQte()` path (no re-render of the grid, no focus loss) and shows margin %, the markup it derives from, and the minimum markup for the floor.
The totals strip gains a **Margin** figure beside the Markup tile (`qt-mkp-disp`, `index.html:3249`), labelled **distinctly as whole-quote margin** and **not gated**: `(sellUSD − costBasis) ÷ sellUSD`, `costBasis = totalLanded + overhead + freightLine` (overhead, FPM admin and a separate freight line are unmarked cost). **Overstatement disclosed:** a line's margin is a pure function of its markup, so typed/`excluded` freight, overhead overrides, FX staleness or a wrong cost can make the whole-quote margin lower — even negative — while every line badge shows OK; the whole-quote figure is the honest one and is why it is shown. The badge sits in the existing Mkp cell: the 15-column grid and the `colspan="15"` history row are unchanged.

### REQ-QTE10-004 — Justification: a typed reason bound to the markup it justified
A sub-floor line is justified by a reason from **`qteAskJustify(ctx)`**, the one async function tests replace (the `qteAskMarkup()` pattern, `index.html:16615`; overlay placed **after** `#ov-qt`; **resets every field on every open**; no `maxlength` — an over-long paste is refused visibly in the dialog's own error element, never a toast). Rules: trimmed **10–200 characters** (reuses `qteReasonCheck()` for the upper bound, `index.html:16399`, with a 10 lower bound — a speed bump, not a control); no `CONFIRM` typing; the dialog says not to enter personal data. It **syncs the editor first (`syncQLFromDOM()`) and reads the effective markup at OK time**, not at open time.
Stored on the line as **`lowMarginReason`** and **`lowMarginMk`** (the effective markup justified). **A justification is valid only when `lowMarginReason` is a valid string AND `lowMarginMk` is present AND equals the current effective markup (`qteR6`-rounded compare)** — a reason without `lowMarginMk` is unjustified. Changing the markup while still sub-floor needs a fresh reason; reaching the floor makes the reason inert (kept, not deleted). Re-validating at the same value is intended (no re-prompt). **Which reason satisfies which case (B4):** a line with `m < 0` (below cost) is satisfied **only** by a valid `belowCostReason` (`REQ-QTE-008` binding, unchanged — `lowMarginReason` does not satisfy below-cost); any other flagged line (positive sub-floor margin, zero margin, zero cost, zero price) is satisfied **only** by a valid `lowMarginReason`.
**Clearing:** ticking Pass-through (`qlPassThrough()`) or removing the line clears `lowMarginReason`/`lowMarginMk`; Unlink keeps them (markup-intent keys survive Unlink); Refresh is snapshot-only (`REQ-QTE-008`) and never changes markup, so it neither clears nor invalidates a reason.
**Persistence — corrected carry rule (B2):** `QTE_MKP_KEYS` is currently carried with truthiness (`if (l[k]) out[k] = l[k]`, `index.html:17040`), which **silently drops a numeric `0`** — and `lowMarginMk` is `0` for the commonest case (a zero-margin line). The new keys are therefore carried with a **separate rule**: copied when `!== undefined && !== null && !== ''`, never by truthiness; the two existing boolean/string keys keep their current rule (byte-identical behaviour). A legacy line never gains the keys. `saveQte()`'s line literal is a whitelist, so a key not carried is dropped on every save.
**Snapshot (B5):** `qteFormSnapshot()` (`index.html:17871`) already includes `passThrough`/`mkpSrc`/`belowCostReason`; it **adds `lowMarginReason`/`lowMarginMk`** so the unsaved-changes comparison of `REQ-QTE-009` sees a new justification (otherwise generation would proceed from a saved record that lacks it).
**Logging:** one `low_margin_justified` event (entity type `quote`, actor `operator`) per line per distinct (markup, reason), **after a successful persist**, summary with quote number, line number, margin % and the reason. De-dupe copies `qteBelowCostKey` exactly (compared against the line's **latest** such event, so A→B→A logs again); events are local-only and capped at 2000 — disclosed. A removed line or failed/cancelled save logs nothing.

### REQ-QTE10-005 — Where it is enforced: two release points
Draft work stays free. **(a) Saving as Sent or Accepted** and **(b) generating the customer document.** (The v1 gate (c), a soft confirm at PO conversion, is **dropped from this REQ** — heavy test impact (`qteToPoConvert()` is called synchronously by ~22 tests under a harness whose default `confirm` is `() => false`) for a soft prompt; logged as a known gap, §8.)
**(a) `vQte()`** rejects, naming each line, its margin, the floor and the minimum markup, when the saved status is `Sent` or `Accepted` **and** the line is flagged and unjustified **and** it is *entering or changed*, defined precisely (B1):
- *Stored status* is read from the persisted quote (`DB.qt` record for `EI.qt`, never from the form). **Entering** = no persisted record (new quote — including `openQte()` prefills, AI-created, RFQ-derived and Convert-derived quotes) **or** persisted status ∉ {Sent, Accepted} (a legacy blank status counts as not Sent/Accepted). **Sent↔Accepted is not entering.**
- When the editor opens an existing quote, `editQte()` captures a **transient, never-persisted map `rid → loaded effective markup` for every line, including lines that inherit the quote-level markup**, plus the loaded `passThrough` state (the `markupLoaded` precedent only captured explicit negatives, `index.html:16301`; this REQ needs the general capture). It is cleared on every close of `#ov-qt`.
- A line is **changed** when its `rid` is absent from the map (new line), its effective markup differs from the loaded value (`qteR6` compare — so moving the quote-level markup changes every inheriting line), or its `passThrough` differs. **An unchanged line on an already Sent/Accepted quote is grandfathered.** Entering status makes every flagged unjustified line count regardless.
- Disclosed: if Cloud Data refreshes the quote while the editor is open, the persisted status may differ from what the operator saw; the guard uses the persisted record at save time.
`Draft`, `Declined` and `Expired` saves are never blocked.
**(b) `qteCustWarnings()`** (`index.html:17729`): a flagged unjustified line is a **`block`**-level warning; a justified one is a non-blocking **`warn`** showing the reason (via `san()`, never printed on the document). This **replaces** the `nm:<i>`/`bc:<i>` `ack` keys of `REQ-QTE-007`. It applies to **every** quote, legacy included (a legacy zero-margin quote is now blocked, not tick-acknowledged, until opened, justified and saved, or flagged pass-through — a disclosed behaviour change). `qteCustGenerate()` re-checks blocks itself (`index.html:17853-17854`). Gate (b) **strictly precedes** the "Mark as Sent?" confirm of `REQ-QTE-009`.
**`qteMarkSent()` is not itself guarded.** It is a status-only write reachable only from `qteCustGenerate()` after its block check; that single dependency is **pinned by a mutation test** (§4 AC-13), not left implicit.
**Paths that can still release an unjustified flagged quote (B7, disclosed, not closed):** a Sheets pull changing `status` (`FIELD_MAPS.qt`), a backup restore, an older cached client, legacy Sent/Accepted quotes never reopened, and PO conversion (ungated). A typed reason is also not an approval (`REQ-RBAC-001`).

### REQ-QTE10-006 — Pass-through exemption, precisely
Pass-through exempts a line from **non-negative** flagged states (positive sub-floor, zero margin, zero cost/price). It does **not** exempt below-cost (`m < 0`): that keeps `REQ-QTE-007` AC-3 / its `bc:0,bc:1` test (`tests/run.js:18277`), and still needs a valid `belowCostReason`. Ticking Pass-through sets markup 0 and disables the field (`REQ-QTE-007`), so in practice below-cost pass-through arises only from stored data. Pass-through is not a justification and needs no reason.

### REQ-QTE10-007 — Existing quotes unchanged in price
No migration, no backfill, no price changes: `cQte()` and `qteCustomerModel()` byte-identical on existing quotes (pinned literals from the unmodified app, synthetic fixtures). Differences an existing quote can show: the badge, and the gate behaviour above.

### REQ-QTE10-008 — A shared margin helper
`qteLineMargin()`, `qteMinMargin()` and `qteLineGuardState()` take plain inputs so `REQ-RPT-004` and the later dashboard/AI margin fix adopt the same definition. Those consumers are out of scope.

### REQ-QTE10-009 — Built so per-user permissions (v3.0) are a swap
The decision "is this line flagged and justified?" lives in `qteLineGuardState(l, quoteMarkup)` returning `{state, margin, floor, minMarkup}`; the justification record names *what and why*; the actor is today the literal `'operator'`. `REQ-RBAC-001` will wrap that function and `qteAskJustify()`; the UI is untouched.

### REQ-QTE10-010 — Documentation, hidden scope and tests
Hidden scope stated: `qteFormSnapshot()`, `rCfg()`/restore, `calcQte()` badge update, the `qt-mkp-disp` strip, `qlPassThrough()` clearing, `editQte()` capture. Documentation: `AI_SYSTEM_PROMPT` (floor, badge, two gates, pass-through rules, below-cost vs low-margin reasons; **no apostrophes**), `docs/user-guide.md` (Quotes, Settings), Settings help text, in-app changelog, three version strings, `docs/version-history.md`, `docs/known-gaps.md`, tracker, Notion, `CLAUDE.md`, `STACKD_CONTEXT.md`.

---

## 3. Explicitly out of scope
Per-supplier/category/buyer floors; approvals/roles (`REQ-RBAC-001`); any gate at PO conversion; gating Draft/Declined/Expired; a quote-level floor; invoice margin guards; dashboard tile, AI `get_kpis` and the item report (separate REQs); changing any price; editing a stored justification (re-justify instead).

## 4. Acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | No `AS.minMarginPct`; or stored `NaN`, `'x'`, `-1`, `100`, `150`, `null` | `qteMinMargin()` | 10 in every case; `12` and `0` returned as stored |
| AC-1b | Settings `12`/`0`/`''`/`abc`/`-1`/`100` | Save | `12`,`0` persist; others abort the **whole** save with a message, nothing else saved; first-ever Settings save persists 10; restore of a backup lacking or corrupting the key resolves to 10 |
| AC-2 | Markup 15 | Margin | 13.043% |
| AC-2b | Floor 10; markup 11.12 / 11.11 / 11.1111 | Guard | 11.12 → OK; 11.11 (9.9991%) → flagged; 11.1111 → OK within tolerance; message and tooltip quote **11.12%** |
| AC-2c | Floor 0 | Markup 0, −5, 1 | 0 and −5 flagged; 1 not |
| AC-2d | Markup −100, −150 | Guard | Flagged (not NaN/negative-division artefact), no exception |
| AC-2e | Landed cost 0, markup 0 / 30 | Guard | Flagged (needs reason or pass-through); `nc:` ack still present |
| AC-3 | Pass-through line, markup 0 / 5 | Guard | Exempt; no reason needed. Pass-through with `m < 0` → still needs `belowCostReason` (REQ-007 test T-3 preserved) |
| AC-4 | Editor open | Operator types markup | Badge and Margin figure update in place, no re-render, no dialog |
| AC-5 | Reason 9 / 10 / 200 / 201 trimmed chars | Justify | 9, 201 rejected in the dialog; 10, 200 stored with `lowMarginReason` and `lowMarginMk` |
| AC-5b | Justified at markup 0 (`lowMarginMk === 0`) and at −5 | Save, reload | Keys persist (**0 and negatives survive the carry**); still justified; mutation: truthy carry fails |
| AC-5c | Reason present, `lowMarginMk` absent | Guard | Unjustified |
| AC-5d | Justified, markup then changed still sub-floor | Guard | Unjustified; changed ≥ floor → inert, not deleted |
| AC-5e | `m < 0` with only `lowMarginReason`; `m < 0` with valid `belowCostReason`; `m = 5` with only `belowCostReason` | Guard | Unjustified; justified; unjustified |
| AC-5f | Justified line; tick Pass-through; untick | Keys | Cleared on tick; line re-flagged on untick; Unlink keeps keys; Refresh keeps keys |
| AC-6 | Draft, unjustified flagged line | Save as Draft / Declined / Expired | Saves |
| AC-6b | Same | Save as Sent/Accepted (new quote; Draft→Sent) | Rejected naming line, margin, floor, minimum markup; justify → saves |
| AC-6c | Already-Accepted quote, line unchanged, unjustified flagged | Re-save as Accepted; Accepted→Sent | Saves (grandfathered); edit that line's markup (still flagged) → rejected; add a new flagged line → rejected |
| AC-6d | Already-Accepted quote, line **inheriting** quote markup; operator moves quote-level Markup % | Re-save | Inheriting lines treated as changed → rejected if flagged |
| AC-6e | Legacy quote with blank status; AI/Convert/RFQ-created quote | Save as Sent | Treated as entering |
| AC-7 | Unjustified flagged line | Customer-document dialog | `block`; Generate disabled and re-checked at generate; a pass-through-only low line does not block; legacy zero-margin quote blocks; no `nm:`/`bc:` keys remain; `nc:` ack remains |
| AC-7b | Justified flagged line | Dialog | Non-blocking `warn` with reason; reason absent from generated HTML (sentinel) |
| AC-7c | Block present | `qteCustGenerate()` with button forced enabled | Refuses; **`qteMarkSent()` never reached** (mutation: remove the re-check fails exactly this) |
| AC-8 | Unsaved justification typed in editor | Generate | `qteFormSnapshot()` differs → unsaved-changes path |
| AC-9 | Re-save after justification | Events | One `low_margin_justified`; failed save / removed line logs none; new reason logs a new one; A→B→A logs again |
| AC-10 | Legacy line saved | `saveQte()` output | No new keys on legacy lines |
| AC-11 | Pinned legacy fixtures | `cQte()`, `qteCustomerModel()` | Equal to literals from unmodified app |
| AC-12 | Reason `<img onerror=…>` | Badge tooltip, dialog, warning, event | Rendered as text |
| AC-13 | Mutations: floor ignored; rounding added to compare; pass-through exempts below-cost; each gate removed; grandfathering removed; inheriting-line capture removed; reason-binding removed; min-length removed; truthy carry; snapshot keys removed; event de-dupe removed; `qteMarkSent` block re-check removed | Suite | Each fails exactly its predicted tests |

## 5. Tests that must be retargeted deliberately
The `nm:`/`bc:`/`nc:` tests at `tests/run.js` ~18265–18322 (T-1…T-6c; T-3 pins `bc:0,bc:1` for a flagged negative; T-5b/5c pin `nc:0`+`nm:0` for cost 0 + markup 0) are replaced in place and enumerated in the SPEC with old→new expectations. Follow QTE-004…009 conventions: `qtMirror()` before anything that syncs; `testAsync` placed after every older sync test; `qteAskJustify()` the one replaced function; reset every new mock input in the shared setup helper; synthetic fixtures only (public repo). Real-browser Playwright check on a scratch copy with only the login overlay removed (never guess the password).

## 6. GDPR and FPM-domain flags
**GDPR: LOW.** `lowMarginReason` (≤200 chars) is stored in the quote's `lines` jsonb (sent to Supabase when Cloud Data is configured) and echoed into `DB.events` (local-only). The dialog warns against personal data; never printed on a document or sent to a webhook. **FPM: YES.** No price changes; adds friction before a thin line is released. Does **not**: stop a meaningless 10-character reason, gate Draft saves, or protect quotes released by the paths in §2.5.

## 7. Decisions recorded
Operator (2026-12-19): 10% floor; guard first, then the item report; pass-through exempt; zero/low margin needs justification not a tick; per-user overrides a separate v3.0 REQ. Author defaults, open to change: gates at Sent/Accepted saves and document generation; grandfathering of unchanged lines; 10-character minimum; margin on price off the existing landed-cost markup. **Still to confirm with the operator: that unchanged lines on an already-Sent/Accepted quote are grandfathered at the save gate.**

## 8. Tracker updates on completion
Known gaps: `QTE-GAP-009` partly superseded (gate also at Sent/Accepted save); new: a typed reason is not an approval; no gate at PO conversion; floor is global; legacy Accepted quotes caught only at document generation; the §2.5 bypass paths. Requirements tracker, Notion rows.

## 9. Self-review (author — NOT independent)
Verified on `main`: `index.html:17040` (truthy carry), `:16301` (negatives-only `markupLoaded`), `:17853-17854`, `:17729`, `:17871`, `:14947`, `:15405`, `tests/run.js:136`, `:18277`, `:18299`. `vQte()` never reads `DB.qt` today (this REQ adds that). **Not verified:** real-browser behaviour; exact count of tests to retarget. No independent review of v2 has run.

## 10. Round-1 resolution map
B1 §2.5 (entering/changed/grandfathering defined, loaded-map capture); B2 §2.4 (carry rule, AC-5b); B3 §2.2 (predicate from numbers, AC-2d/2e); B4 §2.4/§2.6 (which reason satisfies which case, pass-through vs below-cost); B5 §2.4 (snapshot, AC-8); B6 §2.5 (gate (c) dropped, gap logged); B7 §2.5 (bypass paths, `qteMarkSent` pinned, AC-7c); B8 §2.1 (fail-closed, abort-save, restore normalise). Advisories A1–A10: overstatement §2.3, minimum-markup display §2.2, strict compare §2.2, event key §2.4, clearing rules §2.4, editor mechanics §2.3/§2.4, legacy behaviour change §2.5, tests to retarget §5, extra ACs §4, hidden scope §2.10.
