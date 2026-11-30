# REQ-QTE-007 — Catalogue-linked quote lines take their margin from the Line Item; zero-margin guard on the customer quote

**Status:** v1 — DRAFT, not yet gated. Self-review in §9 is **not** a substitute for `requirements-gate`. Run `node scripts/check-req-citations.js docs/REQ-QTE-007-v1.md` before submission.
**Type:** Small-to-medium change to the Quote editor and customer-quote document. `index.html` and `tests/run.js` only. **No Supabase migration** (new fields ride inside the existing `lines` jsonb, as `line.markup` already does — to be confirmed by `schema-migration-reviewer` at SPEC).
**Priority:** revenue-correctness. Found live on a real customer quote (QTE-XXXX, generated 2026-11-28) whose unit prices equalled the supplier's costs exactly — no margin — and which the app let through without any warning. Outranks `REQ-AI-GAP-013` (parked).
**Builds on** `REQ/SPEC-QTE-004` (catalogue-linked quote lines, v2.9.105) and `REQ/SPEC-QTE-005` (customer quote, v2.9.106), `REQ/SPEC-QTE-006` (freight, v2.9.107).

---

## 1. Business context

### 1.1 Diagnosis (verified against `index.html`, this session)
- Linking a Line Item to a quote line copies **cost only** (`qteApplyLink()`: `l.cost = unitUSD × qty`; supplier, description, UOM, DG, CBM) and snapshots it (`lidCost`, `lidUnitUSD`…). **It never reads `li.price`.** The catalogue's selling price appears in the quote flow only as a read-only "sell ref" label in the catalogue picker.
- A quote line's sell price is `landed × (1 + markup/100)` (`qteSellTotals()`, `qteCustomerModel()`), where the effective markup is the line's own `markup` override if present, else the **single quote-level "Markup %"** (`qf-mkp`, default `15`, `qteEffectiveMargin()`). The catalogue's margin is never consulted. This was a deliberate v2.9.105 decision ("the quote sell price is a landed figure, not a catalogue price") that does not match how the operator thinks about the catalogue.
- The Line Item record stores `cost`, `price`, `cur` and history (`saveLI()`); **there is no separate markup/uplift field** — the catalogue's margin *is* the difference between `price` and `cost`.
- The customer-quote warnings (`qteCustWarnings()`) flag no cost basis, zero selling price, missing validity etc. but **nothing about a 0% margin**, so a zero-margin quote can be generated and sent.
- The quote-grid per-line "Markup" input already exists (`ql-mkp-<rid>`, `min="0"`, placeholder = the quote-level value); a blank value means "inherit the quote-level markup".

### 1.2 Operator decisions (this session, 2026-11-28) — fixed inputs to this REQ
1. **Source of margin:** the catalogue's own `price` vs `cost`.
2. **Landed vs cost:** the catalogue price must **not** override landed cost. The operator reserves the ability to add freight/duty/insurance information at the quote stage when the supplier provides it; the margin is applied **on top of landed**, as the engine does today.
3. **Missing price:** **no silent fallback** to the quote-level 15%. A catalogue item without a usable price must **error and request a value**, or the quote does not progress.
4. **Existing quotes:** stay exactly as they are.
5. **Zero-margin warning:** required in its own right, **permissible for pass-through items**.

### 1.3 Design decisions (mine, for review — change any of them)
**D1 — Formula: markup on cost, applied on landed.** `markup% = (price − cost) / cost × 100`, both in the Line Item's own currency (`li.cur`), so **no FX rate is needed to derive it** and a currency difference cannot distort it. It is applied to landed cost exactly as the engine already does. This is *markup on cost*, **not** the "margin on price" `liMgn()` shows on the Line Items tab (cost 3.00 / price 4.00 = 33.33% markup = 25.0% margin). The two numbers differ; the editor must say which it is showing. Derived value is stored at **4 dp** so that, when landed equals cost, the quote's unit price reproduces the catalogue price rather than a rounding of it; the grid displays 2 dp.
**D2 — No engine change.** `qteEffectiveMargin()` already prefers `line.markup` over the quote-level value, so the catalogue-derived markup is simply written into `line.markup` at link time with a provenance marker. `cQte()`, `qteSellTotals()` and the customer model need no change for pricing.
**D3 — Provenance marker `mkpSrc` (`'catalogue'|'prompt'|'manual'|'passthrough'`).** Its absence identifies a **legacy / manually-entered** line, which keeps today's behaviour exactly (blank Mkp = inherit quote-level). This is how decision 4 (existing quotes unchanged) is made structural rather than a promise: nothing is retro-fitted.
**D4 — "Gate the link AND backstop the save"**, the repo's established shape (`INV-GAP-006`, `LI-002`): a link-time prompt is the primary gate; a save-time check is the enforcement point, because an operator can blank a line's Mkp field directly in the grid after linking.
**D5 — Pass-through is a new per-quote-line flag**, `passThrough` (boolean, additive, in `lines` jsonb). Quote lines have no pass-through concept today (invoice lines do: `lineType==='pass-through'`). A pass-through line is priced at landed with **zero markup**, needs no catalogue price, and is exempt from the zero-margin warning.

