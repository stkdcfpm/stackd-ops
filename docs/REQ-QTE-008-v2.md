# REQ-QTE-008 — Catalogue-linked quote lines take their markup from the Line Item; below-cost override; catalogue price drift

**Status:** v2 — DRAFT, updated for the shipped `REQ-QTE-007` (v5, released as v2.9.108); not yet gated. **Depends on `REQ-QTE-007`, which has now shipped** (it introduced `passThrough`, the `QTE_MKP_KEYS` carry list, the zero-margin/below-cost acknowledgement and the blank-markup validation this REQ builds on). Split out of `REQ-QTE-007` v2 after `requirements-gate` round 1 (7 blocking, 11 advisory); every finding assigned to this REQ is resolved below (§10). Run `node scripts/check-req-citations.js docs/REQ-QTE-008-v1.md` before submission.
**Type:** Medium change to the Quote editor, the catalogue-link functions and the drift display. `index.html` and `tests/run.js` only; no Supabase migration (new per-line keys ride in `lines` jsonb) — `schema-migration-reviewer` to confirm.
**Builds on** `REQ/SPEC-QTE-004` (catalogue-linked lines, v2.9.105) and `REQ-QTE-007`.

---

## 1. Business context

### 1.1 Diagnosis (verified against `index.html`)
- `qteApplyLink()` (`index.html:15293`) copies cost only — `l.cost = unitUSD × qty`, plus supplier, description, UOM, DG, CBM and the `lid*` snapshot. It **never reads `li.price`**; the catalogue's selling price appears in the quote flow only as a read-only "sell ref" label in the picker. This was a deliberate v2.9.105 decision that does not match how the operator thinks about the catalogue.
- A line's sell price is `landed × (1 + markup/100)`, with the effective markup the line's own `markup` if present, else the quote-level value (`qteEffectiveMargin()`, `index.html:15080`). The Line Item stores `cost` and `price` only — there is **no separate markup field**; the catalogue's margin is the difference.
- `saveQte()` rebuilds each line from a fixed literal plus `QTE_LINK_KEYS` and `sourceOrd*` (`index.html:15739-15759`), so **any new per-line key is dropped on every save unless explicitly carried**.

### 1.2 Operator decisions (2026-11-28) — fixed inputs
1. The margin comes from the **catalogue** (price vs cost). **Markup on cost** is the right measure ("same concept as the margin on the line item").
2. The catalogue price must **not** override landed cost; the operator may add freight/duty/insurance at the quote stage when the supplier provides it. The markup applies **on top of landed**.
3. A catalogue item with no usable price must **error and request a value**, or not progress — **no silent fallback to the quote-level markup**.
4. **Existing quotes stay exactly as they are.**
5. A price **below cost** must still be possible via an **admin-style override**.
6. **Stale catalogue prices:** a drift notice plus a manual Refresh — never automatic. **Linked lines cannot be saved with a blank markup; legacy and plain manual lines keep blank-means-inherit.**

