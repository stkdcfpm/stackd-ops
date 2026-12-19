# REQ-QTE-010: Quote margin guard — a minimum margin, a live margin indicator, and a typed justification for any non-pass-through line below it

**Status:** v1 — DRAFT, not yet gated. Self-review in §9 is **not** a substitute for `requirements-gate`. Run `node scripts/check-req-citations.js docs/REQ-QTE-010-v1.md` before submission.
**Priority:** high — revenue protection at the point of quoting. Follows `REQ-QTE-007` (v2.9.108, the safety net found after a quote went out at supplier cost) and `REQ-QTE-008` (catalogue-derived markup, below-cost override). Those stop *zero* and *negative* margins being sent silently; nothing yet stops a **low** margin, and the zero-margin check is a tick-box with no reason.
**Type:** change to the Quote editor, the Settings screen and the customer-quote gates. `index.html` and `tests/run.js` only. **No Supabase migration** (new per-line keys ride in the existing `lines` jsonb; the floor is a local Settings value). Version target: the next free version after `main` (v2.9.127 at the time of writing).
**Depends on / does not duplicate:** `REQ-QTE-007` (pass-through flag, `nm:`/`bc:` warnings — replaced by this REQ, §2.4), `REQ-QTE-008` (`belowCostReason`, `qteReasonCheck()`, the reason-logging pattern). **Forward link:** `REQ-RBAC-001` (v3.0) replaces the single-operator "typed reason" with per-user permission and approval; this REQ is designed so that step is a swap, not a rewrite (§2.9).

---

## 1. Problem (verified against `index.html` on `main`, v2.9.127)

- **Zero margin = a tick-box.** `qteCustWarnings()` pushes an `ack`-level `nm:<i>` warning for a non-pass-through line whose effective markup is exactly 0 and a `bc:<i>` warning below 0 (`index.html:17743-17744`). Ticking it needs no reason and leaves no record of why.
- **It only fires when the customer document is generated.** A quote can still be saved, marked Sent or Accepted, and converted to a Purchase Order without that dialog opening (`QTE-GAP-009`).
- **Low margin is not checked at all.** There is no minimum-margin setting. A line at 2% margin goes out silently. The only "bands" in the app (20% / 10%) are cosmetic and live in the Line Item history modal (`liHistBand()`, `index.html:9182`).
- **The editor shows markup, not margin.** The operator prices in *markup on landed cost* (`qt-mkp-disp`, `index.html:3249`; per-line Mkp input); the equivalent margin on price is only in a tooltip. The business and the dashboard talk in margin, so a 15% markup (13.0% margin) is easy to misread — the user guide already warns about this.
- **What is already right:** below cost needs `CONFIRM` + a typed reason, stored on the line and logged (`belowCostReason`, `below_cost_set`, `qteReasonCheck()`, `index.html:16399`, `:17170`). This REQ extends that proven pattern to low and zero margin.

## 2. Requirements

