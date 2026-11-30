# REQ-QTE-008 — Catalogue-linked quote lines take their markup from the Line Item; below-cost override; catalogue price drift

**Status:** v3 — DRAFT; addresses the nine blocking findings (B1–B9) of the requirements-gate round on v2 (verdict FAIL; disposition in §10b) using the operator's decisions of 2026-11-29 ("accept all"); not yet re-gated. Depends on `REQ-QTE-007`, which has shipped (v5, released as v2.9.108). Split out of `REQ-QTE-007` v2 after its round 1; the findings assigned to this REQ in that round are resolved in §10. Run `node scripts/check-req-citations.js docs/REQ-QTE-008-v3.md` before submission.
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
**D1 — Formula: `markup% = (price − cost) / cost × 100`, applied on landed.** Both values are in the Line Item's own currency (`li.cur`), so **no FX rate is needed to derive it**. It is markup on cost, **not** the margin-on-price `liMgn()` shows on the Line Items tab (e.g. cost 3.00 / price 4.00 → 33.33% markup = 25.0% margin); the editor labels which it shows. **Classification (price below / at / above cost) is done on integer thousandths via `liHistMilli()`** (`index.html:8357`), never on float comparison: milli(price) < milli(cost) is below cost; milli equal gives markup exactly `0` (no negative sub-thousandth artefacts); otherwise the markup is derived from the exact values. **Price equal to cost derives markup 0 with `mkpSrc:'catalogue'` (not pass-through)**, so the shipped `REQ-QTE-007` no-margin acknowledgement correctly fires when a customer document is generated — intended.
**D2 — Precision and the input element (resolves B1 of the first round; extended in v3).** The derived markup is stored at 6 dp and displayed from the same stored value — there is no separate "2 dp display". `rQLT()` renders the Mkp input from the raw `l.markup` (`index.html:15543`, input at `:15561`) and `syncQLFromDOM()` writes it straight back (`:15322`), so a rounded display value would destroy the precision. The input therefore shows the stored value, **`step` becomes `any`** (today `step="0.5"` flags 33.333333 as `:invalid`), **`min` is changed so a negative markup is not `:invalid`** (today `min="0"`, `:15561`), the **width is widened** so a 6 dp value is readable (value fixed in the SPEC), and the **`title` is rewritten** — today it reads "Blank = inherit quote-level…", which is false for a line governed by this feature (D3) — to describe the three states (inherit / derived / typed) and show the 2 dp markup and the margin-on-price equivalent. These attributes are only observable in a real browser: a Playwright check is mandatory. 6 dp bounds the unit-price error to ~5×10⁻⁹ relative, but cost is also rounded by `qteR4(unitUSD × q)` (`:15302`) and the customer document prints unit prices at 4 dp, so a printed unit price can differ from the catalogue price by up to ~5×10⁻⁵ (more for a non-USD item after FX); this REQ accepts and states that.
**D3 — Provenance `mkpSrc` ∈ {`'catalogue'`, `'prompt'`, `'manual'`, `'belowcost'`} and the governed-line predicate.** Define **P(l) = `!l.passThrough && (l.mkpSrc || (qteIsLinked(l) && l.lidPrice !== undefined))`** — "a line governed by this feature" (it uses `qteIsLinked()`, the repo's single linked-line predicate, `:15268`, never a raw `lid`). A line that predates this version (no `mkpSrc`, no `lidPrice`) and any plain line are **never** governed: they keep today's behaviour exactly (blank Mkp = inherit quote-level). `mkpSrc` is stamped **only** by this feature's flows. **Typing a markup on a line for which P holds stamps `'manual'`; typing on any other line stamps nothing.** A line is either pass-through or carries a provenance, never both (REQ-QTE8-014).
**D3b — `mkpSrc` transitions (resolves B2).**
| Event | Result |
|---|---|
| Link / link-existing with blank markup, usable price | `markup` derived, `mkpSrc:'catalogue'`, `lidPrice` stamped |
| Link with unusable price, operator enters a value via the prompt | `'prompt'` |
| Operator types ≥ 0 on a P line (any provenance except below-cost) | `'manual'` |
| Operator types ≥ 0 on a `'belowcost'` line | `'manual'`; `belowCostReason` removed (the event already logged stays) |
| Operator types a negative on any line | below-cost flow (REQ-QTE8-005); accepted → `'belowcost'` + new reason; a changed value or reason is a new event |
| Operator types a non-zero markup on a pass-through line | `passThrough` cleared; `'manual'` only if the line is post-feature linked (`qteIsLinked && lidPrice !== undefined`), otherwise unstamped |
| Pass-through ticked on a line with `mkpSrc` | `mkpSrc` and `belowCostReason` removed, `markup` 0 (REQ-QTE8-014) |
| Unlink | `lid*` snapshot incl. `lidPrice` cleared, `markup` kept; `mkpSrc` removed only if `'catalogue'`; `'prompt'`/`'manual'`/`'belowcost'` and `passThrough` kept — so such a line can no longer be returned to inherit, and the Unlink tooltip ("Return this line to a plain typed line", `:15572`) is reworded to say the typed markup is kept |
**D4 — "Gate the link AND backstop the save"** (the repo's `INV-GAP-006`/`LI-002` shape): a link-time prompt is the primary gate; `vQte()` is the enforcement point because the grid's Mkp can be edited directly after linking.
**D5 — Below-cost is a separate, explicit, logged state**, using the app's deliberate-action pattern (`ordAdminOverride()`, `index.html:3625`: type `CONFIRM`, non-blank reason, a logged event). **There is no admin role in this app**; this is a deliberate-action gate, not access control, and any operator can complete it.
**D6 — One replaceable prompt seam.** The suite replaces one function (`qteAskRate()`, `index.html:15429`); the new flows use a single async function `qteAskMarkup(ctx)` returning `{action: 'value'|'passthrough'|'belowcost'|'cancel', value?, reason?}`, built on a modal placed **after** `#ov-qt` (all `.ov` share one z-index). **Value range (resolves B4): action `'value'` accepts only a finite number with `0 < value ≤ 500`, at most 6 decimals (rounded to 6).** A negative entry is refused in the dialog and the below-cost option is offered instead; `0` is refused with a message suggesting Pass-through (`0` would fire the no-margin acknowledgement anyway); `> 500` is refused. The dialog's reason text is `san()`'d wherever rendered.
**D7 — Two new handlers on the Mkp input (resolves B3).** The input is `oninput="calcQte()"` today (`:15561`); `l.markup` is written only by `syncQLFromDOM()` (`:15322`) and `qlPassThrough()` (`:15334`), never per keystroke, so at `change` time `l.markup` can be stale. Required: an **`onfocus`** handler captures the pre-edit value on the line state (transient, never persisted, discarded after the change is handled); an **`onchange`** handler (not `oninput`) runs the stamp/validation/prompt logic. **Cancelling the prompt restores the captured value** and leaves `mkpSrc` unchanged. The prompt is modal, so a re-render cannot occur while it is open. Handler names are fixed in the SPEC.
**D8 — `qlPassThrough()` stays synchronous (resolves B7).** It is called from an inline handler (`:15562`) with no `.catch` and the shipped tests call it synchronously and assert immediately (`tests/run.js`, 8 call sites); converting it to `async` is the repo's documented unsafe change. Everything REQ-QTE8-013 needs is therefore derived **synchronously from the line's stored snapshot**, with no prompt.

---

## 2. Requirements

### REQ-QTE8-001 — Derive the markup at link time
`qteAddFromCatalogue(ids)` (`index.html:15445`) and `qteLinkExisting(rid, liId)` (`:15468`), via `qteApplyLink()` (`:15293`), on a Line Item with **`cost > 0`, `price > 0` and milli(price) ≥ milli(cost)** (D1), set `markup` per D1 (6 dp), `mkpSrc:'catalogue'`, and a snapshot key `lidPrice` (the catalogue price at link time, in `li.cur`). The derived value goes into the existing `line.markup`, so **`qteEffectiveMargin()`, `cQte()`, `qteSellTotals()` and `qteCustomerModel()` need no change for pricing.**

### REQ-QTE8-002 — A typed markup wins, with explicit precedence (resolves B5)
`qteLinkExisting()` today **keeps** a line's typed Duty %, markup and insurance overrides and says so in its confirm text, and `tests/run.js:15356`–`15359` asserts that a typed markup of 20 survives. **Retained.** Precedence when linking an existing line that already has a non-blank markup: (1) a typed markup in `0 ≤ v ≤ 500` is kept and stamped `'manual'`, **and no price prompt fires even if the catalogue price is unusable or below cost**; (2) a typed **negative** markup goes through the below-cost flow (REQ-QTE8-005) at link time — accepted, it becomes `'belowcost'`; cancelled, the link is not applied; (3) a typed markup **above 500** refuses the link with a toast. Only a line with a **blank** markup receives the derived value (`'catalogue'`) or the REQ-QTE8-004 prompt. `qteAddFromCatalogue()` always creates new lines, so always derives.

### REQ-QTE8-003 — Landed cost is never overridden
The derived markup is applied on landed (cost + freight + duty + insurance per the quote's freight treatment). The catalogue price never replaces landed. With no freight/duty/CBM and insurance at the `REQ-QTE-007` default of `0`, a linked line sells at the catalogue price (within the tolerance in AC-2); any freight, duty or insurance the operator adds raises it, which is intended.

### REQ-QTE8-004 — No usable price: prompt, never a silent fallback
If the Line Item has **no price, a price of 0, no cost, a cost of 0, or a derived markup above 500**, linking calls `qteAskMarkup()`, which names the item and the reason and offers **(a)** a markup % (D6 range; `mkpSrc:'prompt'`), **(b)** **Mark as pass-through** (`REQ-QTE-007`'s flag), **(c)** Cancel — the line is **not** added/linked and the existing "Skipped" toast lists it with a new reason ("no markup entered"). A price of 0 is not offered the below-cost option (it would imply −100%). For a **no-cost / zero-cost** item the dialog says a markup on zero cost yields a zero price until freight/duty/insurance are added. A batch prompts at most once per affected item. A derived markup of **exactly 500 is allowed**; above 500 prompts.

### REQ-QTE8-005 — Price below cost: possible only through an explicit, logged override
If milli(price) < milli(cost) with `price > 0`, or the operator types a **negative** Mkp on any line (linked or not), `qteAskMarkup()` additionally offers **(d) Allow below cost**, requiring the operator to type `CONFIRM` exactly **and** a non-blank reason of at most 200 characters (REQ-QTE8-016). On acceptance `markup` is the derived/typed negative value, `mkpSrc:'belowcost'`, `belowCostReason` stored on the line. **Floor: markup > −100.**
- **Typed negatives are handled on `change` (D7), not per keystroke;** cancelling restores the focus-captured value.
- **Logging is idempotent without a second write (resolves B6).** Event verb `below_cost_set`, entity type `quote`, entity id the quote's id, actor `operator`, summary exactly `Below-cost markup set on <quote num> line <n> (<markup>%) — reason: <reason>` (also the dedupe key). **The event is written after a successful save** (local synchronous write, or Cloud insert/update, so a Cloud-created quote's id exists), **only if `DB.events` holds no event with the same entity id, verb and summary.** There is **no persisted log stamp** (no `belowCostLoggedAt`): a re-save of the same line/value/reason logs nothing; a changed value or reason is a new event; a removed line or a cancelled/failed save logs nothing. If `DB.events` has been cleared a duplicate may be logged — accepted.
- The reason is **internal only** — never printed on the customer document or the internal costing sheet (asserted, AC-18).
- **Pass-through and below-cost are different states**: pass-through is a 0% cost passthrough; below-cost is a deliberate loss-making sale.

### REQ-QTE8-006 — Save-time backstop (the enforcement point; resolves B1)
`vQte()` (the validator `saveQte()` runs first, `index.html:15719`) rejects, naming the line, "Enter a markup %, mark it as pass-through, or allow below cost":
1. **any line governed by P(l)** (D3) whose Mkp is blank, non-numeric, greater than 500, or ≤ −100;
2. **any line** (governed or not) whose markup is **negative** and has no `belowCostReason` — **except** a line whose markup equals the value it had when the quote was loaded (a transient `markupLoaded` captured by `editQte()`, never persisted), which grandfathers a legacy quote's existing negative; a line added or edited in the current session is not exempt. This closes the "type a negative then press Save in the same gesture" bypass (the `change` prompt is asynchronous, the Save click is not).
Pass-through lines are exempt from (1). Plain manual, AI-created, RFQ-derived and legacy linked lines (no `mkpSrc`, no `lidPrice`) that are non-negative keep blank-means-inherit; **a line saved before this version is never newly rejected** unless the operator changes it into one of the cases above.

### REQ-QTE8-007 — Persistence: a second carry list, written conditionally
New per-line keys are not persisted automatically: `saveQte()` writes whitelisted fields plus `QTE_LINK_KEYS` and `QTE_MKP_KEYS` and drops everything else (`index.html:15739`–`15759`). Required:
- `lidPrice` is added to **`QTE_LINK_KEYS`** (`:15287`) — a link snapshot, so `qteUnlink()` (`:15481`) clears it.
- `mkpSrc` and `belowCostReason` are added to **`QTE_MKP_KEYS`** (`:15290`; shipped value `['passThrough']`), **not** to `QTE_LINK_KEYS`, because `qteUnlink()` deletes every key in that list and a manual/prompt/below-cost choice must survive unlinking. The shipped carry is `if (l[k]) out[k] = l[k]` (`:15758`), so only truthy (non-empty) values are emitted and a legacy line never gains `mkpSrc: undefined`. (`belowCostLoggedAt` of v1/v2 is **removed**, B6.)
- Cloud: all four row builders carry `lines` opaquely, so no builder change; key absence is asserted on **`saveQte()` output** for legacy lines.

### REQ-QTE8-008 — Catalogue drift and Refresh extended to price (resolves B8)
`qteDrift(l)` (`index.html:15348`) compares only currency and cost and returns on the first mismatch; `qteLineInfoHtml()` (`:15359`) hard-codes "Catalogue cost changed… Refresh cost".
- **An absent `lidPrice` means no price-drift check** (every v2.9.105 linked line has none; treating absent as 0 would show a false badge on every existing quote).
- Price drift is shown **only for `mkpSrc === 'catalogue'`** lines; suppressed for `'manual'`, `'prompt'`, `'belowcost'` and pass-through lines. If both cost and price drifted, one message says so. Compared in the catalogue's currency via `liHistMilli()`.
- **Refresh is atomic.** `qteRefreshLine()` (`:15486`) first computes, from the live Line Item, the new snapshot **and**, for a `'catalogue'` line, the re-derived markup **before changing anything**. If the new price is unusable or below cost, `qteAskMarkup()` is called **before any change**; **Cancel aborts the whole Refresh (nothing is modified)**; pass-through is offered. Only then are cost, CBM, snapshot and markup applied together. For `'manual'`, `'prompt'`, `'belowcost'`, pass-through and legacy lines Refresh keeps its shipped meaning (cost, CBM and snapshot) and **never touches the markup**. **`lidPrice` is written by link and by Refresh only for a line that carries (or will carry) `mkpSrc:'catalogue'`** — a legacy linked line that is refreshed does not gain `lidPrice` (so it never becomes governed by P). It never runs automatically; label updated ("Refresh from catalogue").

### REQ-QTE8-009 — Promotion queue exclusion
`saveQte()`'s Quote-acceptance promotion block queues `suggestedPrice` from each line's landed×markup (pass-through skip at `index.html:15891`; candidates at `:15906`–`:15940`). **A line is never queued if `mkpSrc === 'belowcost'` or its effective markup is negative** (this also covers a legacy plain line with a negative markup); pass-through lines are already excluded by `REQ-QTE-007`.

### REQ-QTE8-010 — Unsaved-changes snapshot
`qteFormSnapshot()` (`index.html:16531`) already includes the DOM Mkp value and `passThrough`; it is extended to cover `mkpSrc` and `belowCostReason`, so the Customer-quote save-first prompt reflects state the new rules depend on.

### REQ-QTE8-011 — Existing quotes unchanged
No migration or backfill. A quote saved before this version, and any line without `mkpSrc`/`lidPrice`, produces identical `cQte()` / `qteCustomerModel()` output over pre-existing fields (asserted against hard-coded golden values). No existing quote's drift badge changes. The existing test at `tests/run.js:15356`–`15359` and the Link-existing confirm text are unchanged.

### REQ-QTE8-013 — Unticking Pass-through on a linked line (resolves B7; synchronous, D8)
Shipped `qlPassThrough()` (`index.html:15330`) on untick deletes `passThrough` and `markup` (`:15335`). For a **post-feature linked line** (`qteIsLinked(l) && l.lidPrice !== undefined`), untick derives the markup **synchronously from the stored snapshot** `lidPrice`/`lidCost` (D1 classification and 6 dp): usable → `markup` set and `mkpSrc:'catalogue'`; unusable or below cost → `markup` left **blank** and the save backstop (REQ-QTE8-006(1)) requires a value, pass-through or the below-cost flow — no prompt is shown and there is nothing to cancel. Unticking a line that is not post-feature linked behaves as `REQ-QTE-007` defines (blank Mkp, inherits quote-level). The function stays synchronous.

### REQ-QTE8-014 — Ticking Pass-through on a line that has `mkpSrc`
A pass-through line carries **no** `mkpSrc`: ticking removes `mkpSrc` and `belowCostReason` and leaves `markup` 0 (the shipped tick, `:15334`) — a change to the shipped `qlPassThrough()`. `lidPrice` is **kept** (a link snapshot), which is what keeps the line "post-feature linked" for REQ-QTE8-013. Refresh and drift treat the line as pass-through (no re-derivation, no price-drift notice).

### REQ-QTE8-015 — Mkp input attributes and wording
`step="any"`, `min` allowing negatives, widened width, the rewritten `title`, the reworded Unlink tooltip (D2, D3b); a real-browser check is mandatory.

### REQ-QTE8-016 — The below-cost reason (resolves B9)
(a) The below-cost dialog shows a visible notice: do not enter personal data (the reason is stored with the quote, synced to Cloud Data when configured, and written to the local event log). (b) Length is **at most 200 characters**, enforced in the dialog and by `vQte()`; a longer value is refused, not silently cut. (c) Every rendering goes through `san()`. (d) The reason is never printed on the customer document or the internal costing sheet and is never sent to any webhook.

### REQ-QTE8-012 — Documentation
`AI_SYSTEM_PROMPT` (linking brings the catalogue markup; markup on cost vs the Line Items tab's margin on price; the no-price prompt; below-cost override and that there is no admin role; drift/Refresh; **and corrected statements about events:** the prompt currently says `DB.events` summaries are "plain operational text — no personal names" and that events are never transmitted externally (`index.html:13137`–`13138`) — a below-cost reason is operator-entered free text in the event summary, and is also stored in the quote's `lines` which is synced when Cloud Data is configured), `docs/user-guide.md`, `docs/known-gaps.md`, version strings, `CLAUDE.md`, `STACKD_CONTEXT.md`, changelog.

---

## 3. Explicitly out of scope
Changing the quote-level default markup (15) or its meaning for manual lines; recomputing existing quotes; a Line-Item-level pass-through flag or default markup; "low margin" thresholds; margin-on-price display in the editor; automatic price updates from the catalogue; an actual admin role; the AI `create_quote` action and RFQ-derived lines (no `mkpSrc`, silent quote-level fallback — gap (c)); the RFQ-comparison estimate; Sheets sync (`FIELD_MAPS.qt` carries neither `lines` nor `insRate`); showing the below-cost reason in the `REQ-QTE-007` acknowledgement dialog (that text is static and `qteCustWarnings()` is a pure function of `q` and `m`; v1 wrongly implied otherwise).

---

## 4. Acceptance criteria
Synthetic fixtures only: Line Item cost 3.00 / price 4.00 (USD) unless stated.

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | Cost 3.00, price 4.00, USD | Link | `markup` = 33.333333 (6 dp), `mkpSrc:'catalogue'`, `lidPrice` 4.00; the input shows the stored value; `title` shows 33.33% markup / 25.0% margin |
| AC-1b | AC-1, then `syncQLFromDOM()` (any add/remove/re-render) | Sync | Stored `markup` unchanged |
| AC-1c | Price equal to cost (also price 2.9996 vs cost 3.00 at thousandths) | Link | `markup` exactly 0, `'catalogue'`, not pass-through; the shipped no-margin acknowledgement applies at customer-document generation |
| AC-2 | AC-1 line, no freight/duty/CBM, quote insurance `0` | `cQte()` | Unit sell within 5×10⁻⁴ of 4.00 |
| AC-3 | AC-1 line, freight/duty/insurance entered | `cQte()` | Markup applied on **landed**; sell ≠ catalogue price |
| AC-4 | GBP catalogue item, USD quote | Link | Same markup as the same item in USD; only cost is FX-converted |
| AC-5 | Link-existing, line already has typed markup 20, catalogue price **unusable** | `qteLinkExisting()` | Markup stays 20, `'manual'`, **no prompt**; existing test still passes |
| AC-5b | Link-existing, blank markup, usable price | Link | Derived markup, `'catalogue'` |
| AC-5c | Link-existing, typed markup −5 | Link | Below-cost flow at link time; accepted → `'belowcost'`; cancelled → link not applied |
| AC-5d | Link-existing, typed markup 600 | Link | Refused with a toast; link not applied |
| AC-6 | Price blank/0, cost blank/0, or derived markup > 500 | Link | `qteAskMarkup()` prompt; **no silent 15%**; Cancel → not added + toast; value → `'prompt'`; pass-through → flag |
| AC-6b | Price 0 | Prompt | Below-cost option **not** offered |
| AC-6c | Batch of 3, 2 unusable | Link | One prompt per unusable item |
| AC-6d | Derived markup exactly 500 / 500.000001 | Link | 500 allowed; 500.000001 prompts |
| AC-6e | Cost 0, price 4.00 | Link | Prompt text says a markup on zero cost yields a zero price until freight/duty/insurance are added |
| AC-6f | Prompt value entered: −5 / 0 / 600 / 12.3456789 | Submit (a) | −5 refused (below-cost offered); 0 refused (suggests pass-through); 600 refused; 12.3456789 stored as 12.345679 |
| AC-7 | Price 2.50 < cost 3.00 | Link | Prompt includes **Allow below cost** |
| AC-7b | Below-cost chosen without exact `CONFIRM`, blank reason, or reason > 200 chars | Submit | Refused; nothing applied |
| AC-7c | With `CONFIRM` + reason | Submit | Negative markup, `'belowcost'`, `belowCostReason` stored; sell = catalogue price on landed |
| AC-7d | Operator types `-12.5` keystroke by keystroke after focusing a field showing 20 | Typing, then `change` | **One** prompt, on change; cancel restores 20 (the focus-captured value); `mkpSrc` unchanged |
| AC-7e | Markup ≤ −100 | Typed (prompt) and at save | Refused in the dialog; `vQte()` error naming the line |
| AC-8 | Below-cost line saved, then re-saved unchanged | Save ×2 | One event (`below_cost_set`); value or reason changed → a second event; removed-before-save line or failed save → none; Cloud-created quote → logged after the id exists; **no log stamp is persisted** |
| AC-9 | Line with `mkpSrc` (or post-feature linked), blank/non-numeric Mkp | `vQte()` | Error naming the line; not saved |
| AC-9b | Plain manual line (no `lid`/`mkpSrc`), blank Mkp | `vQte()` | Passes; inherits quote-level |
| AC-9c | Typing a markup into a plain unlinked line | Type | `mkpSrc` **not** stamped; can still be blanked to inherit |
| AC-9d | Legacy v2.9.105 linked line (has `lid`, no `mkpSrc`, no `lidPrice`), blank Mkp, even after typing and clearing | `vQte()` | **Not** blocked |
| AC-9e | Plain line, markup typed −12, then Save in the same gesture | `vQte()` | Blocked: negative needs a reason (the prompt is async, the check is not) |
| AC-9f | Legacy saved quote with a negative markup, re-saved unchanged / after changing that value | `vQte()` | Unchanged → not blocked; changed → blocked |
| AC-9g | Post-feature linked line whose Pass-through was ticked then unticked with an unusable snapshot (blank Mkp) | `vQte()` | Blocked |
| AC-9h | P-governed line with markup 600, −100, −150; and a pass-through line | `vQte()` | 600/−100/−150 blocked; pass-through exempt from rule (1) |
| AC-10 | Saved quote with catalogue/manual/below-cost lines | `saveQte()` → reopen | `mkpSrc`, `belowCostReason` present; `lidPrice` present on linked lines; a legacy line has **no** `mkpSrc`/`lidPrice`/`belowCostReason` key (assert on `saveQte()` output) |
| AC-10b | Unlink: `'catalogue'` / `'manual'` / `'belowcost'` / pass-through lines | Unlink | `lid*` + `lidPrice` cleared, `markup` kept; `mkpSrc` removed only for `'catalogue'`; others (and `passThrough`) kept; Unlink tooltip text updated |
| AC-11 | Legacy linked line (no `lidPrice`), unchanged catalogue price | Re-open | **No** price-drift badge |
| AC-11b | `'catalogue'` line, catalogue price changed | Re-open | Drift badge mentions price; **both** cost+price drift → one message; no automatic change |
| AC-11c | `'manual'`/`'prompt'`/`'belowcost'`/pass-through line, price changed | Re-open | No price-drift badge |
| AC-12 | Refresh a `'catalogue'` line, new price usable | Refresh | Cost/CBM/snapshot refreshed **and** markup re-derived **and** `lidPrice` updated |
| AC-12a | Refresh a `'catalogue'` line, new price unusable or below cost; operator cancels the prompt | Refresh | **Nothing is modified** (cost, CBM, snapshot, markup, `lidPrice` all as before) |
| AC-12b | Refresh a `'manual'`, `'prompt'`, `'belowcost'`, pass-through or legacy line | Refresh | Markup untouched; **`lidPrice` not written** (a legacy line still has none) |
| AC-13 | Below-cost line (`'belowcost'`, or a legacy line with a negative markup) on an Accepted quote | Promotion block | Not queued |
| AC-14 | Change `mkpSrc` / `belowCostReason` / `markup` in the editor, then Customer quote | Click | Unsaved-changes prompt appears |
| AC-15 | Fixed legacy quote fixtures | `cQte()`, `qteCustomerModel()` | Equal to hard-coded golden values; no new fields on the customer model |
| AC-16 | Mutations: derivation reverted; `qteAskMarkup` fallback restored; save backstop removed; negative-needs-reason rule removed; grandfather check removed; `CONFIRM`/reason/200-char checks removed; carry list dropped; `lidPrice` dropped from `QTE_LINK_KEYS`; absent-`lidPrice` guard removed; below-cost promotion exclusion removed; typed-wins (002) reversed; unlink removing `mkpSrc` for non-`'catalogue'`; drift suppression for non-catalogue removed; Refresh atomic guard removed; Refresh writing `lidPrice` for legacy lines; `change`→`input` prompt; focus-capture restore removed; event dedupe removed; synchronous untick derivation removed | Suite | Each fails exactly its predicted test(s) |
| AC-17 | Linked `'catalogue'` line, Pass-through ticked | Tick | `passThrough` true, `markup` 0, `mkpSrc`/`belowCostReason` removed, `lidPrice` kept; a later Refresh leaves the markup untouched |
| AC-17b | Post-feature linked line, Pass-through unticked, snapshot usable | Untick | **Synchronous** derivation from `lidPrice`/`lidCost`: markup set, `'catalogue'`; the function remains synchronous (called without `await` in a sync test) |
| AC-17c | AC-17b with an unusable snapshot | Untick | Markup blank; no prompt; save blocked until a value, pass-through or below-cost is chosen |
| AC-17d | Non-post-feature line, Pass-through unticked | Untick | As `REQ-QTE-007` defines |
| AC-17e | Non-zero markup typed on a pass-through line | Type | `passThrough` cleared; `'manual'` only if post-feature linked |
| AC-18 | Below-cost reason entered | Dialog / render / documents | Notice shown; > 200 chars refused (dialog and `vQte()`); rendered through `san()` (HTML in the reason is escaped); reason text absent from the customer document and the internal costing sheet |
| AC-19 | Documentation | Build-gate | `AI_SYSTEM_PROMPT` test asserts the new substrings including the corrected event/Cloud statements; `docs/user-guide.md` updated |
| AC-20 | Mkp input | Real browser (Playwright) | `step` any, a negative value is not `:invalid`, a 6 dp value is readable, `title` reads correctly for each state |

---

## 5. Testing approach
Follow the QTE-004/005/006/007 harness conventions: `qtMirror()` before anything calling `syncQLFromDOM()` (mock inputs are never populated from `cQL`); `testAsync` for async tests; **`qteAskMarkup()` is the one function tests replace**, and `qtFx()` stubs it with a default exactly as it stubs `qteAskRate()` — otherwise a test that reaches the real modal hangs silently; reset `qf-mkp`, `qf-insRate` and every new per-line mock input in `saveQteSetup()`. **Converting `qteAddFromCatalogue()`'s `forEach` to a `for` loop to `await` the prompt means every `return` becomes `continue`** (documented in `CLAUDE.md`); `qlPassThrough()` stays synchronous (D8). Every existing `qtItems()` fixture has `price = 2 × cost`, so every newly linked line now derives 100% instead of the 15% default; the SPEC enumerates every existing test that changes (sell/total assertions for linked lines, and assertions that a linked line gains no `markup` key). The CONFIRM+reason dialog, `change`-vs-`input`, `min`/`step`/width and the title text are not observable in the mock DOM, so a **real-browser Playwright check is mandatory at build-gate**. The `fmtN(` call-count guard must be re-checked.

---

## 6. Gate process
requirements-gate → SPEC → spec-gate → build-gate, confirmatory until clean; `schema-migration-reviewer` (no schema change expected), `security-gate` before release (prompt text via `san()`).

---

## 7. Tracker / known-gaps updates on completion
New REQ row in `docs/requirements-tracker.md` and the Notion tracker. Gaps to log: **(a)** the catalogue stores `price` and `cost` only — no per-item default markup or pass-through flag; **(b)** a catalogue price change never updates an existing quote (drift notice only); **(c)** AI-created and RFQ-derived lines still silently inherit the quote-level markup; **(d)** the below-cost override is a deliberate-action gate, not access control; **(e)** printed unit prices can differ from the catalogue price by rounding (D2); **(f)** below-cost lines remain Accept-able and convertible without a customer document ever being generated; **(g)** a line with `'prompt'`/`'manual'`/`'belowcost'` provenance can no longer be returned to inherit after Unlink; **(h)** legacy quotes with a negative markup are grandfathered only while unchanged; **(i)** the quote-level Markup % field and `qt-mkp-disp` still show the quote default although every governed line overrides it — accepted; **(j)** the price-history panel shows markup to 1 dp while 6 dp is stored.

---

## 8. GDPR and FPM-domain flags
**GDPR: LOW, with enforced controls (not an unenforced notice).** A new free-text `belowCostReason` is stored in localStorage, in the quote's `lines` jsonb (transmitted to Supabase when Cloud Data is configured) and echoed into `DB.events` (local only). It is an internal commercial justification. Controls are requirements, not text: the in-dialog notice, the 200-character cap, `san()` on every rendering, exclusion from every document and webhook (REQ-QTE8-016, AC-18). `AI_SYSTEM_PROMPT`'s statements that events contain "no personal names" and are "never transmitted externally" (`index.html:13137`–`13138`) are corrected in the same change (REQ-QTE8-012), because the reason is operator-entered free text in an event summary and is separately stored in the synced `lines`. **`SEC-GAP-022` (no erasure path on Cloud Data) applies:** personal data typed into a reason would persist with no deletion route — the reason for the notice and the cap. **FPM domain: YES, direct revenue impact.** What it fixes: quotes priced with no catalogue margin. What it makes more visible: **a wrong catalogue `price` now drives quote prices** (previously the quote-level 15% masked it). What it does not prevent: a stale markup (REQ-QTE8-008 surfaces, never corrects); an operator misreading *markup on cost* against *margin on price* (labelled, D1); a deliberately below-cost line reaching a buyer after a single acknowledgement; Accepting/converting a below-cost quote without generating the customer document.

---

## 9. Self-review (author — NOT independent)
**Re-verified against the live file in v2 and re-checked for v3:** `qteApplyLink` (`index.html:15293`, copies cost only), `qteEffectiveMargin` (`:15080`), `qteAddFromCatalogue` (`:15445`), `qteLinkExisting` (`:15468`), `qteUnlink` (`:15481`), `qteRefreshLine` (`:15486`), `qteDrift` (`:15348`), `qteLineInfoHtml` (`:15359`), `qteAskRate` (`:15429`), `QTE_LINK_KEYS` (`:15287`), `QTE_MKP_KEYS` (`:15290`, conditional carry `:15758`), the Mkp input (`:15561`), `syncQLFromDOM` (`:15314`–`:15328`), `qlPassThrough` (`:15330`), `vQte` (`:15719`), the `saveQte()` literal and carry loops (`:15739`–`:15759`), the promotion block (`:15891`–`:15940`), `ordAdminOverride` (`:3625`), `logEv` (`:4715`), `qteFormSnapshot` (`:16531`), `liHistMilli` (`:8357`), `qteIsLinked` (`:15268`), `AI_SYSTEM_PROMPT` event statements (`:13137`–`:13138`). **Not verified / weaknesses:** real-browser behaviour (blur→change→Save ordering, `min`/`step`/width); the exact transient capture/restore handlers; the `markupLoaded` grandfather mechanism needs `editQte()` wiring the SPEC must specify; price-history versioning (a derived markup versions a line the first time it is saved — SPEC states the expected `history` entry). **No independent review of v3 has run.**

---

## 10. Disposition of requirements-gate round 1 findings (against `REQ-QTE-007` v2)
**B1** precision/display → D2. **B2** link-existing → REQ-QTE8-002. **B3** discriminator → D3 + REQ-QTE8-006/008. **B4** persistence → REQ-QTE8-007. **B5** drift → REQ-QTE8-008. **B6** below-cost override → D6, REQ-QTE8-005. **B7** promotion → REQ-QTE8-009. Advisories A1–A10 carried as in v1 (informal pass-through convention; AI/RFQ lines → gap (c); blank markup → `REQ-QTE-007`; snapshot → REQ-QTE8-010; unlink survivors → REQ-QTE8-007; key-absence on `saveQte()` output → AC-10; golden fixtures → AC-15; harness reset → §5).

## 10b. Disposition of the requirements-gate round on v2 (verdict FAIL, 9 blocking, 14 advisory; the factual claims were verified against the code before acceptance; operator decision 2026-11-29: "accept all")
**B1** (no concrete predicate; AC-9 vs AC-9d; negative-clause scope and the immediate-Save bypass; raw `lid`) → D3 predicate P(l) via `qteIsLinked`, REQ-QTE8-006 rules (1)/(2) with the `markupLoaded` grandfather, AC-9–9h. **B2** (`mkpSrc` transitions) → D3b table. **B3** (restore source) → D7 focus capture + `onchange`. **B4** (prompt value range; CONFIRM bypass) → D6 range, AC-6f. **B5** (typed-wins vs prompt precedence) → REQ-QTE8-002 precedence, AC-5/5c/5d. **B6** (log stamp needs a second write) → REQ-QTE8-005 event-dedupe design, `belowCostLoggedAt` removed, AC-8. **B7** (untick under-specified; async conversion) → D8, REQ-QTE8-013/014, AC-17–17e. **B8** (Refresh cancel/atomicity; `lidPrice` on legacy) → REQ-QTE8-008 atomic Refresh, AC-12a/12b. **B9** (GDPR mitigation unenforced; AI-prompt contradiction) → REQ-QTE8-016, REQ-QTE8-012, §8 (incl. `SEC-GAP-022`), AC-18/19. **Advisories:** A1 (false claim about the acknowledgement dialog) → removed, §3; A2 → AC-18; A3 (input attributes) → D2, REQ-QTE8-015, AC-20; A4 (float handling, tolerance, price = cost) → D1, AC-1c, AC-2; A5 (fixtures, `qtFx` stub, `for`/`continue`) → §5; A6 → AC-16; A7 (thin ACs) → AC-6d/6e/9h/19; A8 → REQ-QTE8-009; A9 → gap (j); A10 → gap (i); A11 → AC-6e; A12 (possibly real example prices) → **verified true and fixed**: every example figure replaced by synthetic ones in this REQ and in `REQ-QTE-007` v1/v2 and `REQ-QTE-008` v1/v2 (earlier commits retain the old figures — operator aware); A13 (stamp loss on pass-through tick) → moot, no stamp; A14 (cosmetics) → fixed.
