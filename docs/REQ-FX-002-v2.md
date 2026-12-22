# REQ-FX-002: Historic FX rate record — dated rate snapshots, rate-on-date lookup, and rollback of the live rate set

**Status:** v2 DRAFT, not gated (v1 + operator decisions F1-F3 of 2026-12-22, §8). Raised by the operator 2026-12-22 while deciding `REQ-RPT-004` D3: "poll the fx prices at least weekly to hold a historic view so we can roll things back where required".
**Priority:** LOW today (see §7). Not a dependency of `REQ-RPT-004` v1.
**Type:** new local store plus pure lookup helpers plus a small Settings panel. `index.html` and `tests/run.js` only. No Supabase migration in v1 (decision F1).
**Related:** `FX-GAP-001` (v2.9.126, hardened live fetch), `MTD-GAP-002` (`toGBP()` uses the configured rate at export time, not the invoice-date rate), `PROC-GAP-002/003` (EUR/NGN/GHS convert 1:1), `QTE-GAP-006`.

## 1. Problem (verified against the working branch, v2.9.128)
- Only one rate set exists: `QR` (`fxGBPUSD`, `fxGBPRMB`, `fxGBPBBD`, ...) plus `st_qr_ts` / `st_qr_src` for when and from where (`index.html:18217`). `saveRates()` and `fetchLiveRates()` overwrite it; the previous values are gone.
- `toGBP()` (`index.html:6508`) and `toDisp()` (`index.html:6567`) always convert at the current `QR`, so any multi-currency figure silently changes whenever rates change (`MTD-GAP-002`).
- A bad fetch or a typo cannot be rolled back. FX-GAP-001 added a 10% jump confirm and all-or-nothing writes, but a confirmed bad value is still unrecoverable.

## 2. The constraint that shapes the design (be honest about it)
**There is no server. Nothing can poll weekly while the app is closed.** The app can only record a rate when someone opens it. Three consequences:
1. A weekly record will have **gaps** whenever the app is not opened for more than a week.
2. A gap can be **filled after the fact** only if a source offers historical rates by date. Frankfurter (ECB) publishes per-date history for the ECB currency set, which would cover USD, CNY, GBP and EUR; this is **unverified here** (the build sandbox blocks the host, and browser CORS for it is already listed as unverified in `FX-GAP-001`). The gate must verify it before the design depends on it.
3. **BBD is a fixed peg** (`FX_BBD_PER_USD`, 2.00), never fetched, so it needs no history. **NGN and GHS are not ECB currencies**; they can only ever be manual entries (`PROC-GAP-002/003`).

## 3. Requirements

### REQ-FX2-001 — An append-only dated snapshot store
`st_fx_hist` (local, in the backup/restore set) holds `{date: 'YYYY-MM-DD', kind: 'fetched'|'manual'|'backfilled'|'peg', source, rates: {USD, CNY, BBD, ...}}` entries, **one per calendar date at most** (a later entry for the same date replaces only if its `kind` is a manual correction; otherwise it is ignored), never edited in place, never deleted except by an explicit operator "clear history" with confirm. Rates are stored as the same base the live `QR` uses so there is no second convention. Every value finite and > 0 (same validators as `fxParseFrankfurter`/`fxParseCurrencyApi`).

### REQ-FX2-002 — When snapshots are taken
(a) After every **successful** `fetchLiveRates()` and every `saveRates()` (a manual save is recorded as `manual`), automatically, same all-or-nothing rule. (b) On app load, if the newest snapshot is **more than 7 days old** and a live fetch is possible, offer one fetch (never an unprompted background write that changes `QR`; recording a snapshot does **not** change `QR`). (c) On demand, **backfill a date or range** from a historical source where available (REQ-FX2-005). A "weekly" cadence is therefore best-effort and stated as such on screen ("last snapshot N days ago").

### REQ-FX2-003 — Rate lookup on a date, never silently current
A pure function `fxRateOn(cur, date)` returns the rate from the **latest snapshot on or before `date`** and its age in days. If no snapshot exists on or before the date it returns `null` with a reason; **it never falls back to the current `QR`**. Callers must show the age when it exceeds 7 days.