### 1.3 Design decisions
**D1 — Formula: `markup% = (price − cost) / cost × 100`, applied on landed.** Both values are in the Line Item's own currency (`li.cur`), so **no FX rate is needed to derive it**. It is markup on cost, **not** the margin-on-price `liMgn()` shows on the Line Items tab (cost 3.00 / price 4.00 → 33.33% markup = 25.0% margin); the editor labels which it shows.
**D2 — Precision (resolves B1): the derived markup is stored at 6 dp and displayed from the same stored value — there is no separate "2 dp display".** `rQLT()` renders the Mkp input from the raw `l.markup` (`index.html:15561`) and `syncQLFromDOM()` writes it straight back on every re-render, add, remove and link (`index.html:15314-15328`); a rounded display value would therefore be written back over the stored value and destroy the precision. So the input shows the stored value as is, `step` becomes `any` (the current `step="0.5"` would flag a derived 33.333333 as `:invalid`), and a `title` shows the human 2 dp figure and the margin-on-price equivalent. 6 dp bounds the unit-price error to ~5×10⁻⁹ relative, which stays inside the document's printed 4 dp up to a unit price of about 10,000; above that the document can differ from the catalogue price by a rounding amount, which this REQ accepts and states.
**D3 — Provenance `mkpSrc` ∈ {`'catalogue'`, `'prompt'`, `'manual'`, `'belowcost'`} (resolves B3).** Its **absence** identifies a line that predates this feature or was never linked/prompted — such a line keeps today's behaviour exactly (blank Mkp = inherit quote-level). It is stamped **only** by this feature's flows, and **never** by typing on a line that has no `mkpSrc` and no `lid`: typing a markup into a plain unlinked line does **not** stamp it (so it can still be blanked back to inherit). Typing on a line that already has `lid` or `mkpSrc` stamps `'manual'`. Clearing the field on such a line is an error at save (REQ-QTE8-006), not a stamp.
**D4 — "Gate the link AND backstop the save"** (the repo's `INV-GAP-006`/`LI-002` shape): a link-time prompt is the primary gate; `saveQte()` is the enforcement point, because the grid's Mkp can be edited directly after linking.
**D5 — Below-cost is a separate, explicit, logged state**, using the app's existing deliberate-action pattern (`ordAdminOverride()`: type `CONFIRM`, non-blank reason, a logged event — `index.html:3625`). **There is no admin role in this app**; this is a deliberate-action gate, not access control, and any operator can complete it.
**D6 — One replaceable prompt seam.** The suite's convention is that one function is replaced in tests (`qteAskRate()`, `index.html:15429`). The new flows use a single async function, `qteAskMarkup(ctx)`, returning `{action: 'value'|'passthrough'|'belowcost'|'cancel', value?, reason?}`. It is built on a modal placed **after** `#ov-qt` (all `.ov` share one z-index, so an overlay placed before it renders underneath).

---

## 2. Requirements

### REQ-QTE8-001 — Derive the markup at link time
`qteAddFromCatalogue(ids)` (`index.html:15445`) and `qteLinkExisting(rid, liId)` (`index.html:15468`), via `qteApplyLink()`, on a Line Item with **`cost > 0`, `price > 0` and `price ≥ cost`**, set `markup` = D1 (6 dp), `mkpSrc: 'catalogue'`, and a snapshot key `lidPrice` (the catalogue price at link time, in `li.cur`). The derived value goes into the existing `line.markup`, so **`qteEffectiveMargin()`, `cQte()`, `qteSellTotals()` and `qteCustomerModel()` need no change for pricing.**

### REQ-QTE8-002 — A typed markup always wins (resolves B2)
`qteLinkExisting()` today **keeps** a line's typed Duty %, markup and insurance overrides and says so in its confirm text ("…markup and insurance overrides are kept"), and `tests/run.js:15356-15358` asserts that a typed markup of 20 survives. **That behaviour is retained**: linking an existing line that already has a markup keeps it and stamps `mkpSrc:'manual'`; only a line with a **blank** markup receives the derived value (`'catalogue'`). `qteAddFromCatalogue()` always creates new lines, so always derives. The confirm text stays accurate and is not changed; the existing test is **not** altered, and a new test covers the blank-markup case.

### REQ-QTE8-003 — Landed cost is never overridden
The derived markup is applied on landed (cost + freight + duty + insurance per the quote's freight treatment). The catalogue price never replaces landed. With no freight/duty/CBM entered and insurance at the `REQ-QTE-007` default of `0`, a linked line sells at the catalogue price; any freight, duty or insurance the operator adds at the quote stage raises it, which is intended.

### REQ-QTE8-004 — No usable price: prompt, never a silent fallback
If the Line Item has **no price, a price of 0, no cost, a cost of 0, or a derived markup above the grid's `max` of 500**, linking calls `qteAskMarkup()`, which names the item and the reason and offers **(a)** a markup % for this line (`mkpSrc:'prompt'`), **(b)** **Mark as pass-through** (`REQ-QTE-007`'s flag), **(c)** Cancel — the line is **not** added/linked and the existing "Skipped" toast lists it with a new reason ("no markup entered"). A price of 0 is "unusable" and is **not** offered the below-cost option (it would imply markup −100%). A batch prompts at most once per affected item.

### REQ-QTE8-005 — Price below cost: possible only through an explicit, logged override
If `price < cost` (with `price > 0`), or the operator enters a **negative** Mkp on any line (whether or not linked), `qteAskMarkup()` additionally offers **(d) Allow below cost**, which requires the operator to type `CONFIRM` exactly **and** a non-blank reason (D5). On acceptance the line's `markup` is the derived/typed negative value, `mkpSrc:'belowcost'`, and `belowCostReason` is stored on the line. A floor of **`markup > −100`** applies (sell price stays above 0). Detail the review required:
- **Typed negatives are validated on `change`/blur, not per keystroke.** The input is `oninput="calcQte()"` (`index.html:15561`), which would prompt on every character of "-12.5". On `change`, a negative value triggers the flow; **cancelling restores the previous value**, held in line state, and `mkpSrc` is unchanged while the prompt is open.
- **Logging is idempotent and tied to a successful save.** `logEv` needs an entity id (`index.html:4715`) and a Cloud-created quote's id exists only after insert. So the event is written **after a successful save** (local synchronous write, or Cloud insert/update), once per line per reason: the line carries `belowCostLoggedAt`, stamped after logging, so re-saves do not duplicate; a line removed before save, or a cancelled/failed save, logs nothing. Event: entity type `quote`, actor `operator`, summary including the quote number, line number and the reason (so the reason is stored in `DB.events`, as `ordAdminOverride` does).
- The reason is **internal only** — never printed on the customer document (sentinel test T-2). It is shown to the operator in the `REQ-QTE-007` below-cost acknowledgement dialog.
- **Pass-through and below-cost are different states**: pass-through is a 0% markup chosen as a cost passthrough; below-cost is a loss-making sale chosen deliberately.

### REQ-QTE8-006 — Save-time backstop (the enforcement point)
`vQte()` (the validator `saveQte()` runs first, `index.html:15719`) rejects, naming the line — "Enter a markup %, mark it as pass-through, or allow below cost": a line with **`lid` or `mkpSrc` set** whose Mkp is **blank, non-numeric, ≥ 500-exceeding (> 500), or ≤ −100**, **or** whose markup is **negative with no `belowCostReason`**. Lines with neither `lid` nor `mkpSrc` (plain manual, AI-created, RFQ-derived, legacy) keep blank-means-inherit. Pass-through lines are exempt. A **legacy catalogue-linked line** (v2.9.105: has `lid`, no `mkpSrc`) with a blank Mkp is **not** newly blocked — the backstop keys on `mkpSrc`, and `lid` alone applies only when the line was linked under this version (stamped by REQ-QTE8-001), so legacy linked lines are untouched (decision 4). (SPEC to state the exact predicate; the intent is: *never retroactively reject a line saved before this version*.)

### REQ-QTE8-007 — Persistence: a second carry list, written conditionally (resolves B4)
The new per-line keys are **not** persisted automatically: `saveQte()` writes whitelisted fields plus `QTE_LINK_KEYS` (`index.html:15757`) and drops everything else. Required:
- `lidPrice` is added to **`QTE_LINK_KEYS`** (`index.html:15287`) — it is a link snapshot, so `qteUnlink()` (`index.html:15481`) correctly clears it.
- `mkpSrc`, `belowCostReason`, `belowCostLoggedAt` are added to **`QTE_MKP_KEYS`** (introduced by `REQ-QTE-007` with `passThrough`), **not** to `QTE_LINK_KEYS`, because `qteUnlink()` deletes every key in that list and a manual/prompt/below-cost choice must survive unlinking. Written **conditionally** (emitted only when defined); a legacy line must not gain `mkpSrc: undefined`/`passThrough: false`.
- **Unlink rules:** unlinking clears the `lid*` snapshot incl. `lidPrice`, leaves `markup` unchanged, removes `mkpSrc` **only when it is `'catalogue'`** (the markup was derived, now unlinked — it stays as a plain typed value), and keeps `'prompt'`, `'manual'`, `'belowcost'` (and `belowCostReason`) and `passThrough`.
- Cloud: all four row builders carry `lines` opaquely (reviewer-confirmed), so no builder change; `refreshQteFromSupabase` cannot add keys, so key-absence is asserted on **`saveQte()` output** for legacy lines.

### REQ-QTE8-008 — Catalogue drift and Refresh extended to price (resolves B5)
`qteDrift(l)` (`index.html:15348`) compares only currency and cost and returns on the first mismatch (`removed`, `cur`, `cost`); `qteLineInfoHtml()` (`index.html:15359`) hard-codes "Catalogue cost changed… Refresh cost". The extension is **not** a one-liner and specifies:
- **An absent `lidPrice` means no price-drift check** — every v2.9.105 linked line has none, and treating absent as 0 would show a false "price changed" badge on every existing quote (decision 4).
- Price drift is shown **only for `mkpSrc === 'catalogue'`** lines. For `'manual'`, `'prompt'`, `'belowcost'` and `passThrough` lines a price-drift notice is meaningless and is suppressed.
- If **both** cost and price drifted, the badge says so in one message (first-match return must not shadow one).
- Compared in the catalogue's own currency via `liHistMilli()` (existing rule), never in USD.
- **Refresh** (`qteRefreshLine()`, `index.html:15486`) keeps its existing meaning (cost, CBM and snapshot only) for every line, and **additionally re-derives `markup` only for `mkpSrc === 'catalogue'` lines**, through REQ-QTE8-004/005 if the new price is unusable or below cost. It **never** touches the markup of `'manual'`, `'prompt'`, `'belowcost'`, pass-through or legacy lines (no `mkpSrc`). Label and message text updated ("Refresh from catalogue"). It never runs automatically.

### REQ-QTE8-009 — Promotion queue exclusion (resolves B7)
`saveQte()`'s Quote-acceptance promotion block queues `suggestedPrice` from each line's landed×markup (`index.html:15891`, `:15901`). **Below-cost lines (`mkpSrc:'belowcost'`) are never queued** (a below-cost price would land in a pre-filled catalogue form that `LI-GAP-006` already says is applied blindly). Pass-through lines are already excluded by `REQ-QTE-007`.

### REQ-QTE8-010 — Unsaved-changes snapshot
`qteFormSnapshot()` (`index.html:16531`) is extended to cover `mkpSrc`, `belowCostReason` and the derived `markup`, so the Customer-quote button's save-first prompt reflects state the new warnings depend on.

### REQ-QTE8-011 — Existing quotes unchanged
No migration or backfill. A quote saved before this version, and any line without `mkpSrc`/`lidPrice`, produces identical `cQte()` / `qteCustomerModel()` output over pre-existing fields (asserted against hard-coded golden values, not "before and after"). No existing quote's drift badge changes (REQ-QTE8-008). The existing test at `tests/run.js:15356-15358` and the Link-existing confirm text are unchanged.

### REQ-QTE8-013 — Unticking Pass-through on a linked line (forward note from the `REQ-QTE-007` round-2 review)
Shipped `qlPassThrough()` (`index.html:15330`) on untick deletes the line's `passThrough` and `markup` (`:15335`), leaving a blank Mkp. Once this REQ ships, a **linked** line may not be saved with a blank markup (REQ-QTE8-006), and `REQ-QTE-007` does not define unticking a linked line. Therefore: unticking Pass-through on a line that has `lid` re-runs REQ-QTE8-001/004 (derive from the catalogue, or prompt) instead of leaving a blank; unticking on an unlinked line behaves as `REQ-QTE-007` defines.

### REQ-QTE8-014 — Ticking Pass-through on a line that has `mkpSrc` (new in v2)
A pass-through line carries **no** `mkpSrc`: ticking Pass-through on a line with `mkpSrc` (`'catalogue'`, `'prompt'`, `'manual'`, `'belowcost'`) removes `mkpSrc` and any `belowCostReason`/`belowCostLoggedAt` and leaves `markup` 0, as the shipped tick already sets (`:15334`); this is a change to the shipped `qlPassThrough()`. It keeps the rules in REQ-QTE8-006/008 unambiguous: a line is either pass-through or carries a markup provenance, never both, so Refresh and drift treat it as pass-through (no re-derivation, no price-drift notice).

### REQ-QTE8-012 — Documentation
`AI_SYSTEM_PROMPT` (linking brings the catalogue markup; markup on cost vs the Line Items tab's margin on price; no-price prompt; below-cost override and that there is no admin role; drift/Refresh), `docs/user-guide.md`, `docs/known-gaps.md`, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md`, changelog.

---

## 3. Explicitly out of scope
Changing the quote-level default markup (15) or its meaning for manual lines; recomputing existing quotes; a Line-Item-level pass-through flag or default markup; "low margin" thresholds; margin-on-price display in the editor; automatic price updates from the catalogue; an actual admin role; the AI `create_quote` action and RFQ-derived lines (no `mkpSrc`, silent quote-level fallback — gap (c)); the RFQ-comparison estimate; Sheets sync (`FIELD_MAPS.qt` carries neither `lines` nor `insRate`).

---

## 4. Acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | Line Item cost 3.00, price 4.00, USD | Link | `markup` = 33.333333 (6 dp), `mkpSrc:'catalogue'`, `lidPrice` 4.00; the input shows the stored value; `title` shows 33.33% markup / 25.0% margin |
| AC-1b | AC-1, then `syncQLFromDOM()` (any add/remove/re-render) | Sync | Stored `markup` unchanged (no rounding round trip) |
| AC-2 | AC-1 line, no freight/duty/CBM, quote insurance `0` | `cQte()` | Unit sell = 4.00 within rounding |
| AC-3 | AC-1 line, freight/duty/insurance entered | `cQte()` | Markup applied on **landed**; sell ≠ catalogue price |
| AC-4 | GBP catalogue item, USD quote | Link | Same markup as the same item in USD; only cost is FX-converted |
| AC-5 | Link-existing, line already has typed markup 20 | `qteLinkExisting()` | Markup stays 20, `mkpSrc:'manual'`; existing test still passes |
| AC-5b | Link-existing, blank markup | Link | Derived markup, `'catalogue'` |
| AC-6 | Price blank/0, cost blank/0, or derived markup > 500 | Link | `qteAskMarkup()` prompt; **no silent 15%**; Cancel → not added + toast; value → `'prompt'`; pass-through → flag |
| AC-6b | Price 0 | Prompt | Below-cost option **not** offered |
| AC-6c | Batch of 3, 2 unusable | Link | One prompt per unusable item |
| AC-7 | Price 2.50 < cost 3.00 | Link | Prompt includes **Allow below cost** |
| AC-7b | Below-cost chosen without exact `CONFIRM`, or blank reason | Submit | Refused; nothing applied |
| AC-7c | With `CONFIRM` + reason | Submit | Negative markup, `'belowcost'`, `belowCostReason` stored; sell = catalogue price on landed |
| AC-7d | Operator types `-12.5` (keystroke by keystroke) | Typing, then `change` | **One** prompt, on change; cancel restores the previous value; `mkpSrc` unchanged meanwhile |
| AC-7e | Markup ≤ −100 | Any entry | Rejected |
| AC-8 | Below-cost line saved once, then re-saved | Save ×2 | One event logged (`belowCostLoggedAt` stamped); a removed-before-save line or a failed save logs none; Cloud-created quote logs after the id exists |
| AC-9 | Linked line, blank/invalid Mkp, or negative without reason | `saveQte()` | Error naming the line; not saved |
| AC-9b | Plain manual line (no `lid`/`mkpSrc`), blank Mkp | `saveQte()` | Saves; inherits quote-level |
| AC-9c | Typing a markup into a plain unlinked line | Type | `mkpSrc` **not** stamped; can still be blanked to inherit |
| AC-9d | Legacy v2.9.105 linked line (has `lid`, no `mkpSrc`), blank Mkp | `saveQte()` | **Not** newly blocked |
| AC-10 | Saved quote with a catalogue/manual/belowcost line | `saveQte()` → reopen | `mkpSrc`, `belowCostReason`, `belowCostLoggedAt` present; a legacy line has **no** `mkpSrc`/`lidPrice` key (assert on `saveQte()` output) |
| AC-10b | Unlink: `'catalogue'` / `'manual'` / `'belowcost'` / pass-through lines | Unlink | `lid*` + `lidPrice` cleared, `markup` kept; `mkpSrc` removed only for `'catalogue'`; others (and `passThrough`) kept |
| AC-11 | Legacy linked line (no `lidPrice`), unchanged catalogue price | Re-open | **No** price-drift badge |
| AC-11b | `'catalogue'` line, catalogue price changed | Re-open | Drift badge mentions price; **both** cost+price drift → one message; no automatic change |
| AC-11c | `'manual'`/`'prompt'`/`'belowcost'`/pass-through line, price changed | Re-open | No price-drift badge |
| AC-12 | Refresh a `'catalogue'` line | Refresh | Cost/CBM/snapshot refreshed **and** markup re-derived; unusable/below-cost price goes through the prompt/override |
| AC-12b | Refresh a `'manual'`, `'prompt'`, `'belowcost'`, pass-through or legacy line | Refresh | Markup untouched |
| AC-13 | Below-cost line on an Accepted quote | Promotion block | Not queued |
| AC-14 | Toggle/derive state, then Customer quote | Click | Unsaved-changes prompt appears (snapshot covers `mkpSrc`/`belowCostReason`/`markup`) |
| AC-15 | Fixed legacy quote fixtures | `cQte()`, `qteCustomerModel()` | Equal to hard-coded golden values; no new fields on the customer model |
| AC-17 | Linked line with `mkpSrc:'catalogue'`, Pass-through ticked | Tick | `passThrough` true, `markup` 0, `mkpSrc` (and any `belowCostReason`/`belowCostLoggedAt`) removed; a later Refresh leaves the markup untouched |
| AC-17b | Linked line (has `lid`), Pass-through unticked | Untick | Re-runs REQ-QTE8-001/004: markup derived from the catalogue, or the `qteAskMarkup()` prompt; **never** left blank; cancelling the prompt leaves the line pass-through |
| AC-17c | Unlinked line, Pass-through unticked | Untick | Behaves as shipped `REQ-QTE-007` defines (blank Mkp, inherits quote-level) |
| AC-16 | Mutations: derivation reverted; `qteAskMarkup` fallback to quote-level restored; save backstop removed; `CONFIRM`/reason check removed; carry list dropped; `lidPrice` dropped from `QTE_LINK_KEYS`; absent-`lidPrice` guard removed; belowcost promotion exclusion removed; idempotent-log stamp removed | Suite | Each fails exactly its predicted test(s) |

---

## 5. Testing approach
Follow the QTE-004/005/006 harness conventions: `qtMirror()` before anything calling `syncQLFromDOM()` (the mock inputs are never populated from `cQL`); `testAsync`; **`qteAskMarkup()` is the one function tests replace**; reset `qf-mkp`, `qf-insRate` and every new per-line mock input in `saveQteSetup()`. The CONFIRM+reason dialog, `change`-vs-`input` behaviour, disabled inputs and the `step="any"` rendering are not faithfully observable in the mock DOM, so a **real-browser Playwright check is mandatory at build-gate** (link → markup shown → override → below-cost flow → drift → customer-quote warning). The `fmtN(` call-count guard must be re-checked. SPEC enumerates existing tests that change.

---

## 6. Gate process
requirements-gate → SPEC → spec-gate → build-gate, confirmatory until clean; `schema-migration-reviewer` (no schema change expected), `security-gate` before release (prompt text via `san()`).

---

## 7. Tracker / known-gaps updates on completion
New REQ row in `docs/requirements-tracker.md` and the Notion tracker. Gaps to log: **(a)** the catalogue stores `price` and `cost` only — no per-item default markup or pass-through flag; **(b)** a catalogue price change never updates an existing quote (drift notice only); **(c)** AI-created and RFQ-derived lines still silently inherit the quote-level markup; **(d)** the below-cost override is a deliberate-action gate, not access control; **(e)** a derived markup above ~10,000 unit price can differ from the catalogue price by rounding on the printed document; **(f)** below-cost lines remain Accept-able and convertible without a customer document ever being generated.

---

## 8. GDPR and FPM-domain flags
**GDPR: LOW / explicitly decided, not "none".** A new free-text `belowCostReason` is stored in localStorage and in the `lines` jsonb (transmitted to Supabase when Cloud Data is configured) and echoed into `DB.events`. It is an internal commercial justification; the UI tells the operator not to enter personal data, and the field is never printed on any document or sent to any webhook. No supplier contact data is involved. **FPM domain: YES, direct revenue impact.** What it fixes: quotes priced with no catalogue margin. What it makes more visible: **a wrong catalogue `price` now drives quote prices** (previously the quote-level 15% masked it). What it does not prevent: a stale markup (REQ-QTE8-008 surfaces, never corrects); an operator misreading *markup on cost* against *margin on price* (labelled, D1); a deliberately below-cost line reaching a buyer after a single acknowledgement; and Accepting/converting a below-cost quote without ever generating the customer document.

---

## 9. Self-review (author — NOT independent)
**v2 re-verification against the live file (current main, `REQ-QTE-007` shipped):** `qteApplyLink` (`index.html:15293`, copies cost only — confirmed), `qteEffectiveMargin` (`:15080`), `qteAddFromCatalogue` (`:15445`), `qteLinkExisting` (`:15468`), `qteUnlink` (`:15481`), `qteRefreshLine` (`:15486`), `qteDrift` (`:15348`), `qteLineInfoHtml` (`:15359`), `qteAskRate` (`:15429`, the one replaceable seam), `QTE_LINK_KEYS` (`:15287`), `QTE_MKP_KEYS = ['passThrough']` with a conditional carry that drops falsy values (`:15290`, `:15758`), the Mkp input (`ql-mkp-`, `step="0.5"`, `max="500"`, `:15561`), `syncQLFromDOM` writing `l.markup` back from the DOM (`:15314`–`:15328`), `qlPassThrough` (`:15330`), `vQte` (`:15719`, now rejects a blank quote-level markup), the `saveQte()` line literal and carry loops (`:15739`–`:15759`), the promotion block (pass-through skip `:15891`, candidates `:15906`–`:15940`), `ordAdminOverride` (`:3625`, CONFIRM + reason, no role check), `logEv` (`:4715`), `qteFormSnapshot` (`:16531`); `tests/run.js:15356`–`15358` (typed markup 20 survives link-existing). Round-1 reviewer (against `REQ-QTE-007` v2) additionally confirmed: all four Cloud row builders carry `lines` opaquely; `qteToPoConvert()` never reads markup; the customer model handles zero/negative sell price without throwing.
**Changed since v1's baseline (the reason for v2):** citations had drifted by about 19–44 lines; `REQ-QTE-007` shipped with `qlPassThrough()`, `QTE_MKP_KEYS`, a blank-quote-markup validation in `vQte()` and a below-cost/no-margin acknowledgement at customer-document generation — so the dependency is now fact, and the interaction between a ticked Pass-through and `mkpSrc` was undefined in v1 (now REQ-QTE8-014, AC-17).
**Not verified / weaknesses:** the exact predicate in REQ-QTE8-006 for "linked under this version" is left to the SPEC (intent stated); real-browser behaviour; price-history versioning (`saveQte()` versions a line when its effective markup changes, so a derived markup versions a line the first time it is saved — SPEC to state the expected `history` entry). **No independent review of v2 has run.**

---

## 10. Disposition of requirements-gate round 1 findings (against `REQ-QTE-007` v2)
**B1** precision/display → D2 (store 6 dp, display stored value, `step="any"`, accuracy qualified). **B2** link-existing → REQ-QTE8-002 (typed markup wins, tests named). **B3** discriminator → D3 + REQ-QTE8-006/008 (`mkpSrc` stamped only by these flows; legacy linked lines untouched; unticking pass-through defined in `REQ-QTE-007`). **B4** persistence → REQ-QTE8-007 (second carry list, conditional, `lidPrice` in `QTE_LINK_KEYS`). **B5** drift → REQ-QTE8-008 (absent `lidPrice`, suppression rules, both-drift message, Refresh scope). **B6** below-cost override → D6, REQ-QTE8-005 (named seam, `change` event, idempotent logging after save). **B7** promotion → REQ-QTE8-009. Advisories: A1 (informal pass-through convention) acknowledged in `REQ-QTE-007`; A2 (AI/RFQ lines) disclosed as gap (c); A3 (blank markup saves 0) → `REQ-QTE-007`; A4 snapshot → REQ-QTE8-010; A5 unlink survivors → REQ-QTE8-007; A6 key-absence on `saveQte()` output → AC-10; A7 golden fixtures → AC-15; A8 harness reset → §5; A9 enumerate changing tests → §5; A10 §8 corrected and GDPR decided as LOW; A11 floor/price-0 conflict/500 enforcement/overlay placement/toast wording → REQ-QTE8-004/005/006, D6.