### REQ-QTE10-001 — A minimum margin, set once in Settings
A new Settings field **Minimum quote margin (%)**, stored as `AS.minMarginPct` (a number; **absent means 10**, the operator's decision of 2026-12-19). It is resolved live (never snapshotted onto a quote), so raising it flags existing quotes at the next gate rather than rewriting them. Validation on Settings save (`saveCfg()`, `index.html:14947`): a blank, non-numeric, negative or ≥ 100 value is rejected with a message and the previous value kept; **0 is allowed** (it means "only zero and negative margins need a justification"). `AS` is rebuilt from a whitelist in `saveCfg()` and restored in the backup-restore path, so the field must be added to **`saveCfg()`, `rCfg()`, the restore path and the Settings form** (the exact pitfall `REQ-QTE-005` documents for `priceBasis`/`quoteTerms`); a backup lacking the key restores as the default 10. `AS` is local-only (`K.as`) — never Cloud- or Sheets-synced.

### REQ-QTE10-002 — One margin definition: margin on the selling price, from the existing markup
A line's **margin %** is `(sell − landed) ÷ sell`, which for the engine's `sell = landed × (1 + m/100)` is **`m ÷ (100 + m) × 100`**, where `m` is the line's *effective markup* from the existing `qteEffectiveMargin(line, quoteMarkup)` (`index.html:16185`). Nothing about pricing changes: this is a read-only view of the numbers the engine already produces. A single helper (working name `qteLineMargin(l, quoteMarkup)`) is the **only** place the formula lives; the badge, the gates, the warnings and (later) the report and dashboard call it. **Comparisons use integer thousandths of a percent** (the `liHistMilli()` rule, `index.html:9091`), never float subtraction, so a line at exactly 10.000% is not flagged and 9.999% is. A line is **sub-floor** when it is not pass-through, has a cost basis and a positive selling price, and its margin is **≤ 0 or below the floor** (so a floor of 0 still catches zero and negative margins). Lines with no cost basis or a zero selling price have an undefined margin and are **not** flagged by this guard (the existing `noCost`/`zeroPrice` warnings still apply). Pass-through lines (`passThrough`, `REQ-QTE-007`) are **always exempt**.

### REQ-QTE10-003 — A live margin indicator in the quote editor
Each line's Markup cell shows, under the input and the Pass-through checkbox, a small badge with the **margin %** (and the markup it comes from), updated live as the operator types (the `calcQte()` path), in one of five states: **OK** (at or above the floor); **Low — needs a reason** (sub-floor, unjustified: red); **Justified** (sub-floor with a valid reason: amber, the reason in the tooltip, shown through `san()`/`textContent`); **Pass-through** (grey, exempt); **n/a** (no cost basis). The totals strip gains a **Margin** figure beside the existing Markup figure: the *whole-quote* margin `(sellUSD − costBasis) ÷ sellUSD`, where `costBasis = totalLanded + overhead + freightLine` (overhead and a separate freight line are passed through at cost, `qteSellTotals()`), shown for information and **not gated**. The badge sits inside the existing Mkp cell (no new column), so the 15-column grid and its `colspan="15"` history row are unchanged.

### REQ-QTE10-004 — Justification: a typed reason, bound to the markup it justified
A sub-floor line is justified by a typed **reason**, collected in a dialog (overlay placed **after** `#ov-qt`, the z-index rule) opened from the badge ("Justify…") or from a gate message. The dialog is a single async function, **`qteAskJustify(ctx)`**, the one function tests replace (the `qteAskMarkup()` pattern, `index.html:16615`), and is reset on every open. Rules: **1–200 characters is the existing limit; this REQ adds a minimum of 10 trimmed characters** (a speed bump against "ok", not a guarantee); no `CONFIRM` typing (that gate stays for below-cost); the dialog says not to enter personal data. Stored on the line as **`lowMarginReason`** and **`lowMarginMk`** — the effective markup at the time of justification. **A reason is valid only while the line's effective markup still equals `lowMarginMk`**: any change that leaves the line sub-floor needs a fresh reason (this stops "justify at 8%, then cut to 1%"). If the margin later reaches the floor the reason is ignored (kept, not deleted). A below-cost line's existing `belowCostReason` (REQ-QTE-008) **also counts as justification** for the same line and is unchanged. No prompt appears while typing (no per-keystroke dialogs); the badge simply turns red.
**Logging (idempotent, after a successful save):** one `low_margin_justified` event (entity type `quote`, actor `operator`) per line per distinct (markup, reason), summary containing the quote number, line number, margin % and the reason — mirroring `below_cost_set` (`index.html:17170`), so a re-save never duplicates it. A line removed before save, or a failed/cancelled save, logs nothing.
**Persistence:** `lowMarginReason`/`lowMarginMk` are added to `QTE_MKP_KEYS` (the carry list that is **separate from `QTE_LINK_KEYS`**, `REQ-QTE-007`), written **conditionally** (a legacy line must never gain `undefined` keys), and — being markup-intent keys — survive Unlink. `saveQte()`'s line literal is a whitelist, so a key not carried is silently dropped on every save.

### REQ-QTE10-005 — Where it is enforced: three release points, not every save
A guard that blocks every save would stop the operator working, and one that only warns teaches click-through. Draft work stays free; the gates are the moments a quote leaves the operator's hands:
- **(a) Saving as Sent or Accepted.** `vQte()` rejects, naming each line, its margin and the floor, when the saved status is `Sent` or `Accepted` **and** the line is unjustified sub-floor **and** (the quote is entering that status — its stored status differs — **or** the line's effective markup differs from the value it loaded with). Unchanged lines of a quote that was already Sent/Accepted are **grandfathered** (the `markupLoaded` precedent, `index.html:17009`): re-saving a typo fix on a long-Accepted quote is not blocked. `Draft`, `Declined` and `Expired` saves are never blocked by this guard.
- **(b) Generating the customer document.** In `qteCustWarnings()`, an unjustified sub-floor line is a **`block`**-level warning ("Line N margin x.x% is below the y% minimum — open the quote and justify it, or mark it Pass-through"); a justified one is a non-blocking **`warn`** showing the reason (shown through `san()`, never printed on the document). This **replaces** the `nm:`/`bc:` `ack` keys of `REQ-QTE-007`. It applies to **every** quote, legacy included — generating the buyer-facing document is the release moment, and it is the only gate legacy Accepted quotes meet.
- **(c) Converting to a Purchase Order.** `qteToPoConvert()` (`index.html:17564`, already Accepted-only) shows a **soft confirmation** listing any unjustified sub-floor lines; declining aborts, accepting proceeds. It is not a hard block because gate (a) already governs new Accepted quotes and a hard block would strand quotes accepted before this version.
`qteCustGenerate()` re-evaluates the blocks itself (the disabled button is not the only gate), as it already does.

### REQ-QTE10-006 — Pass-through stays the exemption
Unchanged: ticking Pass-through (`qlPassThrough()`) exempts a line; unticking returns it to this guard. A line cannot be made exempt any other way. Pass-through is not a justification and does not need a reason.

### REQ-QTE10-007 — Existing quotes unchanged
No migration, no backfill, no price changes: `cQte()` and `qteCustomerModel()` are byte-identical on every existing quote (asserted against pinned literals captured from the unmodified app). The only differences an existing quote can show are the new badge and the gate behaviour above.

### REQ-QTE10-008 — A shared margin helper, ready for the report
`qteLineMargin()` and the floor lookup live in one place and take plain inputs, so `REQ-RPT-004` (the item margin & markup report) and the dashboard/AI margin fix (separate, later) can adopt the same definition instead of creating a fourth. Those consumers are **out of scope** here.

### REQ-QTE10-009 — Built so per-user permissions (v3.0) are a swap
The justification record (`lowMarginReason`, `lowMarginMk`, the logged event) names *what was justified and why*; the actor is today the literal `'operator'`. `REQ-RBAC-001` will attribute it to a real user and add approval for out-of-limit margins. This REQ therefore keeps the *decision* ("is this line sub-floor and justified?") in one function, `qteLineGuardState(l, quoteMarkup)` returning `{state, margin, floor}`, so a future permission check wraps that function and does not touch the UI.

### REQ-QTE10-010 — Documentation
`AI_SYSTEM_PROMPT` (the floor, the badge, the three gates, pass-through exemption, below-cost vs low-margin reasons; **no apostrophes** inside its single-quoted strings), `docs/user-guide.md` (Quotes and Settings), the Settings field help text, the in-app changelog, the three version strings, `docs/version-history.md`, `docs/known-gaps.md`, `docs/requirements-tracker.md`, the Notion tracker, `CLAUDE.md`, `STACKD_CONTEXT.md`.

---

## 3. Explicitly out of scope
Per-supplier, per-category or per-buyer floors; approvals, roles or "who may justify" (→ `REQ-RBAC-001`); a hard block on PO conversion; gating Draft/Declined/Expired saves; a quote-level floor (the whole-quote margin is shown, not gated); margin guards on invoices (invoices already have the cost-basis gate, `INV-GAP-006`); changing the dashboard tile, the AI `get_kpis` figure or the new report (separate REQs); changing any price; editing a justification's text after it is stored (re-justify instead).

## 4. Acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | No `AS.minMarginPct` | Floor resolved | 10 |
| AC-1b | Settings: `12` / `0` / `''` / `abc` / `-1` / `100` | Save | `12` and `0` persist; the other four are rejected with a message, previous value kept; a backup lacking the key restores as 10 |
| AC-2 | Markup 15 | Margin | 13.043% (= 15 ÷ 115) |
| AC-2b | Markup 11.1111, floor 10 | Compare in thousandths | Margin 10.000 → **not** sub-floor; markup 11.11 → 9.999 → **sub-floor** |
| AC-2c | Floor 0 | Lines at markup 0 and −5 | Both sub-floor; a line at markup 1 is not |
| AC-3 | Pass-through line; no-cost line; zero-sell line | Guard state | Pass-through → exempt; the other two → n/a, never flagged |
| AC-4 | Editor open | Operator types a markup | Badge shows margin % and the correct state live; the Margin figure in the totals strip updates; no dialog opens while typing |
| AC-5 | Sub-floor line, reason of 9 / 10 / 200 / 201 trimmed characters | Justify | 9 and 201 rejected with a message; 10 and 200 accepted; `lowMarginReason` and `lowMarginMk` stored |
| AC-5b | Justified line, then markup changed and still sub-floor | Guard state | Unjustified again (reason bound to `lowMarginMk`); changed to ≥ floor → ignored, not deleted |
| AC-5c | Below-cost line with `belowCostReason` | Guard state | Justified (REQ-QTE-008 flow unchanged) |
| AC-6 | Draft quote, unjustified sub-floor line | Save as Draft / Declined / Expired | Saves, no error |
| AC-6b | Same | Save as Sent or Accepted | Rejected, naming the line, margin and floor; justify → saves |
| AC-6c | Quote already Accepted, line unchanged, unjustified sub-floor | Re-save | Saves (grandfathered); edit that line's markup (still sub-floor) → rejected |
| AC-7 | Unjustified sub-floor line | Customer-document dialog | `block` warning; Generate disabled and re-checked at generate time; a pass-through-only low line does not block |
| AC-7b | Justified sub-floor line | Customer-document dialog | Non-blocking `warn` with the reason; reason never in the generated HTML |
| AC-7c | Legacy quote with an explicit 0% line | Customer-document dialog | `block` until justified or flagged pass-through; no `nm:`/`bc:` ack keys remain |
| AC-8 | Accepted quote with an unjustified sub-floor line | `qteToPoConvert()` | Confirmation lists the lines; Cancel aborts with nothing created; OK proceeds |
| AC-9 | Re-save after a justification | Events | Exactly one `low_margin_justified` event; a failed save or removed line logs none; re-justifying with a different reason logs a new one |
| AC-10 | Legacy line, saved quote | `saveQte()` output | No `lowMarginReason`/`lowMarginMk` keys; Unlink keeps the reason on a justified line |
| AC-11 | Pinned legacy fixtures | `cQte()`, `qteCustomerModel()` | Equal to literals captured from the unmodified app; no new model fields |
| AC-12 | Reason containing `<img onerror=…>` | Badge tooltip, dialog, warning text, event | Rendered as text everywhere |
| AC-13 | Mutations: floor ignored; milli-compare replaced by float; pass-through exemption removed; gate (a)/(b)/(c) each removed; grandfathering removed; reason-binding removed; min-length removed; carry list dropped; event de-dup removed | Suite | Each fails exactly its predicted tests |

## 5. Testing approach
Follow the QTE-004…008 conventions: `qtMirror()` before anything that syncs; `testAsync`; **`qteAskJustify()` is the one function tests replace**; reset every new mock input (`ql-…`, the Settings field, the dialog fields) in the shared setup; golden pricing literals captured from the **unmodified** app and pinned with `qsWithQR()`-style explicit rates; fixtures must be **synthetic** (never a real buyer, quote number or supplier price — the repo is public). The existing `nm:`/`bc:` tests are replaced deliberately and listed in the SPEC. A **real-browser Playwright check** is a build-gate item (badge states, dialog, the three gates, the Settings round-trip), run against a scratch copy of `index.html` with only the login overlay removed — never guess the password.

## 6. GDPR and FPM-domain flags
**GDPR: LOW, decided.** A new free-text `lowMarginReason` (≤200 chars) is stored in the quote's `lines` jsonb (transmitted to Supabase when Cloud Data is configured) and echoed into `DB.events` (local-only). The dialog tells the operator not to enter personal data; it is never printed on any document or sent to a webhook. **FPM: YES.** It changes no price; it adds friction before a thin line is released. What it does **not** do: stop a determined operator typing a meaningless 10-character reason (that needs `REQ-RBAC-001`); gate Draft saves; or protect quotes accepted before this version beyond gate (b).

## 7. Decisions recorded (operator, 2026-12-19) and defaults chosen by the author
Operator: **10% floor; guard first, then the item margin report; pass-through exempt; zero/low margin needs justification, not a tick; per-user overrides become a separate v3.0 REQ.** Author defaults, open to change at the gate: gates at Sent/Accepted saves, document generation and PO conversion (soft); grandfathering of unchanged lines on already-Sent/Accepted quotes; 10-character minimum reason; margin measured on selling price off the existing landed-cost markup.

## 8. Tracker updates on completion
Requirements tracker and Notion rows; known gaps: **the zero-margin acknowledgement of `QTE-GAP-009` is superseded** (the gate now also covers saving as Sent/Accepted); new gaps to log when real — a typed reason is not an approval; PO conversion is a soft gate; the floor is global (no per-supplier floors); legacy Accepted quotes are only caught at document generation.

## 9. Self-review (author — NOT independent)
Verified against current `main` this session: `index.html:17743-17744` (`nm:`/`bc:`), `:16185` (`qteEffectiveMargin`), `:9091` (`liHistMilli`), `:16399` (`qteReasonCheck`), `:17170` (`below_cost_set` logging), `:16615` (`qteAskMarkup`), `:17564` (`qteToPoConvert`), `:3249` (`qt-mkp-disp`), `K.as` local-only. **Not verified:** the exact `saveCfg()`/restore-path line numbers after `main`'s 119 recent commits (the SPEC must re-measure); how many existing tests assert the `nm:`/`bc:` ack keys; real-browser behaviour. **Known weaknesses:** a typed reason is only a speed bump on a single-operator app; the grandfathering rule is a judgement call; PO conversion is soft. No independent review has run.
