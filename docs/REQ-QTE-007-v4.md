# REQ-QTE-007 — Quote pricing safety net: zero-margin guard, pass-through flag, blank-markup block, insurance default of zero on new quotes

**Status:** v4 — DRAFT, resubmitted after `requirements-gate` round 2 (v3: **CONDITIONAL PASS**, 0 blocking, 10 advisory — all addressed in §10). Needs one confirmatory round. **Scope was reduced in v3** after round 1 (v2: **FAIL**, 7 blocking B1–B7 + 11 advisory). The catalogue-derived markup, the below-cost override and the catalogue-drift work (B1, B2, B3, B5, B6 and most of B4) moved to **`docs/REQ-QTE-008-v1.md`**; this REQ keeps only the self-contained safety net that would have caught the QTE-0003 incident, so it can ship first. Run `node scripts/check-req-citations.js docs/REQ-QTE-007-v4.md` before resubmission.
**Type:** Small additive change to the Quote editor and the customer-quote warnings. `index.html` and `tests/run.js` only. No Supabase migration (new per-line keys ride inside the existing `lines` jsonb).
**Priority:** revenue-correctness. Found live on a real customer quote (QTE-0003, 2026-11-28) whose unit prices equalled the supplier's costs exactly, and which the app let through with no warning.
**Builds on** `REQ/SPEC-QTE-003` (insurance override), `QTE-005` (customer quote), `QTE-006` (freight).

---

## 1. Business context

### 1.1 Diagnosis (verified against `index.html`, this session)
- **No warning for a 0% margin.** `qteCustWarnings()` (`index.html:16394`) flags missing cost, zero selling price, missing validity, freight etc. — nothing about margin, so a quote priced at cost can be generated and sent.
- **A blank quote-level "Markup %" silently saves as 0.** `saveQte()` does `var markup = +G('qf-mkp').value||0;` (`index.html:15729`), so clearing the field stores `markup: 0`, and every line that inherits it sells at landed with no margin. **This is a credible cause of QTE-0003's zero margin; I could not see the stored quote, so it is unproven.**
- **Insurance defaults to 0.5%, resolved live.** `QR_DEFAULTS.insRate` is `0.005` (`index.html:4722`); `cQteLine()` inherits it for any quote with no override (`index.html:15049`), and `saveQte()` stores `qt.insRate` only when the override field is non-blank (`index.html:15782`).
- **"Pass-through" exists only as an unflagged convention.** An explicit per-line `markup: 0` is already used for it (the test suite labels such a line "pass-through", `tests/run.js:1136`; `qteEffectiveMargin()` preserves an explicit 0). Nothing marks the intent, so nothing can distinguish a deliberate pass-through from an accident.

### 1.2 Operator decisions (2026-11-28) — fixed inputs
1. A **zero-margin warning** is required, **permissible for pass-through items**.
2. **Insurance must be optional and default to zero** ("an original estimate").
3. **Existing quotes stay exactly as they are.**

### 1.3 Design decisions
**D1 — Insurance default of zero applies to NEW quotes only, by prefilling the existing quote-level "Insurance % Override" (`qf-insRate`) with `0`.** Changing `QR.insRate` or `QR_DEFAULTS.insRate` would silently reprice **every** existing quote that inherits it, violating decision 3. The reviewer confirmed this approach leaves legacy quotes byte-identical: the prefill is on the new-quote path only (`openQte()`, `index.html:15157`); `editQte()` loads a legacy quote's field blank (`index.html:15192`); `saveQte()` persists `insRate` only when non-blank; a stored `insRate: 0` survives Cloud round trips (the writers use `!= null`).
**D2 — A pass-through flag, not a convention.** A per-quote-line boolean `passThrough`, additive.
**D3 — This REQ does not derive markup from the catalogue** (that is `REQ-QTE-008`); it only makes the existing markup model safe.

---

## 2. Requirements