---

## 2. Requirements

### REQ-QTE7-001 — Derive the line markup from the catalogue at link time
`qteAddFromCatalogue(ids)` and `qteLinkExisting(rid, liId)` (via `qteApplyLink()`), on a Line Item with **`cost > 0` and `price ≥ cost`** (so a non-negative derived markup), set the line's `markup` to `(price − cost)/cost × 100` (D1), set `mkpSrc: 'catalogue'`, and snapshot `lidPrice` (the catalogue price at link time, in `li.cur`) alongside the existing snapshot. A typed line override still wins afterwards (REQ-QTE7-003). `Refresh` (`qteRefreshLine`, snapshot-only) re-derives it (REQ-QTE7-005).

### REQ-QTE7-002 — Landed cost is never overridden by the catalogue price
The derived markup is applied to **landed** (cost + freight + duty + insurance per the quote's existing freight treatment), not to cost alone. Consequence, stated so it is not a surprise: with no freight, duty or overhead entered, the sell price is the catalogue price **only when landed equals cost**; with the default insurance rate folded into landed (`QR.insRate`, 0.5%) the unit price will be catalogue price × ~1.005, and any freight/duty/CBM the operator adds at the quote stage raises it further. Nothing here changes how freight, duty or insurance are entered.

### REQ-QTE7-003 — Operator override and provenance
Typing in the line's Mkp field sets `mkpSrc: 'manual'` (real `oninput` only, never the programmatic derivation — same discipline as `costManual`/`cbmManual`). A manual markup survives `Refresh` unless the operator confirms replacing it, mirroring the existing "You overrode this line's cost" confirm.

### REQ-QTE7-004 — Missing or unusable catalogue price: error and request a value
If the Line Item has **no price, a price of 0, no cost, a cost of 0, or `price < cost`** (derived markup would be undefined or negative), linking must **not** silently fall back to the quote-level markup. Instead:
- a blocking prompt (same family as `qteAskRate()`, the one function tests replace) names the item and the reason and asks for a **markup % for this line**; entering a valid value sets `markup`, `mkpSrc:'prompt'`; **or** the operator may choose **Mark as pass-through** (D5) ; **or** Cancel, in which case **the line is not added/linked** and the existing "Skipped" toast lists it (consistent with the existing no-rate behaviour);
- a batch add prompts once per affected item, never more than once per item.
A valid prompted markup is `≥ 0` and within the grid's existing `max="500"` bound (a derived markup above 500 is treated as unusable for the same reason and prompts).

### REQ-QTE7-005 — Catalogue drift and Refresh
A linked line whose catalogue `price` or `cost` has changed since link (compared in the catalogue's own currency by `liHistMilli()`, never in USD — the existing drift rule) shows the existing drift notice, extended to price. `Refresh` re-derives `markup` from the current catalogue values (subject to REQ-QTE7-003's confirm and REQ-QTE7-004's prompt for an unusable price) and refreshes `lidPrice`. **Minimum viable for v1:** snapshot + drift notice + Refresh; no automatic update ever.

### REQ-QTE7-006 — Save-time backstop (the enforcement point)
In the quote's validation path (`saveQte()`'s existing validation), a line with `mkpSrc` set (i.e. linked/entered under this feature) whose Mkp field is **blank or invalid** is an error — "Enter a markup % for line N, or mark it as pass-through" — and the quote is not saved. Legacy lines (no `mkpSrc`) and plain manual lines keep today's blank-means-inherit behaviour. Pass-through lines are exempt.

### REQ-QTE7-007 — Pass-through flag
A per-line **Pass-through** control on the quote grid. Ticking it sets `passThrough: true`, `markup: 0`, `mkpSrc:'passthrough'`, and disables the Mkp field; unticking clears the flag and returns the line to REQ-QTE7-004/006 handling. Pass-through lines are priced at landed with zero markup, need no catalogue price, and are exempt from REQ-QTE7-004/006 and REQ-QTE7-008. The flag appears in the internal costing sheet and the editor; **it never appears on the customer-facing document** (the existing sentinel test T-2 must still pass — a pass-through line prints like any other line).

### REQ-QTE7-008 — Zero-margin guard on the customer quote
`qteCustWarnings()` gains a per-line **acknowledge-level** warning (`lvl:'ack'`, the same mechanism the freight warnings use, so Generate is blocked until the operator ticks it) for every row whose **effective markup ≤ 0** (`qteEffectiveMargin()`), **except** `passThrough` lines. It applies to **all** quotes, legacy included — this is how a QTE-XXXX-shaped quote is caught — and names the line. It does not change any price. A threshold for "low but positive" margin is **out of scope**.

### REQ-QTE7-009 — Existing quotes unchanged
No migration, backfill or recomputation. A quote saved before this version, and any line without `mkpSrc`, produces **byte-identical** `cQte()` / `qteCustomerModel()` output (asserted by test on a fixed legacy fixture). Only REQ-QTE7-008's warning is new for them.

### REQ-QTE7-010 — Persistence and Cloud Data
New per-line fields — `mkpSrc`, `lidPrice`, `passThrough` — are plain additive keys on `line` objects inside the existing `lines` jsonb, persisted and round-tripped exactly like `line.markup`/`line.insRate` (`saveQte()`, `persistQteChange()`, `migrateQteToSupabase()`, `refreshQteFromSupabase()` carry `lines` opaquely). **Key-absent must stay key-absent** (the `!= null` rule in `CLAUDE.md`): a legacy line must not gain `mkpSrc`/`passThrough` keys on a Cloud round trip. `QTE_LINK_KEYS` (`index.html:15271`) must include `lidPrice` so `Unlink` clears it; `Unlink` must **also** clear `mkpSrc` only if it is `'catalogue'` (a `'manual'`/`'prompt'`/`'passthrough'` choice survives unlinking — the operator's explicit value is not discarded), leaving `markup` unchanged.

### REQ-QTE7-011 — Documentation
`AI_SYSTEM_PROMPT` (linking now brings the catalogue markup; what happens with no price; pass-through; the zero-margin acknowledgement; markup-on-cost vs the Line Items tab's margin-on-price), `docs/user-guide.md`, `docs/known-gaps.md`, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md` backlog, changelog — per the standing checklist.

---

## 3. Explicitly out of scope
Changing the quote-level default markup (15) or its semantics for manual lines; any recomputation of existing quotes; a Line-Item-level pass-through flag or per-item default markup; "low margin" thresholds; margin-on-price display in the quote editor; auto-applying catalogue price changes to existing quotes; the AI `create_quote` action (it opens the normal form and is unaffected; it has no markup field and keeps the quote-level default); Sheets-sync field mapping for the new line keys (logged as a gap if `FIELD_MAPS.qt` does not carry `lines` — to be checked at SPEC, as `QTE-GAP-008` shows this class of gap already exists).

---

## 4. Acceptance criteria (to be sharpened at SPEC)

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | Line Item cost 3.00, price 4.00, cur USD | Link to a quote | `markup` = 33.3333 (4 dp), `mkpSrc:'catalogue'`, `lidPrice` 4.00; grid shows 33.33 |
| AC-2 | AC-1 line, no freight/duty, freight treatment that leaves landed == cost, `QR.insRate`=0 | `cQte()` | Unit sell = 4.00 (within rounding) |
| AC-3 | AC-1 line, default insurance, freight/duty entered | `cQte()` | Markup applied on **landed**; sell ≠ catalogue price; engine unchanged |
| AC-4 | Catalogue item in GBP, quote in USD | Link | Markup identical to the same item in USD (currency-neutral); only `cost` is FX-converted |
| AC-5 | Item price blank / 0 / cost 0 / price < cost | Link | Prompt appears; **no silent 15%**; Cancel → line not added + toast; valid value → `mkpSrc:'prompt'`; "pass-through" → AC-9 |
| AC-5b | Batch of 3 items, 2 unusable | Link | Exactly one prompt per unusable item |
| AC-6 | Linked line, operator types a Mkp value | Typed | `mkpSrc:'manual'`; programmatic derivation never sets it |
| AC-7 | Manual line, then Refresh | Refresh | Confirm shown before replacing; decline keeps value |
| AC-8 | Catalogue price changed after link | Re-open quote | Drift notice mentions price; no automatic change; Refresh re-derives |
| AC-9 | Pass-through ticked | Any | `markup` 0, `passThrough` true, Mkp disabled, no prompt, no zero-margin warning, **not shown on the customer document** (T-2 passes) |
| AC-10 | Line with `mkpSrc` set and blank/invalid Mkp | `saveQte()` | Error naming the line; quote not saved |
| AC-10b | Legacy line (no `mkpSrc`) with blank Mkp | `saveQte()` | Saves as today; inherits quote-level |
| AC-11 | Any non-pass-through row with effective markup ≤ 0 | `qteCustWarnings()` | `ack` warning naming the line; Generate blocked until acknowledged |
| AC-11b | Pass-through row with markup 0 | `qteCustWarnings()` | No zero-margin warning |
| AC-11c | A QTE-XXXX-shaped legacy quote (markup 0, all lines) | Generate customer quote | Warning appears; **price unchanged** |
| AC-12 | Fixed legacy quote fixture | Before/after this change | `cQte()` and `qteCustomerModel()` output byte-identical |
| AC-13 | Legacy line round-trips through Cloud refresh | Mapping | `'mkpSrc' in line === false`, `'passThrough' in line === false` (assert the negative) |
| AC-14 | Unlink a `'catalogue'` line | Unlink | `lid*`/`lidPrice` cleared, `markup` kept, `mkpSrc` removed; a `'manual'` line keeps `mkpSrc` |
| AC-15 | Mutations: derivation reverted; `vInv`-style save backstop removed; ack warning removed; pass-through exemption removed; `lidPrice` dropped from `QTE_LINK_KEYS`; legacy fallback altered | Suite | Each fails exactly its predicted test(s) |

---

## 5. Testing approach
Reuse the QTE-004/005/006 harness conventions in `tests/run.js` (`qtMirror()` before anything that calls `syncQLFromDOM()`; mock inputs are never populated from `cQL`; `testAsync` for async tests; `qteAskRate()` is the one function tests replace — the new markup prompt follows the same pattern). Per `CLAUDE.md`, any new `mockElements` field a test sets (the pass-through checkbox, `ql-mkp-*`) must be reset in the shared quote setup helper (`saveQteSetup()`) or cleaned up in the test. The `fmtN(` call-count guard in `tests/run.js` must be re-checked if new money formatting is added. **A real-browser Playwright check** of the editor (link → markup shown → override → pass-through → customer-quote warning) is a build-gate item, since the mock DOM cannot show disabled-input or prompt behaviour faithfully.

---

## 6. Gate process
requirements-gate → SPEC → spec-gate → build-gate, each confirmatory until a clean PASS; `schema-migration-reviewer` to confirm no schema change; `security-gate` before release (prompt text goes through `san()`).

---

## 7. Tracker / known-gaps updates on completion
New REQ row in `docs/requirements-tracker.md` and the Notion tracker (aggregate wording only). New gaps to log when real: **(a)** the catalogue stores `price` and `cost` only — a per-item default markup or pass-through flag does not exist; **(b)** a catalogue price change never updates an existing quote (drift notice only); **(c)** `QTE-GAP-008`-class Sheets-sync exposure for the new line keys if `lines` is not mapped; **(d)** insurance folded into landed means a no-freight line prices ~0.5% above the catalogue price unless the operator sets the insurance override — disclosed behaviour, not a defect.

---

## 8. GDPR and FPM-domain flags
**GDPR:** none — commercial margin data on an existing record; no new external flow. **FPM domain: YES, direct revenue impact.** Failure modes this REQ addresses: a quote priced at cost (found live); a silent fallback to a markup the operator never chose; a loss-making or zero-margin quote reaching a buyer with no warning. Failure modes it introduces or does not prevent: a catalogue with a wrong `price` now silently drives quote prices (previously the quote-level 15% masked it — **garbage-in is now more visible, not less**); the markup is derived at link time and can go stale (REQ-QTE7-005 surfaces, never auto-corrects); a derived markup is *markup on cost*, not margin on price, and the operator may misread it (D1 — the editor must label it).

---

## 9. Self-review (author — NOT independent)
Verified against live code this session: `qteApplyLink()` copies cost only; `qteEffectiveMargin()` prefers `line.markup`; `qteSellTotals()`/`qteCustomerModel()` use `landed × (1+m/100)`; `qf-mkp` defaults to 15; the Line Item form (`lf-c`, `lf-p`, `lf-cur`, …) and `saveLI()` hold `cost`/`price` only; `ql-mkp-<rid>` exists with `min="0"`; quote lines have no pass-through concept; `qteCustWarnings()` has no margin check; `QTE_LINK_KEYS` at `:15271`.

**Not verified / weaknesses I know of:**
1. **I could not see QTE-XXXX's stored record**, so *why* it had 0% markup is unproven (candidates: quote-level Markup % set to 0; per-line overrides of 0; or a freight treatment that leaves landed equal to cost). The REQ fixes the product gap and adds the guard regardless of which it was.
2. Whether the new `lines` keys are carried by `FIELD_MAPS.qt` / the Sheets sync (§3, §7c) — not checked.
3. The 500 cap on the Mkp input vs a high derived markup — handled as "unusable → prompt", not tested against real catalogue data.
4. D1–D5 are my design choices; the operator's decisions are §1.2 only.
5. No independent review has run. Treat every claim above as unreviewed.