### REQ-FX2-004 — Rollback: apply an earlier rate set to `QR`
A Settings list of snapshots with **Apply to current rates** (confirm dialog showing old and new values, same 10% jump wording), which writes `QR`/`st_qr_ts` exactly as `saveRates()` does and records itself as a `manual` snapshot dated today. This is the "roll back" the operator asked for. It changes quote prices that inherit the current rate (existing, documented behaviour); the dialog says so.

### REQ-FX2-005 — Backfill (only if verified)
For a requested date range, fetch historical rates for the ECB currencies from the verified source, record them as `backfilled`, skip dates already held, cap the range (for example 400 days per request) and make **one request per range**, not per day. Failure leaves history untouched and says why (reuse `_aiParseFail`-style reasons: network, HTTP status, shape). If the verification in §2 fails, this requirement is dropped and the design is manual plus opportunistic only.

### REQ-FX2-006 — Existing behaviour does not change
`toGBP()`, `toDisp()`, the dashboard, quotes, the MTD export and every report keep converting at the current `QR`. **No existing figure moves in this version.** Consumers opt in later, one at a time, each with its own REQ (first candidate: `REQ-RPT-004` v2 converting at invoice-date rates; second: the MTD export, `MTD-GAP-002`, which needs the operator's accountant to confirm the acceptable HMRC conversion method before any change; this REQ is not tax advice).

## 4. Data flow and GDPR
Exchange rates are public, non-personal data. Backfill sends a date range to the same rate hosts already in use; nothing about the business or its customers. `st_fx_hist` is local, grows by about 52 small entries a year, and is added to backup/restore (`doImport()` must validate and drop malformed entries like `AS.minMarginPct`).

## 5. Decisions (answered 2026-12-22: F1 local-only now plus a v3.0 requirement; F2 yes; F3 yes)
| ID | Question | Recommendation |
|---|---|---|
| F1 | Local-only store, or Cloud Data (new Supabase table, migration, `schema-migration-reviewer`)? | **Decided: local-only now; Cloud-Data history is `REQ-FX-003` (v3.0, draft stub `docs/REQ-FX-003-v1.md`).** Disclose that two devices can hold different histories (same class as `DATA-GAP-003`). Revisit with v3.0. |
| F2 | Weekly snapshots plus per-date backfill, or daily backfill of dates actually needed? | **Decided: yes.** Weekly plus on-demand backfill; a conversion uses the latest snapshot on or before the invoice date, with age shown. |
| F3 | Is a rate more than 7 days stale at an invoice date acceptable for management reporting? | **Decided: yes** for management reports; **not** assumed for tax figures (§3, REQ-FX2-006). |

## 6. Acceptance criteria (draft)
- AC-1 A successful fetch and a manual save each add exactly one dated snapshot and leave older entries untouched.
- AC-2 A second entry on the same date is ignored unless it is a manual correction.
- AC-3 `fxRateOn(cur, d)` returns the latest snapshot on or before `d`, with age; before the first snapshot it returns `null`, never the current rate.
- AC-4 Applying a snapshot writes `QR` and `st_qr_ts`, requires confirm, records a `manual` snapshot, and a cancel changes nothing.
- AC-5 A malformed, non-finite, zero or negative stored entry is ignored by lookup and dropped on restore.
- AC-6 `toGBP()` and `toDisp()` outputs are byte-identical to v2.9.128 for the same `QR` (no existing figure moves).
- AC-7 Backfill (if kept): one request per range, existing dates skipped, failure leaves history untouched, host response shape validated.
- AC-8 Recording a snapshot never changes `QR`.

## 7. Risks and a blunt priority note
- **The evidence for need is thin.** The live data check of 2026-12-05 found all 9 active invoices in USD. Until a non-USD invoice exists, historic FX changes no figure the operator sees. This is the "interesting problem that is not yet moving the needle" pattern. Recommendation: log it, gate it when the first non-USD invoice or a real MTD conversion need appears, and build `REQ-RPT-004` first.
- **"Weekly polling" cannot be delivered literally** (§2). If a true unattended weekly record is wanted, that needs a scheduled job outside the browser (for example a free scheduled GitHub Action committing a rates file to a **public** repo, which is public data, or a Supabase scheduled function once Cloud Data is the system of record). That is an architecture decision for v3.0, not this REQ.
- **Scope creep:** rate-on-date invites converting everything. This REQ forbids it (REQ-FX2-006).

## 8. v1 -> v2 change map
Decision table updated (F1-F3 decided); status line; pointer to `REQ-FX-003`. No functional requirement changed.