### REQ-QTE7-001 — Zero-margin and below-cost acknowledgement on the customer quote
`qteCustWarnings()` gains per-line **acknowledge-level** warnings (`lvl:'ack'`, the mechanism the freight warnings use; `qteCustGenerate()` re-enforces acks at generate time, `index.html:16476`): **(i)** every row whose **effective markup is exactly 0** and which is not `passThrough` — "Line N has no margin — tick Pass-through on the line if this is intentional"; **(ii)** every row whose effective markup is **< 0** — "Line N is priced BELOW cost". Computed in `qteCustWarnings()` from the row's line and the quote markup via `qteEffectiveMargin()`, **using the identical coercion `qteCustomerModel()` uses for the quote markup (`+q.markup||0`, `index.html:16328`)** so the warning and the printed price cannot diverge; the new `ack` keys are **`nm:<row index>`** and **`bc:<row index>`** (verified not to collide with the existing `sup:`, `sku:`, `bd:`, `nc:`, `zp:`, `frzero`, `frest`, `frexc`, `val`, `past`, `dt`, `st` keys; index-keyed ticks are safe because the dialog is built from a saved record and stale ticks are pruned); there is one checkbox per line (no "acknowledge all"); a line with cost 0 and markup 0 shows both the existing `nc:` and the new `nm:` warning; **`qteCustomerModel()` gains no new field** (so its pre-existing output stays byte-identical, REQ-QTE7-005). The warnings never change a price. They apply to **all** quotes including legacy ones — that is how a QTE-0003-shaped quote is caught. **Disclosed consequence:** a legacy quote containing a *deliberate* explicit-0 line (the unflagged pass-through convention) will show the warning on every generation until that line is flagged pass-through. **Scope limit stated plainly:** the warning fires only when a customer document is generated; a quote can still be marked Accepted, versioned or converted to a Purchase Order without ever generating one, and a negative quote-level markup or legacy negative line has no gate other than this acknowledgement.

### REQ-QTE7-002 — Pass-through flag on quote lines
A per-line **Pass-through** checkbox in the quote grid. **Ticking** sets `passThrough: true` and sets the line's Mkp to `0` (explicit zero, input disabled); **unticking** removes `passThrough` and **clears** the Mkp input (blank, so the line inherits the quote-level markup again — the legacy meaning of blank). A pass-through line is exempt from REQ-QTE7-001(i) only (a negative markup on a flagged line still triggers (ii)). Requirements around it:
- **State ownership and rendering (resolves review 5):** the flag lives in **line state (`cQL`)**, written by the checkbox's own `onchange` handler — the same way `costManual`/`cbmManual` live in state and are not read from the DOM — and `saveQte()` and `qteFormSnapshot()` read `l.passThrough` from `cQL`, **not** through `qlFld()` (the mock DOM has no `.type`, so a checkbox read via `qlFld` behaves differently in tests). `rQLT()` must re-render a persisted flag as **checked, Mkp `0`, disabled** on every render and on reopen, and a later `syncQLFromDOM()` (`index.html:15295-15303`, which rewrites `l.markup` from the DOM on every sync and deletes it when blank) must not clobber it: for a flagged line the forced `0` is what the DOM holds. **Untick order matters:** the handler calls `syncQLFromDOM()` **first**, then deletes `l.passThrough` and `l.markup`, then re-renders — otherwise the still-`0` DOM value would be read back as an explicit 0. **Placement:** the control sits **inside the existing Mkp cell** (no new column), because the grid is a fixed 15 columns with a `colspan="15"` history row and `min-width:1080px` (`index.html:15507`, `:15544`); no colspan change is needed.
- **Flag vs pricing invariant (resolves review 7):** the flag **does not change pricing**; pricing always comes from the line's effective markup. Ticking merely sets Mkp to `0`. A flagged line whose stored markup is somehow non-zero or blank (Cloud/import/a future path) prices at that effective markup, and the REQ-QTE7-001 exemption applies **only when the effective markup is exactly 0** (a flagged line with a negative markup still triggers (ii)).
- **Untick loses the prior markup (disclosed, resolves review 6):** ticking overwrites the line's Mkp and unticking blanks it, so a line that had a typed override (say 20%) or an explicit legacy 0 **reverts to the quote-level markup** and its price changes. This is stated behaviour, logged as gap (h) (§7).
- **Persistence:** the line literal in `saveQte()` (`index.html:15705-15720`) copies only whitelisted fields plus `QTE_LINK_KEYS` and `sourceOrd*`, so a new key is **silently dropped on every save** unless explicitly carried. Add a second carry list, `QTE_MKP_KEYS` (initially `['passThrough']`; `REQ-QTE-008` extends it), written **conditionally** — the key is emitted only when true, never as `false`/`undefined`. It must **not** be added to `QTE_LINK_KEYS`, because `qteUnlink()` deletes every key in that list (`index.html:15453`) and a pass-through choice must survive unlinking.
- **Unsaved-changes snapshot:** `qteFormSnapshot()` (`index.html:16488`) must include `passThrough` so toggling it marks the form dirty and the Customer-quote button prompts to save first.
- **Customer document:** the flag never appears on the customer-facing document; a pass-through line prints like any other line (the existing sentinel test T-2 must still pass). It is shown in the editor and the internal costing sheet.
- **Promotion queue:** a pass-through line is **never** queued as a catalogue candidate by `saveQte()`'s Quote-acceptance promotion block (its three push sites are `index.html:15867`, `:15886`, `:15898`, all inside the single per-line loop of the Accepted-transition block at `index.html:15851`, so **one early skip at the top of that loop for a flagged line covers all three** — including the linked-`'update'` site that uses `sellPByRid` as `suggestedPrice`) — it is a cost passed through, not a product to catalogue. Convert-to-PO (`qteToPoConvert()`, `index.html:16229`) reads cost only and is unaffected.

### REQ-QTE7-003 — A blank quote-level Markup % is an error
`saveQte()`'s validation rejects a blank or non-numeric `qf-mkp` with "Enter a markup %, or 0 if you intend none", instead of silently storing 0. An explicit `0` is allowed. Only blank/non-numeric is newly rejected; **range enforcement is out of scope** (the input's `min`/`max` attributes remain advisory exactly as today). **Restated (review 4):** an existing quote normally carries a stored markup and re-saves unaffected, but `editQte()` loads `String(q.markup)` whenever the key is defined (`index.html:15188`), so a quote whose markup is `null` — a Cloud row mapped as `markup: row.markup`, or a Sheets-pulled quote (`FIELD_MAPS.qt` maps `markup`) — can load as blank or the string `'null'`; re-saving *that* quote is now blocked until a value is entered, which is the intended behaviour. In a real browser a number input yields `''` for non-numeric text, so "blank or non-numeric" is one case; the separate non-numeric test is mock-only. The AI `create_quote`, `openConvertToQuote` and `ordConvertToQuote` paths are not blocked (`openQte()` always sets `'15'`, `index.html:15153`).

### REQ-QTE7-004 — Insurance is optional and defaults to zero on new quotes
Per D1: `openQte()` prefills `qf-insRate` with `0` on the new-quote path. This covers **every** caller of `openQte()`: the New Quote button, the AI `create_quote` action (`index.html:13326`) and `openConvertToQuote` (`index.html:16219`, which `ordConvertToQuote` also reaches). The operator may enter any rate at quote level, or per line via "Ins %". **Clearing the field means "inherit the global rate" (today's meaning, unchanged)**, and the placeholder keeps showing that global rate — so an operator who wants zero must leave `0` in the field, not blank it; the user guide must say so. `editQte()` must not touch an existing quote's field. `QR.insRate`, `QR_DEFAULTS.insRate` and the Settings field are **not** modified. `rfqLandedGBP()` (the Order Request RFQ-comparison landed estimate) omits the argument by design and **keeps** the global rate (gap (e), §7).

### REQ-QTE7-005 — Existing quotes unchanged
No migration, backfill or recomputation. A quote saved before this version produces **identical** `cQte()` and `qteCustomerModel()` output over all pre-existing fields, asserted against **hard-coded golden values** (a test cannot run "before and after"; it pins expected numbers). The only changes a legacy quote can observe are REQ-QTE7-001's new warning and REQ-QTE7-003's validation on a blank markup field.

### REQ-QTE7-006 — Persistence and Cloud Data
`passThrough` is an additive key on `line` objects in the `lines` jsonb. The reviewer confirmed all four Cloud row builders carry `lines` opaquely (save, `persistQteChange`, migrate, refresh), so no column or builder change is needed; `FIELD_MAPS.qt` maps neither `lines` nor `insRate`, so there is no Sheets exposure. **The real key-absence risk is in `saveQte()`'s own carry code**, not in Cloud: a legacy line must **not** gain `passThrough: false`/`undefined` after a save, asserted on `saveQte()`'s output (not on a Cloud round trip, which cannot add keys).

### REQ-QTE7-007 — Documentation
`AI_SYSTEM_PROMPT` (zero-margin/below-cost acknowledgement; the Pass-through checkbox; blank markup is an error; new quotes default insurance to 0 and clearing the field inherits the global rate), `docs/user-guide.md`, `docs/known-gaps.md`, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md` backlog, changelog — per the standing checklist.

---

## 3. Explicitly out of scope
Deriving markup from the catalogue, the below-cost override, catalogue drift/Refresh extensions, and the `mkpSrc` model — all in **`REQ-QTE-008`**; changing `QR.insRate`/`QR_DEFAULTS.insRate` or the Settings insurance field (reprices existing quotes); the RFQ-comparison estimate `rfqLandedGBP()`; range enforcement on the quote-level Markup %; gating Accepted/PO-conversion on the warning; AI-created and RFQ-derived quote lines (they have no markup source and keep inheriting the quote-level value — gap (g)); an admin role; any recomputation of existing quotes; Sheets sync.

---

## 4. Acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | A non-pass-through row with effective markup exactly 0 | `qteCustWarnings()` | `ack` "no margin" warning naming the line; Generate blocked until acknowledged |
| AC-2 | A row with `passThrough` and markup 0 | `qteCustWarnings()` | No zero-margin warning |
| AC-3 | Any row with effective markup < 0 (flagged or not) | `qteCustWarnings()` | Distinct stronger "BELOW cost" `ack` warning |
| AC-4 | A QTE-0003-shaped legacy quote (quote markup 0, no line overrides) | Generate | Warning per line; **price unchanged** |
| AC-5 | A legacy quote with a deliberate explicit-0 line | Generate | Warning appears (disclosed consequence); ticking Pass-through then clears it |
| AC-6 | Tick Pass-through | Tick | `passThrough: true`, Mkp `0`, input disabled; saved line carries `passThrough: true` |
| AC-7 | Untick Pass-through | Untick | `passThrough` key removed (absent, not `false`); Mkp blank; line inherits quote-level markup |
| AC-8 | A pass-through line is saved and reopened | Save → edit | Flag still set (carry list works); a line **without** it has no `passThrough` key (assert absence on `saveQte()` output) |
| AC-9 | A pass-through linked line | Unlink | Flag survives (`QTE_MKP_KEYS` is separate from `QTE_LINK_KEYS`) |
| AC-10 | Saved quote whose line **already has an explicit Mkp 0** (the legacy shape — otherwise ticking changes the Mkp snapshot value from `''` to 0 and the test could not discriminate), then toggle Pass-through | Click Customer quote | The unsaved-changes prompt appears (so the snapshot covers `passThrough` itself) |
| AC-11 | A pass-through line | Customer document | Not shown; prints like any line; T-2 passes |
| AC-12 | A pass-through line on an Accepted quote | `saveQte()` promotion block | Not queued as a catalogue candidate |
| AC-13 | Quote-level `qf-mkp` blank or non-numeric | `saveQte()` | Error; not saved. Explicit `0` saves. |
| AC-13b | Open (`editQte`) a quote whose stored markup is `null`/absent so the field loads blank | Re-save without entering a value | Blocked with the markup error; entering a value saves |
| AC-6b | A flagged line, then Add line / any re-render / `syncQLFromDOM()` | Render | Checkbox still ticked, Mkp `0` and disabled, state intact; unticking (sync first, then delete) leaves Mkp blank and no `passThrough` key |
| AC-6c | A flagged line with a stored non-zero or blank markup | `cQte()` / warnings | Prices at its effective markup (the flag does not change pricing); (i) fires only for effective markup exactly 0; a negative markup still triggers (ii) |
| AC-14 | A new quote | `openQte()` | `qf-insRate` prefilled `0`; saved `insRate === 0`; `QR.insRate` still `0.005` |
| AC-14b | Same, via the AI `create_quote` and `openConvertToQuote` paths | Open | Also prefilled `0` |
| AC-15 | A legacy quote with no `insRate` | `editQte()` → `cQte()` | Field blank; pricing identical to the pinned golden value (still inherits 0.5%) |
| AC-15b | A legacy quote re-saved without touching insurance | `saveQte()` | No `insRate` key appears |
| AC-15c | New quote, operator clears `qf-insRate` | Save | No `insRate` key; inherits the global rate |
| AC-16 | Fixed legacy quote fixture, pre-existing fields | `cQte()`, `qteCustomerModel()` | Equal to **hard-coded** golden values; `qteCustomerModel()` has no new fields |
| AC-17 | Mutations (the snapshot-extension mutation uses the AC-10 fixture so it can discriminate): insurance prefill reverted; carry list dropped; ack warning removed; pass-through exemption removed; blank-markup check removed; promotion exclusion removed; snapshot extension removed | Suite | Each fails exactly its predicted test(s) |

---

## 5. Testing approach
Follow the QTE-004/005/006 conventions in `tests/run.js`: `qtMirror()` before anything that calls `syncQLFromDOM()`; mock inputs are never populated from `cQL`; `testAsync` for async tests. **Harness hygiene (reviewer A8):** `openQte()` will now leave `mockEl('qf-insRate').value = '0'` and the module-level `mockElements` is never cleared, so **`qf-insRate`** (and `qf-mkp`, and the pass-through checkbox input) must be reset in the shared `saveQteSetup()` helper, in addition to any per-test cleanup. **Verified empirically (round-2 reviewer, on a scratch copy; baseline 1300/1300 stays green after each of: the insurance prefill, the blank-markup error, the two new warnings): no existing test asserts a blank `qf-insRate` after `openQte()`** — the only references are *setters* (`tests/run.js:907`, `:963`, `:984`, `:989`, `:1001`, `:1003`, `:1306`, `:1309`, `:15094`, `:15114`, `:17143`, `:17165`), and the tests at `:15484`, `:15698`, `:15796` call `openQte()` but assert other fields. So **no existing test is expected to change**, and the `tests/run.js:1136` fixture is a `qteSellTotals` unit test that never touches warnings or flags. **New tests must assert the prefill themselves.** The reset hazard is real but order-dependent: `openQte()` leaves `'0'` in the module-level mock after those three tests, so a new test that calls `saveQte()` afterwards without resetting would silently price at 0% insurance — **every new test that depends on `qf-insRate` resets it itself**, in addition to `saveQteSetup()` (`:907`), `qtFx` (`:15094`) and `qtForm` (`:15114`). `AC-6`'s "input disabled" is only a property assertion in the mock; real behaviour is covered by the **mandatory real-browser Playwright check** at build-gate (tick/untick, warning dialog, blank-markup error). The `fmtN(` call-count guard in `tests/run.js` must be re-checked if new money formatting is added.

---

## 6. Gate process
requirements-gate (round 2) → SPEC → spec-gate → build-gate, each confirmatory until a clean PASS. `schema-migration-reviewer` to confirm no schema change; `security-gate` before release.

---

## 7. Tracker / known-gaps updates on completion
New REQ row in `docs/requirements-tracker.md` and the Notion tracker (aggregate wording only). Gaps to log when real: **(a)** the zero-margin warning fires only at customer-document generation — not at Accepted or PO conversion; **(b)** legacy deliberate explicit-0 lines newly warn until flagged; **(c)** a blank quote-level Markup % was a silent zero (fixed here) — candidate cause of QTE-0003, unproven; **(d)** the global `QR.insRate` stays 0.5% and setting it to 0 in Settings reprices existing inheriting quotes (existing behaviour); **(e)** `rfqLandedGBP()` still folds in 0.5% insurance, so the RFQ comparison differs slightly from new quotes; **(f)** no admin role exists in the app; **(g)** AI-created (`create_quote`, `lid:''`) and RFQ-derived lines keep the silent quote-level markup fallback; **(h)** unticking Pass-through blanks the line's markup, so a prior typed override or explicit legacy 0 is lost and the line reverts to the quote-level markup.

---

## 8. GDPR and FPM-domain flags
**GDPR: none** — this REQ adds a boolean and uses no free text (the free-text `belowCostReason` belongs to `REQ-QTE-008`). **FPM domain: YES, direct revenue impact.** What it does: lowers the price of every **new** quote by the insurance component — `(cost + freight) × rate`, and for the `separate` freight treatment also the separate Freight row's estimate — unless the operator enters a rate (intended, but a pricing change on all future quotes); adds an acknowledgement that fires on any quote with zero-margin lines — which is what QTE-0003 looked like on its face (the actual cause was never seen); closes the blank-markup-saves-as-zero path. What it does **not** do: it does not stop a zero- or negative-margin quote being saved, versioned, Accepted or converted to a PO, and it relies on the operator acknowledging the warning. It does not fix a wrong catalogue price (that surfaces more visibly once `REQ-QTE-008` ships).

---

## 10. Disposition of requirements-gate round 2 (v3: CONDITIONAL PASS, 0 blocking)
All ten advisories accepted. **1** test enumeration corrected (verified: no test asserts `qf-insRate`, only setters) → §5. **2** harness hygiene re-targeted → §5. **3** AC-10/AC-17 fixture made discriminating → AC-10, AC-17. **4** "cannot be newly blocked" restated; null-markup AC added → REQ-QTE7-003, AC-13b. **5** pass-through state ownership, render, sync, untick order, placement → REQ-QTE7-002, AC-6b. **6** untick loss disclosed → REQ-QTE7-002, gap (h). **7** flag-vs-pricing invariant → REQ-QTE7-002, AC-6c. **8** warning coercion and ack keys → REQ-QTE7-001. **9** promotion citations corrected → REQ-QTE7-002. **10** §8 softened; forward note for `REQ-QTE-008` (unticking a *linked* line, once that REQ ships, must re-run derivation rather than leave a blank Mkp) recorded in REQ-QTE-008-v2 — see that document.

## 9. Self-review (author — NOT independent)
Verified against live code this session: `index.html:15729` (blank markup → 0), `:4722`, `:15049`, `:15782`, `:15157`/`:15192` (insurance prefill/load), `:16394` (`qteCustWarnings`), `:16476` (`qteCustGenerate` re-enforcement), `:16488` (`qteFormSnapshot`), `:15453` (`qteUnlink`), `:15705-15720` (line literal carries only whitelisted fields + `QTE_LINK_KEYS`), `tests/run.js:1136`. Reviewer-confirmed: legacy insurance byte-identity, `insRate: 0` Cloud survival, no Sheets exposure for `lines`/`insRate`, all `openQte()` callers, and that the customer model handles zero/negative sell price without throwing.
**Not verified:** why QTE-0003 had no margin (stored quote not visible); which existing tests assert a blank `qf-insRate` (SPEC enumerates); real-browser behaviour. No independent review of v3 has run — treat every claim as unreviewed.
