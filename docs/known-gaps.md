# Known Gaps — Post-Pilot Review

Items deferred from initial build. Review after pilot period before wider rollout.

---

## Display Currency (v2.9.46)

### CUR-GAP-001 — Aging Report mixes currencies unconverted *(Warning added v2.9.120; conversion still open)*
**Area:** `renderAgingReport()` (`index.html` ~4799-4883)
**Logged:** v2.9.46 (REQ/SPEC-CUR-001)
**Detail:** Sums `c.bal` across invoices with no `toGBP`/`toDisp` conversion — a buyer with invoices in more than one currency gets a silently-mixed total. Pre-existing, not introduced by the currency toggle; out of scope for CUR-001. Adopting `QR.displayCurrency` here would require adding conversion logic, not just a toggle-swap.

### CUR-GAP-002 — Buyer Statement report mixes currencies unconverted *(Warning added v2.9.120; conversion still open)*
**Area:** `renderStatement()`/`openStatement()` (`index.html` ~5239 onward)
**Logged:** v2.9.46 (REQ/SPEC-CUR-001)
**Detail:** Picks `cur = invRecs[0].cur||'USD'` (first invoice's native currency) and sums unconverted — same latent multi-currency bug as CUR-GAP-001, pre-existing, out of scope for CUR-001.

## Sync / Data Integrity

### SYNC-GAP-001 — pullAll() merges Sheets rows keyed by display header, never translated back to internal field names — corrupts every pulled record and silently breaks delete *(Fixed v2.9.47)*
**Fix (v2.9.47, REQ/SPEC-SYNC-001):** `unmapRec()` (inverse of `mapRec()`) reverses the header→internal field translation on every pulled record. For the 5 entities with no `id` column in Sheets (`li`, `sh`, `inv`, `po`, `cn`, plus `qt`), `pullAll()` now matches by business key (SKU/ref/num) instead of a permanently-absent `id`, via `findLocalMatchByBizKey()`. `mergePulledWithLocal()` generically preserves any field not tracked in `FIELD_MAPS` (a shallow-copy-then-overlay merge, not a maintained allowlist) — closing data-loss risk for `inv.type`, `li.priceHistory`/`invoiceRefs`, `co.enquiries`, `sup.ct`, `payments.invId`, and any other untracked field. `claimOnceMatcher()` prevents two Sheets rows sharing an accidental duplicate business key from both claiming the same local record's `id`. Went through 5 spec-gate rounds and 2 schema-migration-reviewer rounds — each round caught a genuine defect (a live-Sheet-header leak risk in an early `unmapRec()` draft, a missing credit-notes rewrite, a hardcoded field allowlist that silently dropped `inv.type`, the same untracked-field drop for `sup`/`payments`/`co`, and the duplicate-business-key identity collision). 24 new tests, full suite 384/384 pass.
**Area:** `handlePullEntity()` (`apps-script/Code.gs:253-278`), consumed by `sGet()`/`pullAll()` (`index.html:3215-3226`, `3331-3416`) — the two-way "⟲ Sync" Pull path
**Logged:** 2026-07-12 (found while investigating user-reported blank Supplier/Line Item/Shipment/Invoice records consuming `num` sequence numbers; corrected after further investigation showed a plain blank-record validation gap did not explain why the app's own delete buttons also failed to remove these records)
**Root cause, confirmed in code:** `handlePullEntity()` reads each Sheet row and returns it keyed by the **literal spreadsheet column header** (e.g. `{'SKU':'ABC123','Description':'Widget','Supplier ID':'sup-001'}`) — the same shape `mapRec()` (`index.html:3250-3262`) produces when *pushing* data out. But nothing reverses that transform on the way back in: `pullAll()`'s Invoices block (`3336-3361`, `DB.inv = invPulled.concat(invLocalOnly)`) and its `simpleEnts` block for Suppliers/Line Items/Payments/Shipments/Quotes/Contacts (`3390-3403`, `DB[dbKey] = sd.records.concat(...)`) both merge `sd.records` straight into `DB` as-is. Every internal field the rest of the app reads (`.id`, `.name`, `.desc`, `.sku`, `.ref`) is `undefined` on these pulled objects — the real data exists, just under the wrong property name (`rec['Description']` instead of `rec.desc`). `backfillRefNums()` then runs immediately after (`3405`) and assigns a fresh `num` to each of these malformed records, since they have no recognisable `num` either — consuming a sequence number for what looks like, and functionally is, a blank record in every list view.
**Why the built-in delete buttons don't remove them, not even locally (this is what disproved the earlier, shallower diagnosis):** each row's delete button is wired via raw string concatenation with no `san()` wrapper on this particular call — e.g. `onclick="delLI('" + li.id + "')"` (`index.html:4981`). Since `.id` is `undefined` on a pull-corrupted record, JS string concatenation coerces it to the literal text `"undefined"`, so the rendered handler becomes `delLI('undefined')`. Inside `delLI()`, `DB.li = DB.li.filter(function(l){ return l.id !== id; })` compares the record's real `l.id` (`undefined`) against the string `id` (`"undefined"`) — `undefined !== "undefined"` evaluates `true` (correction, 2026-08-22: an earlier draft of this entry described the comparison as `undefined !== ''`, implying a `san()`-escaped empty string; the real mechanism produces the literal text `"undefined"` instead — same practical symptom, different literal value, caught during independent review of `REQ-DATA-002`), so the record is *kept* by the filter for every one of these records. The confirmation dialog fires normally (it's just a message box, unaffected), giving the appearance that delete "ran," but the actual array filter never matches anything, so nothing is removed — not locally, and (separately, previously logged) not on the Sheet side either, since the delete-by-business-key request sent to Apps Script is built from the same missing `.id`/`.sku`/`.ref`.
**Contrast:** the one-way **"Import from Sheets"** button (`processImportRecords()`, `index.html:6522` onward) is unaffected — it explicitly reads by real header name (`r['Description']||''`, `r['SKU']||''`) and reverse-maps into the correct internal fields itself, and also skips blank name/desc/buyer rows. Only the two-way Pull (`pullAll()`/`handlePullEntity()`) is missing this translation step.
**Relationship to existing gaps:** supersedes this entry's original, shallower diagnosis (a suspected missing blank-record guard, analogous to `processImportRecords()`'s skip logic) — that framing didn't explain why the app's own delete buttons also failed silently, which only a field-name mismatch on `.id` explains. Still a sharper, more specific instance of the already-logged **SEC-GAP-011** ("`pullAll()` overwrites local records unconditionally — Sheets wins, no timestamp-based conflict resolution") — that gap is about conflict resolution; this one is about the pulled data being structurally malformed before it ever reaches the merge step.
**Fix, if/when built:** add a reverse-mapping step (inverse of `mapRec()`) in `pullAll()`/`sGet()` that translates each pulled record's header-keyed properties back into internal field names before merging into `DB`, for every entity routed through `handlePullEntity()`. Not yet built — deferred, doc-only per current scope.
**Interim workaround (no app code touched):** the in-app delete buttons cannot remove these records — don't rely on them for this specific case. Delete the malformed rows directly in the Google Sheet itself, and consider leaving "Pull from Sheets on load" unchecked (Settings) until the reverse-mapping fix ships, so the app stops re-ingesting malformed rows on every load. Once local records are genuinely clean (e.g. via a fresh Sheet-side cleanup), a Push (`syncAll()`) rewrites each Sheet tab from scratch (`Code.gs:118`, `130`) and is unaffected by this bug, since pushing uses `mapRec()` correctly in the forward direction.
**Residue cleanup (v2.9.57, REQ/SPEC-DATA-002):** the v2.9.47 fix above stopped *new* pulls from corrupting records, but records already corrupted before that fix shipped were never cleaned up — this is what the operator was seeing as "phantom" blank Supplier/Contact/etc. records months later. Settings → Data → "Scan for phantom records" now finds and removes them (`isPhantomRecord()`/`scanForPhantomRecords()`/`executeDataCleanup()`), behind a mandatory backup gate, followed by sequential renumbering of Supplier/Line Item/Buyer/Contact/Order Request reference numbers to close the resulting gaps (Invoice/PO/Quote/Credit Note numbers are permanently excluded — see `SPEC-DATA-002-v2.md` for why). Separately, a live (not just historical) version of this same defect class was found and closed in the same version: `pullAll()`'s `idKeyedEnts` merge branch (Supplier/Payment/Contact) could still let a pulled record with a falsy `id` enter `DB` today; it now drops such a record with a `console.warn` instead.

### SYNC-GAP-002 — Sync was slow: 8-10 sequential Sheets round trips per direction, each independently expensive *(Fixed — REQ/SPEC-SYNC-002)*
**Area:** `syncAll()`/`pullAll()`/`pushAll()` (`index.html`), `apps-script/Code.gs`'s `doPost()` dispatch and entity handlers
**Logged:** 2026-08-31, user-reported ("sync function takes so long")
**Two compounding root causes, found by direct code read:**
1. **Client-side seriality** — `syncAll()`/`pullAll()`/`pushAll()` each looped over 7-10 entities issuing one `sPost()`/`sGet()` HTTP call per entity inside a `for` loop with `await`, never `Promise.all()`'d. Total wall-clock time was the *sum* of every request's latency, not the slowest one.
2. **Each round trip was independently expensive, and cause 1 multiplied that cost by 8-10x** — every request's handler called `SpreadsheetApp.openById(SPREADSHEET_ID)` fresh, a comparatively expensive Apps Script operation, on every single request; `handleBulkUpsert` additionally did a full clear-and-rewrite of the entire sheet's data range every time, and `logAudit()` independently reopened the spreadsheet a *second* time within the same request when a duplicate was deduped.
**Fix:** two new Apps Script actions, `bulk_upsert_all`/`pull_all`, open the spreadsheet once per request and loop over entities in-process instead of one request per entity. Each entity's processing is wrapped in its own try/catch so one entity's failure can't discard the others' already-computed results. Client-side `syncAll()`/`pushAll()`/`pullAll()` build one batched payload per direction instead of looping requests, and transparently fall back to the exact previous sequential per-entity-loop behavior if the server returns its existing `Unknown action: ...` reply — this is what makes the rollout order-independent (see the manual step below).
**Manual step (completed 2026-08-31):** the operator redeployed `apps-script/Code.gs` from the version in git. Both sides are now updated — `bulk_upsert_all`/`pull_all` are live, so `syncAll()`/`pushAll()`/`pullAll()` should now be sending one batched request per direction instead of 8-10. This session cannot hit the live Apps Script endpoint to verify directly; recommended confirmation is the browser's Network tab during a real sync, watching for exactly one `bulk_upsert_all`/`pull_all` request instead of 8-10 separate ones.
**Accepted, monitored risk (REQ-SYNC-002f):** consolidating 8-10 executions' worth of work into one execution sums their individual time budgets into Apps Script's single 6-minute consumer execution-time quota. At this project's current sole-trader-scale data volumes this is judged low-risk and is *not* actively mitigated in code (no chunking, no time-budget checks) — over-engineering against a limit the real data isn't close to would add complexity with no present benefit, consistent with the Automation-First forward-compatibility clause (`STACKD_CONTEXT.md`). **Revisit trigger:** a real timeout or partial-failure that traces back to execution duration. **Planned mitigation if triggered:** chunk the entity list across 2-3 requests instead of 1 (still far fewer than today's 8-10), not a full revert to per-entity granularity.
**Build note:** a build-gate review of the initial implementation found a real bug — a pre-existing `var pulled` inside `pullAll()`'s simple-entities loop shadowed the new `pulled()` helper function added for batched pulls (`var` is function-scoped), silently breaking every simple entity processed after the first one with non-empty records, on both the batched and fallback paths. Fixed by renaming the shadowing local variable; a mutation-tested regression test (two populated simple entities in one pull) now guards against recurrence.

### SYNC-GAP-003 — Post-redeploy live behavior not yet confirmed — moved to backlog *(Open, not actively investigated)*
**Area:** same as SYNC-GAP-002 — `syncAll()`/`pullAll()`/`pushAll()`, the live Apps Script deployment.
**Logged:** 2026-08-31, immediately after the SYNC-GAP-002 manual redeploy step above.
**Observation:** after the operator redeployed `apps-script/Code.gs`, a sync got stuck showing "Syncing..." on one occasion (resolved on its own without a page reload); a Network-tab capture taken to diagnose it showed several sequential `exec` requests (~2-3s each), consistent with the pre-fix per-entity fallback path still being used rather than a single batched `bulk_upsert_all`/`pull_all` request — but a second capture, intended to be a fresh one after clearing the log, came back byte-identical to the first (same request count, same millisecond timings), so it could not be confirmed whether that was genuinely a second observation or a stale/unfiltered Network-tab view repeating the first capture. Not diagnosed further — this session cannot hit the live Apps Script endpoint directly to check which deployment version is actually serving traffic.
**Two live hypotheses, neither confirmed:** (1) the Apps Script redeploy created a new script *version* but the live Web App deployment itself was never pointed at that version (a well-known Apps Script gotcha — editing/saving script content does not update the live URL's behavior; the deployment must be explicitly edited to "New version" and redeployed) — in which case `bulk_upsert_all`/`pull_all` are still "Unknown action" server-side and every sync is silently running the (working, just slower) fallback path; or (2) it's genuinely running the new batched actions and the observed delay was normal first-request/cold-start latency, with the repeated-looking capture just being a UI artifact (stale Network tab).
**Decision:** moved to backlog rather than actively pursued this session, per explicit instruction. Not a regression risk either way — REQ-SYNC-002's fallback design means sync keeps working correctly under either hypothesis, just at different speeds.
**To resolve when picked back up:** a genuinely fresh Network-tab capture (clear log or hard-reload immediately before triggering sync) showing either (a) one `exec` request with `"action":"bulk_upsert_all"`/`"pull_all"` in its payload — confirms the fix is fully live — or (b) several sequential `exec` requests each with `"action":"bulk_upsert"`/`"pull_entity"` — confirms the Apps Script deployment needs to be re-pointed at the latest version via Deploy → Manage deployments → Edit → New version → Deploy.

## Dashboard

### DASH-GAP-001 — Dashboard charts are hand-rolled bar divs, no interactivity (hover/tooltip/drill-down)
**Area:** Dashboard — `renderDash()` chart rendering (`index.html` ~line 3207-3230)
**Logged:** v2.9.39 (review board product/architecture pass, 2026-07-04)
**Detail:** All four dashboard charts (Net Profit by Invoice, Revenue by Destination, Margin Distribution, PO Commitments) are `<div>` elements with inline `width:X%` styles built by string concatenation — no canvas, no SVG, no charting library, no hover states, no click-to-drill-down, no export. This is a deliberate consequence of the "no dependencies" architecture (see CLAUDE.md).
**Constraint:** The CSP (`index.html:7`, fixed under SEC-GAP-008) restricts `script-src` to `'self' 'unsafe-inline'` — any CDN-hosted charting library (Chart.js from a CDN, etc.) is silently blocked. To add real interactivity without a CSP change, a library must be **vendored** (downloaded once, committed as a same-origin static `.js` file, loaded via `<script src="charts/lib.js">`).
**Options evaluated:**
- **Chart.js** (MIT, ~200KB vendored) — best fit: canvas-based, easy to theme to brand tokens, most widely known so future sessions/AI assistance is well-supported
- **uPlot** (MIT, ~45KB vendored) — smallest footprint, best if dashboard grows into time-series (shipment timelines, monthly trends)
- **ApexCharts** (MIT, ~500KB vendored) — most built-in interactivity (zoom/tooltip/export) but heaviest
**Decision:** Backlogged, not started. Recommend Chart.js vendored as a static file if picked up — keeps CSP unchanged (same-origin), MIT-licensed (no attribution burden), and is the best-documented option for future AI-assisted maintenance. Any adoption should include: file committed under a `vendor/` or `charts/` folder, a note in CLAUDE.md's "no dependencies" line acknowledging the one exception, and a version pin (no auto-update — this repo has no build step to catch breaking changes).

---

## MTD / VAT Return

### MTD-GAP-001 — Input VAT not tracked; Boxes 4 and 7 always £0.00 *(Open)*
**Area:** MTD VAT Return — purchase-side VAT  
**Logged:** v2.9.32  
**Detail:** `DB.po` records purchase costs in supplier currency but no UK VAT invoices are captured. Input VAT reclaim (Box 4) and total purchases (Box 7) cannot be derived from current data. Both boxes are hardcoded £0.00 in `calcVATReturn()`. Operator must enter these figures manually in their MTD bridging tool before submission.  
**Resolution:** Capture purchase VAT invoices in a future version (v3.x). Until then, operator responsibility acknowledged.

### MTD-GAP-002 — FX rates at export time, not invoice date *(Open)*
**Area:** MTD VAT Return — currency conversion  
**Logged:** v2.9.32  
**Detail:** `toGBP()` uses live-configured QR rates at export time, not the rate prevailing on each invoice date. Historic rate variance between invoice date and export date is the operator's responsibility. HMRC does not mandate a specific FX rate method for bridging software VAT returns; operator must apply judgment.  
**Resolution:** Store per-invoice exchange rates at save time (v3.x). Until then, operator responsibility acknowledged (MTD-GAP-002).

---

## Buyers

### BUY-GAP-001 — Buyers not synced to Google Sheets *(Open — deferred FM-1)*
**Area:** Buyers → Sheets sync  
**Logged:** v2.9.37  
**Detail:** `DB.buy` is excluded from all Sheets sync operations (push/pull/sync). FM-1 freeze prohibits new sync mappings on v2.9.x.  
**Resolution:** Add `buy` sync mapping in v3.x after FM-1 freeze is lifted.

### BUY-GAP-002 — Legacy invoice buyer field text fallback *(Open)*
**Area:** Buyers → Invoice backward compatibility  
**Logged:** v2.9.37  
**Detail:** Invoices created before v2.9.37 carry `inv.buyer` (free-text string) but no `inv.buyerId`. When editing such an invoice, a case-insensitive name match attempts to resolve to a buyer record; if no match, it defaults to BUY-ADHOC. If the operator has multiple buyers with similar names, the wrong record may be pre-selected.  
**Resolution:** Operator should verify buyer assignment when editing legacy invoices. Full migration deferred to v3.x.

### BUY-GAP-003 — Credit limit enforcement is display-only *(Open)*
**Area:** Buyers → credit limit  
**Logged:** v2.9.37  
**Detail:** The credit limit field on a buyer record is stored and displayed in the buyer summary panel but is not enforced — no warning or block is raised when invoices exceed the limit.  
**Resolution:** Add credit limit breach warning on invoice save in a future sprint.

---

## Invoices

### INV-GAP-001 — Pro-forma invoice preview rendered as a plain Invoice document *(Fixed v2.9.40)*
**Area:** `prevInvDoc()` — invoice preview/PDF generation (`index.html`)
**Logged & Fixed:** v2.9.40 (2026-07-06)
**Detail:** Pro-forma is a `status` value on a standard invoice record (`STATUS_ORDER`), not a distinct record `type` like credit notes (`type: 'credit_note'`). `prevInvDoc()` hardcoded the document title (`'Invoice ' + invNum`) and the on-page heading (`INVOICE`) regardless of `inv.status`, so selecting "Pro-forma" status and previewing the document still rendered a plain Invoice with no Pro-forma indication anywhere. This is the same class of defect previously fixed for Credit Notes (see v-history: "Credit note PDF now opens correct CREDIT NOTE document — was incorrectly rendering as Invoice") — that fix routed CN records to a dedicated `prevCNDoc()` function via the `type` field, but no equivalent status-check existed for Pro-forma since it has no separate `type`.
**Two-part fix (first pass incomplete — caught in manual testing before merge):**
1. `prevInvDoc()` now checks `inv.status === 'Pro-forma'` and renders `"PRO-FORMA INVOICE"` as both the document `<title>` and the on-page heading when true.
2. **Root cause of why the first pass alone didn't work:** the live-preview button inside the open invoice modal (`prevInv()`, wired to "Preview Invoice") rebuilds the preview object from form field values rather than the saved DB record — and it never included `status` in that object literal at all, even before this fix. So `inv.status` was always `undefined` on that path regardless of what the status dropdown showed, meaning the dropdown's selection was silently dropped before it ever reached `prevInvDoc()`. The CN preview path (same function, `prevInv()`) already correctly included `status:G('inv-sm').value` — the invoice path was simply missing the equivalent line. Added `status:G('inv-sm')?G('inv-sm').value:''` to the invoice object literal in `prevInv()`.  
Note: the saved-record preview path (`prevInvId()`, the table's PDF eye-icon button) was **not** affected — `saveInv()` already correctly persists `status` onto the DB record, so previewing an already-saved Pro-forma invoice via the table worked correctly even before this fix. Only the in-modal live preview (before/without saving) was broken.
**Regression tests added:** `tests/run.js` — (1) `prevInvDoc` unit test with `status` passed directly: Pro-forma renders `PRO-FORMA INVOICE`, non-Pro-forma does not; (2) `prevInv()` integration test exercising the actual modal form-field path that was broken, confirming the live preview button now also renders the heading correctly.
**Follow-up worth considering (not done):** Pro-forma invoices commonly carry different legal wording ("This is not a demand for payment") and sometimes different totals language ("Estimated Total" vs "Balance Due"). Not changed in this fix — scope was limited to the reported document-identity defect. Revisit if a customer-facing distinction beyond the heading is required.

### INV-GAP-002 — `delInv()` leaves dangling references on delete; Credit Note create/edit is never logged *(Open, accepted)*
**Area:** `delInv()` (`index.html:8230-8244`); `saveCN()`/`saveInv()`'s CN sub-mode (no `logEv()` call on CN create or edit, unlike Invoice's own G-05 lifecycle logging).
**Logged:** REQ-CLOUD-006 (2026-09), found during check-first for extending Cloud Data to Invoice and Credit Note.
**Detail:** Four related, pre-existing gaps, none created by this REQ:
1. `delInv()` never cleans a deleted invoice's id out of `PO.invId`/`PO.invNum`, out of other Credit Notes' `linkedInvId`, or out of `DB.payments[].invId` — all three are left dangling, pointing at an id that no longer resolves to any record.
2. `saveCN()` and `saveInv()`'s CN sub-mode never call `logEv()` on Credit Note create or edit — a CN's Activity tab shows no create/edit history at all, unlike an ordinary Invoice's G-05 lifecycle log.
3. `delInv()` mislabels a Credit Note deletion as `"Invoice ... deleted"` in the event log (`index.html:8242`, unconditional — never checks `_isCnDel` for the log message text, even though it correctly routes the Sheets delete call via `_isCnDel ? 'cn' : 'inv'` two lines later).
**Decision:** Not fixed — `delPO()`'s equivalent `PO-GAP-007` cleanup was folded into `REQ-CLOUD-005f` as a single-array-element case; this gap touches three separate reference kinds (a scalar PO field pair, another CN's `linkedInvId`, and a payments-ledger array), each needing its own cleanup design, large enough to warrant its own future REQ rather than folding into a migration REQ. Not worsened by REQ-CLOUD-006 — Cloud Data migration only remaps ids that already exist; it does not change what `delInv()` cleans up afterward.

---

## Credit Notes

### CN-GAP-001 — `saveCN()`'s dedicated modal enforces no Credit Note number format, unlike `saveInv()`'s CN sub-mode *(Open, accepted)*
**Area:** `vCN()` (`index.html:9985-9997`) vs. `vInv()`'s `RX.invNum` check (`index.html:8969`).
**Logged:** REQ-CLOUD-006 (2026-09), found during check-first — two independent creation paths for Credit Notes produce materially different record shapes (see `docs/architecture-data-model-v1.md` §6.6 for the related Sheets-sync/logging findings).
**Detail:** A Credit Note can be created two ways: typing a `CN####...`-prefixed number inside the ordinary Invoice modal (format-checked via `vInv()`'s `RX.invNum` regex), or via the dedicated `saveCN()`/`ov-cn` modal, whose own `vCN()` validator checks only that a number is non-empty — no format regex at all. A Credit Note created through the dedicated modal can therefore carry a number that would never pass validation through the Invoice-modal path.
**Decision:** Not fixed — a pre-existing validation asymmetry between the two CN creation paths, unrelated to Cloud Data. Neither path is blocked by, nor blocks, this REQ's migration (`migrateInvToSupabase()`'s own duplicate-`num` pre-flight scan, REQ-CLOUD-006c, catches a collision either path could produce, regardless of format). Logged for visibility; revisit if the two creation paths are ever unified.

---

## Quote Engine

### QTE-GAP-001 — No quote status workflow enforcement *(Fixed v2.9.25)*
**Area:** Quotes → status field / Convert to PO button  
**Logged:** v2.9.4; **Fixed:** v2.9.25  
**Detail:** The quote status field (`Draft → Sent → Accepted → Declined / Expired`) was a free select with no transition guards. The Convert to PO button was available on any status (only blocked if a PO was already linked).  
**Fixed in v2.9.25:**
- Convert to PO button hidden unless `status === 'Accepted'`; updates live when status dropdown changes (`updQtePoBtn()` called on `onchange`)
- `qteToPoConvert()` hard-guards against non-Accepted status (defensive — button is the primary control)
- "PO RAISED" badge shown in edit modal title once `linkedPOId` is set
**Remaining open items (deferred):**
- `Freight Confirmed` status requiring CBM > 0 on all lines — deferred until real-world freight workflow is established
- Full read-only lock after PO raised (status/notes still editable) — deferred post-pilot

---

## Purchase Orders

### PO-GAP-001 — `qteToPoConvert()` attributes every Quote line to the first line's supplier, mis-assigning multi-supplier Quotes *(Fixed v2.9.44)*
**Area:** `qteToPoConvert()` — Quote → PO conversion (`index.html`)
**Logged:** v2.9.43 (2026-07-11), found while reviewing a real multi-category procurement basket (seeds, salt fish, mulching film, irrigation, sunflower oil, plastic bags, fertiliser, fresh produce, equipment — sourced from at least three distinct countries/suppliers in one basket) against the Order Management release
**Detail:** `qteToPoConvert()` creates exactly **one** PO from an entire Quote's `lines[]`, and assigns that PO's `supId` from whichever line happens to be first in the array with a non-empty `supId`:

```js
var firstSup = (q.lines||[]).find(function(l){ return l.supId; });
var po = {
  id: uid(), num: poNum, supId: firstSup ? firstSup.supId : '',
  ...
  lines: (q.lines||[]).map(function(l){
    return { rid:uid(), liId:'', desc:l.desc, qty:l.qty||1, up:l.cost, uom:l.uom||'pcs', cur:q.currency||'USD' };
  }),
  quoteId: id, quoteNum: q.num
};
```

Every line in `lines[]` is copied onto this single PO regardless of its own `supId` — the per-line `supId` is read once (to pick the PO's overall supplier) and then **discarded**; nothing in the mapped `lines` array retains or re-checks it. For a single-supplier Quote this is invisible and correct by coincidence. For a Quote whose lines span multiple suppliers — the normal case for a mixed-category procurement basket, not an edge case — every line **except those genuinely belonging to the first line's supplier** is silently attributed to the wrong supplier's PO. There is no error, no warning, and no split into separate POs per supplier.

**Consequence:** the resulting PO understates or misstates what is actually owed to each real supplier, and (depending on downstream PO→Invoice/shipment linkage) risks an Invoice or shipment being raised against the wrong supplier relationship entirely. This directly affects the Order Management release, since a "one order request, many product categories, many countries of origin" basket is the intended real-world shape of an Order Request (per REQ-ORD-001/SPEC-ORD-001), not an unusual input.

**Root cause:** `qteToPoConvert()` was written assuming (or only ever tested against) single-supplier Quotes. The data model already supports per-line suppliers (`q.lines[].supId`, used correctly everywhere else — quote calculation, feasibility checks) — the gap is isolated to this one conversion function not grouping by that field.

**Fixed in v2.9.44** via REQ-PO-001/SPEC-PO-001 (full requirements-gate → spec-gate → schema-migration-reviewer → build-gate cycle, not a quiet patch, since the fix changed `Quote.linkedPOId` from a scalar to `linkedPOIds`, a one-to-many relationship). `qteToPoConvert()` now groups lines by `supId` and creates one PO per distinct supplier (including a separate PO for lines with no supplier assigned), with a collision-safe numbering scheme (`-1`/`-2` suffix, falling back to a letter suffix if that number is already taken) and a one-time idempotent migration (`migrateLinkedPOIds()`) for existing Quotes. See PO-GAP-002 below for the one residual risk this fix does not retroactively resolve.

### PO-GAP-002 — Historical POs created before v2.9.44 may carry incorrect supplier attribution *(Open, accepted)*
**Area:** `DB.po` records created by the pre-fix `qteToPoConvert()` (any PO created before v2.9.44)
**Logged:** v2.9.44 (2026-07-11), per REQ-PO-001-v3 §7's required disclosure alongside the PO-GAP-001 fix
**Detail:** PO-GAP-001's fix (above) only changes `qteToPoConvert()`'s behavior going forward. Any PO created before v2.9.44, from a Quote whose lines spanned more than one supplier, may have had non-first-supplier lines silently misattributed to the wrong supplier's PO — this is not retroactively corrected, and there is no automated way to identify which historical POs are affected (the original per-line `supId` was never recorded on the generated PO's line items, only the description/qty/cost).
**Decision:** Accepted as a residual, historical risk — out of scope for REQ-PO-001, which fixed the conversion logic going forward only. If a specific supplier dispute or reconciliation issue arises referencing a pre-v2.9.44 PO, manually cross-reference the original Quote's line-level `supId` values (still intact on the Quote record) against the PO's supplier assignment.

### PO-GAP-003 — Invoice ↔ auto-generated PO drift: edits after first save never re-sync, no warning *(Fixed v2.9.58)*
**Area:** `autoPos(inv)` / `saveInv()` (`index.html:5564-5582`, guard at `5545`)
**Logged:** 2026-08-23, found during a factual investigation of the proforma → email → approval → invoice/deposit workflow (pre-automation scoping), verified by direct code read
**Detail:** `autoPos(inv)` generates one PO per distinct supplier found in an invoice's line items (via `li.lid` → `DB.li` catalogue lookup), snapshotting `cost: r.cost||0` (catalogue cost) and `qty: li.qty` (invoice qty) into each new PO — but it is only ever called from `saveInv()` gated `if(!EI.i) autoPos(inv);` (`index.html:5545`), i.e. **exclusively on an invoice's first save**. Read the full body of `saveInv()` (`5413-5562`) to confirm: no second call to `autoPos()`, and no other code path, re-syncs or re-validates an already-generated PO against a later edit to the same invoice's price, quantity, or line items. The only later `DB.po` mutation tied to an invoice via `po.invId`/`po.invNum` is an unrelated boolean flip (`po.fpmRecovered = true`) when the invoice reaches `Paid` status (`5546-5561`) — not a price/line-item sync.
**Risk:** correcting a mistake on an already-invoiced Invoice (price, quantity, added/removed line items) leaves the PO(s) already auto-generated from the original, wrong figures in play, with no indication anywhere in the app that the two have diverged.
**Decision:** Fixed v2.9.58 (REQ/SPEC-INTEG-001 Phase 1). `autoPos()` now captures each generated PO line's invoice unit price (`sourceInvUp`) at generation time; `qty` needed no new field, since it already copied the invoice line's own quantity. New `renderPoSourceDriftWarn(po)`, wired into `editPO()`, flags the PO with a read-only warning banner if a matched invoice line's qty/price has changed, a previously-present line has been removed, or a new line has been added to the invoice for the same supplier since the PO was generated — the last of these (a genuinely new drift-detection leg) closed a real blocking finding from requirements-gate on the initial design, which could only ever catch the first two. Detection and a visible warning only — nothing is auto-fixed or auto-regenerated. One accepted, explicitly disclosed residual gap remains: a brand-new-supplier line added to an already-invoiced order has no PO at all to attach a warning to (see `SPEC-INTEG-001-v2.md` §4/AC-18).

---

### PO-GAP-004 — `savePO()` can silently clear a PO's `invId` if its linked invoice is renamed *(Open, accepted)*
**Area:** `savePO()` (`index.html:6963-6968`, `pf-inv` field declared `readonly` at `index.html:2217`)
**Logged:** v2.9.66, found during REQ-INTEG-002-2b's check-first (Invoice→PO enumeration fix)
**Detail:** `savePO()` re-derives `po.invId` on every save by looking up `DB.inv.find(i => i.num === invNumVal)`, where `invNumVal` comes from the `pf-inv` field — marked read-only in the UI, so an operator can't type into it directly, but its value is still submitted on every save, populated from `po.invNum` when the edit form opened. In ordinary use this is a harmless no-op re-confirmation of an existing link. But if the linked invoice's own `num` is changed after the PO was linked to it, the next time that PO is opened and saved, `linkedInv` fails to resolve against the now-stale `invNumVal` text, and `po.invId` is silently cleared to `''` — while `po.invNum` itself (the stale text) is left unchanged, so the two fields end up disagreeing.
**Risk:** low — invoice numbers are a stable, friendly reference key elsewhere in the app and aren't expected to be edited routinely once assigned. If it does happen, the PO's `invId`/`invNum` disagreement is not silently harmful: `getInvoicePOs()`'s underlying `backfillInvoicePOs()` migration (REQ-INTEG-002-2b) already resolves this exact disagreement case correctly, preferring the fresher `invNum` field — so the PO would still end up correctly enumerated under the right invoice on the next backfill run, just not necessarily immediately on that one PO save.
**Decision:** Not fixed — a narrow, low-likelihood edge case in a different function (`savePO()`) than the one this REQ set out to fix (Invoice→PO enumeration), logged for visibility rather than folded into that REQ's scope. Revisit if invoice renaming after PO-linking is ever confirmed to happen in practice.

### PO-GAP-005 — `qteToPoConvert()` built Purchase Orders with the wrong field names, at both the document and line-item level *(Fixed v2.9.72)*
**Area:** `qteToPoConvert()` (`index.html:11472-11523`)
**Logged:** v2.9.72, surfaced during architecture research for the planned cross-platform backend migration (`docs/architecture-data-model-v1.md` §6.1, described there as the review's single highest-priority finding), not reported by an operator directly.
**Detail:** The Purchase Order object `qteToPoConvert()` built used `lines`/`dt`/`currency`/`fpm`/`rec` where every other Purchase Order code path (`savePO()`, `autoPos()`, `editPO()`, `rPO()`, `prevPODoc()`, `renderPoSourceDriftWarn()`, `FIELD_MAPS.po`) reads/writes `lineItems`/`date`/`cur`/`fpmFunded`/`fpmRecovered` — and the mismatch went one level deeper, into every line item too (`liId`/`up`/a stray per-line `cur` instead of `lid`/`cost`/no per-line currency, plus a missing `sku` key). A Purchase Order created this way was inserted successfully (real id, real number, a slot in the source Quote's `linkedPOIds[]`, a "PO created" toast) but was then functionally invisible everywhere downstream: `editPO()`'s line-item editor opened empty, `rPO()`'s table row and the printed PDF showed $0/no line rows, `renderPoSourceDriftWarn()` silently never fired (it iterates the wrong, always-empty field), the currency always displayed as USD regardless of the Quote's real currency, and the PO never counted toward FPM-funding totals. This was the application's primary, steered Quote-to-PO conversion path. The pre-existing unit test for `qteToPoConvert()` asserted against the buggy shape directly, so the test suite was green while the live feature did not work.
**Fixed in v2.9.72** via `REQ/SPEC-PO-002` (2 rounds of requirements-gate, both CONDITIONAL PASS with findings fixed in place; spec-gate CONDITIONAL PASS with advisories only, the reviewer independently applying the diff and running the real suite plus both required mutation tests). `qteToPoConvert()` now builds the correct shape at both levels; a new `migrateQtePoShape()` migration — wired into the same 5 call sites as the existing `backfillInvoicePOs()` migration (sync pull, both CSV/Sheets PO-import paths, full JSON restore, app boot) — corrects any already-broken historical Purchase Order the next time it loads on any device, idempotently, without touching a PO that already has the correct shape. 6 new tests, 687/687 pass.

### PO-GAP-006 — `processImport()`'s CSV Purchase-Order-update branch replaces a matched PO wholesale rather than merging, risking silent line-item loss on a specific number-collision re-import *(Open, accepted)*
**Area:** `processImport()`'s Purchase Order branch (`index.html:8256-8270`)
**Logged:** v2.9.72, found during spec-gate review of `SPEC-PO-002` (an out-of-scope observation, not a finding about that REQ's own change)
**Detail:** When a CSV import's `PO #` column matches an existing Purchase Order's `num`, the import branch replaces that record with an entirely new object literal built from the CSV row, rather than merging fields — carrying forward `existing.lineItems` only where the CSV import logic explicitly does so. If a CSV re-import's PO # happens to exactly match an already-existing, program-generated `PO-<quoteNum>...` number (the pattern `qteToPoConvert()` produces), the matched record's real line-item data could be silently discarded by the replacement. Predates and is unrelated to `PO-GAP-005`/`REQ-PO-002`; the new `migrateQtePoShape()` migration wired into this same branch (per `REQ-PO-002`) cannot protect against this, since a wholesale replacement never leaves the old, migratable shape in place for it to see.
**Decision:** Not fixed — narrow (requires a specific number collision on re-import), predates this REQ, and out of scope for a field-naming fix. Logged for visibility; revisit if CSV-import PO merge semantics are ever revisited generally.

### PO-GAP-007 — `delPO()` never cleans a deleted PO's id out of `Quote.linkedPOIds[]` *(Closed, v2.9.76)*
**Area:** `delPO()`
**Logged:** v2.9.74, found during requirements-gate research for `REQ-CLOUD-003` (Order Request Cloud Data migration) while auditing every mutation site touching Quote/PO for the deal-pipeline migration's later sub-phases — an out-of-scope observation, not a finding about REQ-CLOUD-003's own change.
**Detail:** Deleting a Purchase Order removes it from `DB.po` but never removes its id from the `linkedPOIds[]` array of whichever Quote it was converted from. `ordRealisedMargin()` (and any other reader that resolves `linkedPOIds` back to a live PO record) silently skips a now-dangling id via its own `if (!po) return;` guard, so this does not currently throw or corrupt totals — but the Quote's `linkedPOIds[]` accumulates stale ids indefinitely, and any future feature that counts `linkedPOIds.length` directly (rather than resolving each id and filtering) would be wrong.
**Decision:** Closed in v2.9.76 (`REQ/SPEC-CLOUD-005`, Purchase Order's own Cloud Data migration), as anticipated when this gap was logged. `delPO()` now sweeps the deleted PO's id out of every Quote's `linkedPOIds[]` unconditionally — independent of whether Purchase Order itself has migrated, since the underlying bug is delete-time cleanup, not migration-gated — pushing the touched Quote via `persistQteChange(q, true)` if Quote has already migrated.

---

## Security — Accepted Architecture Risks

### SEC-GAP-001 — Apps Script sync token and spreadsheet IDs in source control *(FIXED)*
**Area:** `apps-script/Code.gs`  
**Logged:** v2.9.12 (security gate review)  
**Code fix:** v2.9.15 — hardcoded values removed from `Code.gs` and `STACKD_CONTEXT.md`. Source now reads all four values from `PropertiesService.getScriptProperties()`.  
**Manual step:** Complete — Script Properties set (`SPREADSHEET_ID`, `TOKEN`, `REQUIREMENTS_TRACKER_ID`, `PROJECT_TRACKER_ID`), token rotated, Apps Script redeployed. Test Connection confirmed ✓ (2026-06-06).  
**Detail:** `SPREADSHEET_ID`, `TOKEN`, `REQUIREMENTS_TRACKER_ID`, and `PROJECT_TRACKER_ID` were hardcoded in `Code.gs`, which is version-controlled. The sync token is a simple shared-secret guard. The spreadsheet IDs are Google Workspace GUIDs. Anyone with access to the private repo and the Apps Script deployment URL could call any sync action.  
**Decision:** Fully resolved.

### SEC-GAP-002 — Sheets sync transmits PII externally without formal DPA
**Area:** `syncEnt`, `delEnt`, `syncAll`, `pushAll` — Cloudflare Worker → Google Apps Script  
**Logged:** v2.9.12 (security gate review)  
**Detail:** When Sheets sync is configured and enabled, supplier contact data (name, email, phone), buyer name/address, forwarder email, and invoice/payment records are transmitted to a Cloudflare Worker and on to Google Sheets. Under GDPR this requires a Data Processing Agreement with Google (covered by Google Workspace ToS for commercial accounts) and Cloudflare (covered by Cloudflare ToS). No in-product privacy notice is shown at data entry. The sync is opt-in — if `SS.url` is not configured, no data is transmitted.  
**Risk level:** Low while FPM operates as a sole-operator internal tool with no external client data in the system. Becomes a formal compliance obligation before onboarding first external client.  
**Decision:** Accepted. Document DPA status before ICO registration. **In-product disclosure note added to Settings → Google Sheets card (v2.9.18).** Becomes a formal compliance obligation before onboarding first external client.

### SEC-GAP-003 — Anthropic API key stored in browser localStorage
**Area:** Settings → AI Assistant card; `AI.key` in `localStorage`  
**Logged:** v2.9.x (pre-existing, flagged at security gate review)  
**Detail:** The Claude API key is stored in `localStorage` and transmitted directly from the browser to the Anthropic API (`anthropic-dangerous-direct-browser-access: true` header required by Anthropic). Any XSS vulnerability on the page could exfiltrate the key. This is a known limitation of all no-server browser AI integrations.  
**Risk level:** Low while XSS vectors are mitigated (all user inputs wrapped in `san()` before innerHTML). Medium if an XSS is introduced in future.  
**Decision:** Accepted as an inherent no-server design constraint. Anthropic's own header naming acknowledges this pattern. XSS hygiene is the primary mitigation.

### SEC-GAP-004 — Invoice locking is a client-side UX control, not a tamper-proof security control
**Area:** Invoice status locking — `LOCKED_STATUSES`, `_unlockedInvIds`, `canTransitionStatus`  
**Logged:** v2.9.12  
**Detail:** Invoice locking prevents accidental edits via the UI but can be bypassed by direct localStorage modification, browser DevTools, or JSON import. The lock re-engages on page reload. This is the correct design for a no-server app and is consistent with HMRC guidance that electronic audit trails supplement rather than replace paper records. It must not be presented to auditors as a cryptographic or tamper-proof control.  
**Decision:** By design. Document in operator guide.

### SEC-GAP-005 — Forwarder webhook transmits shipment data without in-product notice
**Area:** Settings → Integrations → Power Automate Webhook URL; `sendFwdRequest()`  
**Logged:** v2.9.14 (audit)  
**Detail:** When a forwarder webhook URL is configured, `sendFwdRequest()` POSTs shipment data (origin/destination ports, ETD, cargo description, forwarder contact details) to an external endpoint. No in-product notice is shown at configuration time. The webhook is opt-in — if `SS.fwdWebhook` is not set, no data is transmitted. Forwarder contact data (name, email) is PII.  
**Risk level:** Low at current scale. Becomes a formal compliance obligation before onboarding external clients.  
**Decision:** Accepted. **In-product disclosure note added to Settings → Integrations card (v2.9.18).** Becomes a formal compliance obligation before onboarding external clients.

### SEC-GAP-006 — `stackd_co_*` localStorage keys outside the `K` registry
**Area:** Company branding — `stackd_co_name`, `stackd_co_addr`, `stackd_co_accent`, `stackd_co_footer`, `stackd_co_vat`, `stackd_co_logo`, `stackd_co_powered`  
**Logged:** v2.9.14 (audit)  
**Detail:** Company branding settings are stored directly under `stackd_co_*` keys without registration in the `K` constant. This means they are invisible to `saveAll()`, the snapshot export (`expAll`), and the import handler (`doImport`). A full data export/import will silently omit branding settings. The `ldArr` safety wrapper also does not apply.  
**Risk level:** Low — branding is cosmetic and easily re-entered. Medium if logo (base64 blob) is large and causes silent localStorage quota pressure.  
**Decision:** Partially fixed v2.9.20 — `expAll()` now includes `branding: getCoBrand()` in the snapshot; `doImport()` calls `saveCoBrand(data.branding)` on restore. Keys remain outside `K` (formal registration deferred to a future settings consolidation). The `ldArr` safety wrapper gap remains open.

### SEC-GAP-007 — Sync token transmitted in request body *(Partially fixed; Apps Script constraint)*
**Area:** `sPost()`, `sGet()`, `testConn()` — all Sheets sync call sites  
**Logged:** v2.9.14 (token in URL query string); v2.9.38 (token in POST body)  
**History:**
- v2.9.14: Fixed URL query string exposure — token moved to POST body (`{ _token: tok }`)
- v2.9.38: Attempted to move token to `Authorization: Bearer` header to prevent it appearing in request body logs. Reverted in v2.9.38 hotfix — Google Apps Script's `doPost(e)` event object does not expose HTTP headers (no `e.headers` property); the token in the `Authorization` header was silently ignored, breaking all sync auth.
**Current state:** Token transmitted in POST body as `_token`. `Content-Type: application/json` header added. POST body is less likely to appear in CDN access logs than URL query strings, making this an improvement over the v2.9.14 state.  
**Full fix path:** A Cloudflare Worker proxy sitting in front of the Apps Script endpoint could receive the `Authorization: Bearer` header, extract the token, and inject it as `payload._token` before forwarding — keeping the credential out of the browser's outbound body. Deferred: requires Cloudflare Worker deployment.  
**Decision:** Accepted as an Apps Script architectural constraint. Token-in-body is the correct approach for direct browser → Apps Script calls.

### SEC-GAP-008 — No Content Security Policy header *(FIXED v2.9.16)*
**Area:** GitHub Pages deployment; `index.html`  
**Logged:** v2.9.14 (audit); **Fixed:** v2.9.16  
**Detail:** Prior to v2.9.16, the app shipped no `Content-Security-Policy` header or meta tag. Fixed by adding `<meta http-equiv="Content-Security-Policy">` to `<head>` with policy: `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src https:; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'`. `'unsafe-inline'` for scripts/styles is required by the single-file architecture but `connect-src https:`, `object-src 'none'`, and `base-uri 'self'` provide meaningful defence-in-depth.

### SEC-GAP-020 — Repository is publicly served via GitHub Pages; live PII was committed and exposed *(Fully resolved 2026-07-05)*
**Area:** GitHub Pages deployment — entire repository contents  
**Logged:** v2.9.39 (review board security audit, 2026-07-04)  
**Detail:** GitHub Pages serves the **entire repository** at `app.getstackdops.com`, not just `index.html`. Until v2.9.39, this publicly exposed: (1) `Test-data/Stackd-Clean-2026-05-17.json` — a live business dataset containing real supplier contact names, personal emails, mobile numbers, buyer names/addresses, and invoice financials; (2) the supplier contacts table in `STACKD_CONTEXT.md` with personal emails and a phone number; (3) `docs/known-gaps.md` (this file — the security weakness register) and all other docs at guessable URLs.  
**Remediation shipped (v2.9.39):** `Test-data/` deleted; STACKD_CONTEXT.md contacts table redacted to company-level only; real buyer name anonymised in the `index.html` import template example; `.gitignore` added blocking `Test-data/`, `Stackd-Backup-*.json`, `Stackd-Clean-*.json`.  
**History purge completed (2026-07-04):** full `git filter-repo` rewrite of all branches — `Test-data/` removed from every commit; all supplier emails, phone numbers, contact names, and the real buyer identity scrubbed from every historical blob (verified zero matches across all refs). Force-pushed to `main` and all 14 feature branches.
**GDPR assessment completed (2026-07-04):** breach documented per Art. 33(5); assessed NOT reportable to ICO (low risk — small number of B2B contacts, professional contact data only, no evidence of access, same-day remediation). Private breach record held by operator outside the repo.
**GitHub Support cache purge completed (2026-07-05):** GitHub identified the sensitive commit referenced in 33 pull requests (#21–#54, every PR merged after the original exposure on 17 May 2026, since each carried the commit in its base history). At operator's request, GitHub deleted all 33 PRs entirely (not just tracking references) to guarantee full removal, since a references-only deletion would not have covered data quoted in PR bodies/comments. GitHub confirmed cache cleared 2026-07-05 22:18 UTC.  
**Outstanding (informational only, no further action required):**
1. **Stale clones** — any clone of this repo made before 2026-07-04 still contains the old history; delete and re-clone if any exist.
2. **Deployment hardening** — docs and context files remain publicly served by design (current policy — see "Public repo policy" in CLAUDE.md); acceptable now that no PII remains in any committed file.  
**Risk level:** LOW — resolved. GitHub's standard caveat applies: any data that was ever exposed should be considered potentially compromised regardless of subsequent removal (this was assessed under the GDPR review above and found not reportable).  
**Process going forward (mandatory):** Treat every file in this repo as **publicly readable**. Never commit live data exports, backups, personal contact details, credentials, or client-identifiable records. Live data lives in the portal's localStorage and in private backups stored outside the repo.

### SEC-GAP-011 — `pullAll()` overwrites local records with no conflict resolution
**Area:** `pullAll()` — sync pull merge logic  
**Logged:** v2.9.23 (sync layer review); see also SYNC-GAP-001 (push-side equivalent)  
**Detail:** When `pullAll()` fetches records from Sheets, the merge for any record that exists both locally and in Sheets is unconditional: Sheets wins. No `updAt` timestamp comparison is performed. If Operator A edits a record locally and has not yet pushed, and Operator B pushes their version in the interim, Operator A's next pull silently overwrites their local edits with no warning, no diff, and no audit entry. Records carry `updAt` fields but these are not consulted during pull merge. Note: the push-side equivalent (bulk_upsert clear-and-rewrite destroying records the operator doesn't hold locally) is documented separately as SYNC-GAP-001.  
**Risk level:** Low if operators work on disjoint datasets. Medium if two operators edit the same record within the same session before either syncs — silent data loss with no indication a conflict occurred.  
**Decision:** Accepted at 3-operator scale with process discipline (pull before editing, push after saving). Architectural fix — timestamp-based merge in `pullAll()` using `updAt` — deferred; requires `updAt` to be added to `FIELD_MAPS` so it survives a Sheets round-trip. Full resolution: server-side conflict resolution (Supabase backend, v3.0.0 roadmap).

---

## Library (Line Items)

### LIB-GAP-001 — `syncEnt('li')` not called on `invoiceRefs` mutation
**Area:** Library → `saveInv()` / `delInv()` — `invoiceRefs` field on `DB.li` records  
**Logged:** v2.9.7  
**Detail:** When `saveInv()` or `delInv()` mutates `invoiceRefs` on library catalogue records, it calls `sv(K.l, DB.li)` (localStorage write) but does not call `syncEnt('li', ...)` (remote Sheets push). This means the remote copy of the library will lag behind until the next explicit library save or next full sync. Acceptable at pilot stage because `invoiceRefs` is a derived index (fully recoverable from invoice data) and remote sync is not the primary persistence path.  
**Options for post-pilot:**
- Call `syncEnt('li', ...)` after each `invoiceRefs` mutation in `saveInv()` / `delInv()`
- Add a reconcile pass in the sync pull to rebuild `invoiceRefs` from pulled invoice data  
**Decision:** Deferred. The index is local-first; stale remote copy has no operational impact at current scale.

---

## Code Quality

### CODE-GAP-001 — `pullAll()` undefined variable crash *(FIXED v2.9.14)*
**Area:** `pullAll()` — entity merge block  
**Logged:** v2.9.14 (audit); **Fixed:** v2.9.14  
**Detail:** Prior to v2.9.14, the merge line `DB.inv = pulledInv.concat(localOnlyInv)` sat outside the per-entity `if` block and referenced variables (`pulledInv`, `localOnlyInv`) that do not exist in scope. The loop uses `pulled` and `localOnly`. This caused a ReferenceError crash on every `pullAll()` invocation. Fixed by moving the assignment inside the `if` block and using the correct variable names: `DB[ent] = pulled.concat(localOnly)`.

---

## Data Quality

### DATA-GAP-001 — `repairCalcFields()` contains FPM-specific hardcoded invoice IDs *(FIXED v2.9.21)*
**Area:** `repairCalcFields()` — dashboard KPI correction utility  
**Logged:** v2.9.14 (DAMA DMBOK audit); **Fixed:** v2.9.21  
**Detail:** `repairCalcFields()` previously contained hardcoded corrections for FPM invoice IDs (`INV10028`–`INV10032`) with hardcoded COGS values, running on every `initApp()`. Fixed by extracting the FPM-specific data into `runFPMMigration()` — a one-time migration guarded by a `st_fpm_repair_v1` localStorage flag. `repairCalcFields()` now contains only the generic cnAmount strip (operator-safe, no hardcoded IDs). `runDataRepair()` (Settings → ⚙ Repair invoice totals) updated to call the generic repair only. New operators start with the migration flag pre-satisfied and are never touched by FPM data.

### DATA-GAP-002 — PII hardcoded in company settings defaults *(FIXED v2.9.14)*
**Area:** `let AS = ld(K.as) || { ... }` — company branding defaults  
**Logged:** v2.9.14 (audit); **Fixed:** v2.9.14  
**Detail:** Prior to v2.9.14, `AS` defaults included FPM International's real company name, address, bank details, and contact information. This meant any operator who deployed Stackd Ops without configuring company settings would unknowingly use FPM data on their PDFs, and the data would be visible in source control. Fixed by replacing all defaults with empty strings.

### DATA-GAP-003 — Friendly reference numbers (`num`) can diverge across devices/browsers — open, unmitigated
**Area:** `nextRefNum()` / `backfillRefNums()` — Supplier/Line Item/Buyer/Contact `num` assignment (SPEC-DATA-001)  
**Logged:** v2.9.43 (REQ-DATA-001 / SPEC-DATA-001-v6)  
**Detail:** `num` is assigned locally from each device's own view of `DB`, with no central authority (Stackd Ops is localStorage-only, per FM-1). Two devices that have not synced with each other can independently assign the same `num` (e.g. `SUP-0012`) to two different real records. The same-device risk — `pullAll()` silently stripping a record's `num` on every sync pull because `num` is deliberately excluded from `FIELD_MAPS` — **is mitigated** as of this version: `backfillRefNums()` now runs immediately after every `pullAll()` completes and re-assigns any record that lost its `num`, before `saveAll()`/`renderAll()`. The cross-device divergence risk remains **open and unmitigated** — there is no reconciliation event when two independently-`num`-ed devices later sync. This is accepted as a permanent design trade-off of the localStorage-only architecture (not "for v1"), and is not considered mitigated by REQ-RPT-002's reporting pipeline — that pipeline can surface a duplicate `num` in an exported report for manual review, but does nothing to prevent or auto-resolve the divergence at assignment time.  
**Related, deferred separately:** `initApp()`'s existing data-integrity check (index.html, "Data integrity check" IIFE) was not extended to actively scan for and warn on duplicate `num` values across `DB.sup`/`DB.li`/`DB.buy`/`DB.con` at load time — this was flagged as a recommended (non-blocking) enhancement by schema-migration-reviewer and is deferred, not implemented, in this version.

### DATA-GAP-004 — Shared string-concatenation `onclick` pattern silently no-ops delete/edit if a record is missing `id`
**Area:** `rSup()` (`index.html:4192`), `rLI()` (`index.html:4331`), `rPO()` (`index.html:5742`, `5744`) — and `rCon()`, fixed for Contacts via `REQ/SPEC-CON-003`  
**Logged:** discovered while diagnosing a live user-reported Contacts bug (a malformed `DB.con` record with no `id` could not be deleted or edited through the UI)  
**Detail:** List-render functions generate row action buttons via string concatenation, e.g. `onclick="delCon('" + c.id + "')"`. If a record's `id` field is JS `undefined` (a malformed/legacy record), string concatenation coerces it to the literal text `undefined`, so the generated handler calls e.g. `delCon('undefined')` — a **string**, not the real value. The corresponding delete/edit function then compares the record's real `undefined` id against the string `'undefined'`, which never matches — the action silently no-ops with no error surfaced to the operator. `rSup()`, `rLI()`, and `rPO()` use the identical pattern and would exhibit the same failure mode if any `DB.sup`/`DB.li`/`DB.po` record were ever missing its `id`.  
**Decision:** Backlogged for `sup`/`li`/`po` — no such malformed record has been reported for those entities, so no preemptive backfill was applied (fixing confirmed defects, not guessing at unconfirmed ones). If a similar report surfaces for any of these entities, apply the same fix already shipped for Contacts (`REQ/SPEC-CON-003`): a backfill function assigning a fresh `id` via `uid()` to any record missing one, run at the same points `backfillRefNums()` already runs (`initApp()`, post-restore, post-`pullAll()`).

### DATA-GAP-005 — Backfilling a Contact's `id` can orphan its Sheets sync row if the contact was previously pushed with a blank Contact ID column
**Area:** `FIELD_MAPS.co` (maps `id` → `'Contact ID'`), `co` is in `idKeyedEnts` (matched on pull by `r.id === p.id`) — interaction with `backfillConIds()` (`REQ/SPEC-CON-003`)  
**Logged:** found by schema-migration-reviewer during `SPEC-CON-003`'s review — `id` is treated as sync-irrelevant by that REQ/SPEC, but `FIELD_MAPS.co` actually does sync it as the `Contact ID` column and matches pulled rows by it.  
**Detail:** If a malformed contact (missing `id`) was ever pushed to Sheets before this fix, its `Contact ID` column in the spreadsheet would already be blank. Once `backfillConIds()` assigns that contact a fresh local `id`, the next push/pull no longer matches that existing blank-`Contact ID` row — Apps Script's upsert-by-key creates a **new** row instead of updating the old one, leaving a duplicate/orphaned blank-`Contact ID` row in the spreadsheet with no automated reconciliation.  
**Risk level:** Low — requires the specific sequence of (1) a malformed id-less contact existing, (2) having been pushed to Sheets before `backfillConIds()` ever ran locally, and (3) Sheets sync being configured at all (opt-in). Same general shape as the already-accepted `SEC-GAP-011` (no timestamp-based conflict resolution on sync) — this is a new, concrete instance of that broader class, not a new architecture risk.  
**Decision:** Accepted, not fixed in `SPEC-CON-003`. `backfillConIds()`'s job is to make local delete/edit work again — reconciling a pre-existing duplicate Sheets row (if one exists) requires manual cleanup in the spreadsheet, same as any other duplicate-row cleanup already documented in `docs/reporting-pipeline-runbook.md`. No local data is lost or corrupted either way.

### IMPORT-GAP-001 — CSV import of a multi-line quoted field (e.g. a wrapped Notes/Address cell) tore it into multiple phantom records with real, non-`isPhantomRecord()`-detectable ids *(Fixed v2.9.71, REQ/SPEC-DATA-003)*
**Area:** `parseImportCSV()` (`index.html`), used by `processImport()` for every CSV import type (`sup`/`li`/`inv`/`po`/`ord`/`co`) — the Import Data tab's CSV upload path only; not Google Sheets sync.
**Logged:** 2026-08-31, user-reported live corruption — the Suppliers tab had "majorly" corrupted, with several rows turning out to be fragments of one other supplier's multi-line Notes/address content, each fragment holding its own real, sequential `SUP-####` reference number and dash placeholders in every other column.
**Root cause, confirmed in code:** `parseImportCSV()` split the raw CSV text into "rows" on every literal newline (`text.trim().split(/\r?\n/)`) **before** any CSV quote-state tracking existed, and its per-line quote-toggling loop reset `inQuote = false` fresh on every physical line. RFC 4180 explicitly permits a quoted CSV field to contain a literal embedded newline — exactly what a wrapped, multi-line Notes/Address cell copied from Excel or Google Sheets produces when exported to CSV. Every internal newline inside such a field was treated as a hard row boundary regardless of quote state; if a resulting line-fragment itself contained a comma, it was split again into further misaligned columns. `processImport()`'s `sup` branch has exactly one guard (a non-empty `Supplier Name` column) and pushes any row passing it as a brand-new record with a real `id: uid()` — so every newline-torn fragment became a permanent record, and `backfillRefNums()` (which runs on every app boot, JSON restore, and `pullAll()`) assigned each one a genuine, sequential `SUP-####` the next time the app loaded, indistinguishable at a glance from a real supplier.
**Why the existing phantom-record scanner (`REQ/SPEC-DATA-002`) could not catch this:** `isPhantomRecord()` is `return !rec.id;` for every non-Contact entity. Every fragment record has a real, non-empty `id` — this is a structurally different defect class (valid id, garbage content in the wrong field) from the one that tool was built to detect (missing/falsy id, from the now-fixed `SYNC-GAP-001`).
**Confirmed NOT the cause:** the Google Sheets sync path. `mapRec()`/`unmapRec()` move data as JS object properties keyed by header name (one field per Sheet cell, no delimiter-based joining/splitting), and `apps-script/Code.gs` reads/writes exclusively via `SpreadsheetApp`'s native cell-array APIs — confirmed by reading the entire file, zero `.split(` calls anywhere. Re-importing a CSV file with a multi-line quoted field is the only trigger.
**Fix:** rewrote `parseImportCSV()` as a single-pass parser over the whole input text with continuously-tracked quote state — a newline is a row separator only when not inside an open quote, so a multi-line quoted field's internal newlines are correctly preserved as field content instead of being treated as row boundaries. Also added RFC 4180 escaped-quote (`""` → literal `"`) support the old parser never had. Shared by all six CSV import types; fixing the one parser fixes all of them uniformly. Went through requirements-gate (PASS, 2 advisories), spec-gate (PASS — every AC, including escaped-quote and unterminated-quote safety, independently verified by actually running the proposed code against adversarial inputs, plus the full test suite run against the patched file), and build-gate (PASS — the "exactly 5 tests fail on revert" mutation-test claim verified precisely). 10 new tests, closing a pre-existing zero-coverage gap for Supplier CSV import specifically. **No retroactive cleanup performed by this fix** — the operator had already manually identified and removed the fragment records from their live data and taken a backup before this REQ was scoped; this fix prevents recurrence on future imports only.

---

## Sync

### SYNC-GAP-001 — `Push All` / `Sync` is a destructive clear-and-rewrite for other operators' Sheets records
**Area:** `syncAll()` / `pushAll()` → `handleBulkUpsert` in `apps-script/Code.gs`  
**Logged:** v2.9.22 (sync layer review)  
**Detail:** The `bulk_upsert` action in `Code.gs` clears all data rows from a sheet tab and rewrites it entirely from the calling operator's local data. If Operator A runs Push All or Sync while Operator B has records in Sheets that A doesn't have locally (because A hasn't pulled since B pushed), those records are silently deleted from Sheets. Individual record auto-saves (`syncEnt`, called on every save) use row-level upsert and are safe for concurrent use. Only the bulk operations (`syncAll`, `pushAll`) are destructive.  
**Risk level:** Low if operators work on disjoint datasets (separate buyers/invoices). HIGH if operators share or cross-reference the same records.  
**Process rule (enforced by discipline, not code):** Only one operator runs Push All at a time. Always pull before pushing. Individual save auto-sync is safe at all times.  
**Decision:** Accepted at 3-operator scale with process discipline. Architectural fix (server-side merge) is out of scope for a localStorage-first app.

---

## SDLC & Process

### SDLC-GAP-001 — Version identity inconsistency across the codebase
**Area:** `<title>`, nav version badge, in-app changelog, `AI_SYSTEM_PROMPT`, `CLAUDE.md`, `STACKD_CONTEXT.md`  
**Logged:** v2.9.14 (audit)  
**Detail:** At the time of the v2.9.14 audit, `<title>` and the nav badge displayed v2.9.10; `AI_SYSTEM_PROMPT` declared v2.9.13; `CLAUDE.md` declared v2.9.13; `STACKD_CONTEXT.md` referenced v2.9.12 as current. The in-app changelog was frozen at v2.9.10. Version identity was fractured across at least 5 locations. Fixed in v2.9.14. The "On version delivery" checklist in `CLAUDE.md` must be followed on every release to prevent recurrence.  
**Decision:** Resolved. Checklist-enforced going forward.

---

## Data Safety

### BACKUP-GAP-001 — No backup/recovery mechanism audited or enforced *(Partially resolved v2.9.23)*
**Area:** All data — `localStorage` is the sole persistence layer  
**Logged:** v2.9.15 (LLM Council audit verdict 2026-06-04)  
**Detail:** The app holds live invoices, POs, shipments, payments, quotes, and supplier records with no server-side persistence, no transaction log, and no automatic backup. `localStorage` is wiped by: browser "Clear site data", private/incognito browsing, device failure, browser profile corruption, or OS reinstall. The JSON export (Settings → Data → Export All) is the only recovery path. **The council rated this the highest-probability failure mode — above any security gap.**  
**Resolved in v2.9.23:**
- DR procedure documented and tested — see `docs/dr-procedure.md`
- Export expanded to include QR rates, custom ports, custom payment terms, custom UOM, and migration flags (previously missing from backup)
- Export snapshot version bumped to `_version: 2`
**Remaining gap:** No automatic backup — export must be triggered manually by the operator. No periodic reminder prompt implemented.  
**Decision:** DR procedure complete. Automatic backup / periodic reminder deferred to post-pilot. Full resolution: Supabase backend (v3.0.0) provides server-side persistence.

### BACKUP-GAP-002 — localStorage quota cliff with no guard *(Fixed v2.9.24)*
**Area:** All `localStorage` writes — `sv()`, `saveAll()`, `stackd_co_*` keys  
**Logged:** v2.9.15 (LLM Council audit verdict 2026-06-04); **Fixed:** v2.9.24  
**Detail:** Browser `localStorage` has a hard limit of approximately 5–10 MB (varies by browser). When the limit is reached, `localStorage.setItem()` throws a `QuotaExceededError` silently — no data is written, no user feedback is shown, and the app continues as if the save succeeded.  
**Fixed in v2.9.24:**
- `sv()` `QuotaExceededError` handler upgraded from a 9-second dismissible toast to `showQuotaModal()` — a blocking overlay modal with a one-click "Export Backup Now" button that immediately triggers `expAll()`. Cannot be silently missed.
- `onCoLogoUpload()` `localStorage.setItem` wrapped in try/catch with `showQuotaModal()` on quota error — logo write was previously outside `sv()` and had no error handling at all.
- `checkStorageQuota()` init-time 75%/90% toasts remain as early warnings.
**Remaining open item:** `navigator.storage.estimate()` (more accurate than byte-counting) — deferred; current heuristic is sufficient for practical purposes.

### SDLC-GAP-003 — No staging/preview environment for PR review *(Fixed — REQ-SDLC-003)*
**Area:** SDLC — branch preview, PR testing before merge  
**Logged:** v2.9.24 (LLM Council verdict 2026-06-06)  
**Detail:** There is no way to preview a PR branch as a running app before merging. GitHub Pages serves static HTML without executing JS (wrong MIME type). The obvious fix — Netlify PR preview deployments — is blocked by a structural constraint: `localStorage` is origin-scoped, so a preview on `*.netlify.app` presents an empty app to reviewers with no data. The council unanimously identified this as a show-stopper for Netlify-style previews.  
**What was in place before this fix:** GitHub Actions CI (`qa.yml`) runs `node tests/run.js` on every PR — catches regressions automatically, but never let anyone see a PR's UI running before merge.  
**Council recommendation (2026-06-06) — corrected during REQ-SDLC-003's check-first, only half right:** the council proposed a same-origin preview at `stkdcfpm.github.io/stackd-ops/preview/PR-N/`, claiming this "solves both MIME type and origin isolation in one move." The MIME-type half holds. **The origin-isolation half does not** — independently verified against GitHub's own documentation, not merely assumed: GitHub Pages automatically redirects a repository's default `<user>.github.io/<repo>/` URL to that repository's configured custom domain once one is set. Since `stackd-ops` already has `app.getstackdops.com` configured, *any* preview hosted within this same repository — any branch, any path — would still resolve onto the production domain. And `localStorage` is partitioned by origin only, never by path, so a same-repo preview would read and write the exact same data the live app uses — worse than no preview at all, since a reviewer could unknowingly mutate real financial records.  
**Decision — corrected design, shipped:** a second, dedicated public repository, `stkdcfpm/stackd-ops-preview`, with GitHub Pages enabled and **no custom domain of its own** — this is what actually provides a separate origin from `app.getstackdops.com`, something the original single-repo recommendation could never achieve. Two new GitHub Actions workflows in `stackd-ops` (`preview-deploy.yml`, `preview-cleanup.yml`) copy each open PR's `index.html` to `stkdcfpm.github.io/stackd-ops-preview/PR-N/` and tear it down on close, using a fork-safe `pull_request` trigger (not `pull_request_target`, which would expose the cross-repo deploy token to a malicious fork PR). **Accepted, disclosed residual limitation:** all previews within the second repository still share one `localStorage` bucket with each other — no scheme gives per-path storage isolation on any static host — mitigated by defaulting every preview session to Demo Mode data via the PR comment's own instructions, not enforced in code. Netlify remains deferred indefinitely unless `SEC-GAP-003` (API key in browser) is escalated to require a server-side proxy.  
**Revisit trigger (REQ-INTEG-001 Phase 2, 2026-08-25) — resolved:** flagged as a real risk for testing financial-trigger workflows against production data with no staging environment. This fix directly closes that trigger, ahead of Payment Allocation sub-phase 2c.

### SDLC-GAP-002 — Gate evidence trail exists only in chat, not in persistent artefacts
**Area:** Agent pipeline — `requirements-gate`, `spec-gate`, `build-gate`, `security-gate`  
**Logged:** v2.9.14 (BABOK / agent architecture audit)  
**Detail:** Gate agents produce structured reports in the Claude chat session. These reports are not persisted to Git, Notion, or any durable store. A gate PASS in session has no artefact that proves it ran. This means the audit trail only exists in Claude session history (ephemeral) and is not verifiable by a third party or auditor. The agent architecture doc notes "Every gate produces a logged evidence record" but this is aspirational — the Notion MCP integration is not yet wired.  
**Options for post-pilot:**
- Write gate output to a `docs/gate-evidence/` directory in Git as markdown files
- Wire Notion MCP to post gate results to the Requirements Tracker
- Add a mandatory "evidence tag" to every PR that references a gate run  
**Decision:** Deferred. Implement before ICO registration or first external client onboarding.

---

## Process & Accounting

### PROC-GAP-001 — Multi-currency KPI aggregation without FX conversion *(FIXED v2.9.15)*
**Area:** Dashboard → KPI tiles (Invoice Revenue, Net Profit, Outstanding from Buyers, Net Cash Position)  
**Logged:** v2.9.x (LLM Council audit verdict 2026-06-04); **Fixed:** v2.9.15  
**Detail:** Prior to v2.9.15, dashboard KPI aggregations totalled amounts across USD, GBP, and BBD invoices as if they were the same currency — no FX conversion applied, no warning shown. An operator making margin or cash flow decisions from the dashboard was working from silently incorrect mixed-currency figures. The council rated this a business-correctness failure, not a display issue, and required an interim warning before any second operator was onboarded. Fixed in v2.9.15 by adding `toGBP()` helper (converts via stored `QR` FX rates) and applying it to all dashboard KPI aggregations. KPI tiles are now labelled "≈ GBP" to indicate converted values. Residual risk: KPI accuracy depends on QR FX rates being current; stale rates produce approximations rather than hard errors, which is acceptable for operational dashboards.  
**Decision:** Resolved. Fixed before any second operator was onboarded, satisfying the council's pre-rollout condition.

---

### PROC-GAP-002 — EUR has no FX conversion path in `toGBP()`/`fromGBP()`

**Area:** Shared currency-conversion mechanism (`toGBP()`, `fromGBP()`), used by Invoices, Purchase Orders, and the Supplier Payment ledger.
**Logged:** v2.9.63 (REQ-INTEG-002-2a-fix, discovered during requirements-gate review while designing `getPOEffectiveDep()`'s reconciliation logic).
**Detail:** `toGBP()`/`fromGBP()` (and the `QR`/`QR_DEFAULTS` rate tables behind them) have branches for USD, RMB/CNY, and BBD only — there is no `fxGBPEUR` rate and no EUR branch. An EUR amount passed to either function falls through to the final `return n;`, i.e. is silently treated as numerically equal to GBP (no rate applied at all). `pf-cur` (PO currency) and several other currency fields across the app do offer EUR as an option, so this gap is reachable in normal use, not merely theoretical.
**Status:** Open — Backlog, not scheduled.
**Note:** Discovered while building `getPOEffectiveDep()`'s currency reconciliation for the Supplier Payment ledger fix (REQ-INTEG-002-2a-fix). That fix does **not** solve this gap — it explicitly guards against it (a currency allow-list, `PO_DEP_RECONCILE_CURS`, excludes EUR, so a EUR-denominated PO simply falls back to its legacy, unreconciled `PO.dep` figure rather than risk a silently wrong converted number). Fixing the underlying gap would mean adding a real `QR.fxGBPEUR` rate, wiring it into `toGBP()`/`fromGBP()`, and extending every currency dropdown that should offer EUR consistently — a change to the shared FX mechanism used everywhere, not a scoped fix, and out of scope for the Supplier Payment ledger work. Revisit if/when EUR-denominated transactions become operationally significant enough to justify the shared-mechanism change.

---

### PROC-GAP-003 — NGN/GHS have the identical unlogged FX-conversion gap as EUR (`PROC-GAP-002`)

**Area:** Shared currency-conversion mechanism (`toGBP()`, `fromGBP()`), used by Invoices, Purchase Orders, and both Payment ledgers.
**Logged:** v2.9.77 (REQ-INTEG-002-2c, found during requirements-gate research into the Invoice currency dropdown's full option list).
**Detail:** The Invoice currency dropdown (`if-cur`, `index.html:1150`) offers six options — USD/GBP/EUR/BBD/NGN/GHS — but `toGBP()`/`fromGBP()` only have branches for USD/RMB-or-CNY/BBD (identical to `PROC-GAP-002`'s own description for EUR). An NGN or GHS amount passed to either function silently falls through to the final `return n;` — treated as numerically equal to GBP, with no rate applied. This is the same defect class as `PROC-GAP-002`, just against two more currencies that were never previously named in this gap log.
**Status:** Open — Backlog, not scheduled. Same disposition as `PROC-GAP-002`: REQ-INTEG-002-2c explicitly guards against it rather than fixing it — `pm-cur` (the buyer-payment currency select) never offers NGN/GHS as options, and an NGN/GHS invoice's own payments are forced to carry `inv.cur` itself (never a substitute currency), so the gap is never silently triggered by anything this REQ ships; it is inherited, unfixed, from the pre-existing `toGBP()`/`fromGBP()` mechanism.
**Note:** Fixing this (like `PROC-GAP-002`) means extending the shared FX mechanism used everywhere — out of scope for a buyer-payments REQ. Revisit alongside `PROC-GAP-002` if/when EUR/NGN/GHS-denominated transactions become operationally significant enough to justify the shared-mechanism change.

---

### ACCT-GAP-001 — `renderAccts()`'s per-invoice/per-supplier view sums mix currencies without conversion

**Area:** Accounts tab (`renderAccts()`) — per-invoice view's "Sup. Dep. Paid"/"Sup. Bal. Due" columns, and per-supplier view's "Dep. Paid"/"Bal. Due" columns.
**Logged:** v2.9.64 (REQ-INTEG-002-2a-fix-2, found during manual testing of v2.9.63's Accounts totals bar — that specific bug was fixed; this adjacent, pre-existing one was found and deliberately deferred rather than folded into the same fix).
**Detail:** Both sections sum a PO's (or a set of POs') deposit/balance figures without converting through `toDisp()` first, then display the raw sum labeled with a single currency (the linked invoice's currency, for the per-invoice view; no currency label at all, for the per-supplier view). Whenever a linked PO's own currency differs from its invoice's — or a single supplier's POs span more than one currency — the displayed figure is a meaningless mixed-currency sum, the same underlying defect class as the totals-bar bug fixed in REQ-INTEG-002-2a-fix-2, just not fixed at these two sites.
**Status:** Fixed — v2.9.65 (REQ-CUR-002).
**Note:** Confirmed pre-existing, not introduced by v2.9.63's `PO.dep`→`getPOEffectiveDep()` reconciliation swap — the raw-sum-with-no-conversion pattern was already present at both sites beforehand (only the specific field reference changed, not the missing-conversion behavior). **Re-scoped during REQ-CUR-002's check-first:** this entry originally named only "Sup. Dep. Paid"/"Sup. Bal. Due" (per-invoice) and "Dep. Paid"/"Bal. Due" (per-supplier), but re-reading the live code found two further unconverted raw sums not named here — per-invoice `fpmFunded`/`totalToChase`, and per-supplier `totalCOGS` — all fixed together as part of REQ-CUR-002. Every affected sum now converts each linked PO's figure via `toDisp()` before summing, rendered in `QR.displayCurrency`; invoice-native columns (Invoice Total, Buyer Dep. Rec., Buyer Bal. Due) are unchanged, still shown in each invoice's own currency. Dep. Coverage % (`pct`) needed no code change — proven algebraically to be invariant to the display-currency choice once its two inputs are consistently converted.

---

## External Services — FPM Website (fpmsg.co.uk)

### CHAT-GAP-001 — AI chat conversation history includes prospect PII in Anthropic API calls

**Area:** fpmsg.co.uk — AI chat assistant (`index.html` chat IIFE) → Cloudflare Worker → Anthropic API  
**Logged:** v1.0 AI chat release (2026-06-19); SPEC-001 §9  
**Detail:** Once a prospect enters their name (turn N in `contact_capture` phase) and email (turn N+1), both values are present in `state.messages`. The full message history is sent to `/api/chat` on every subsequent turn, meaning name and email are transmitted to Anthropic's servers as part of the conversation context. SPEC-001 §9 documents this as architecturally incompatible with strict withholding: removing prior messages would break conversational coherence.

**Mitigation in place:**  
- Anthropic's standard Commercial Terms incorporate a Data Processing Addendum with Standard Contractual Clauses (Module 2) and UK GDPR Addendum — applicable automatically, no separate signing required.  
- Anthropic does not train on API inputs or outputs under Commercial Terms.  
- Default retention: inputs and outputs deleted within 30 days.  
- Privacy notice at fpmsg.co.uk/privacy.html discloses the Anthropic data flow and retention period (published 2026-06-19).  

**AC-DM-001.5 — Zero Data Retention (ZDR):** Assessed 2026-06-19. ZDR requires a minimum ~$100K/year annual commitment reviewed per-organisation — not appropriate at pilot scale. Standard DPA + SCCs + 30-day retention is the applicable safeguard. Gate closed; no further action required at current volume.  

**AC-DM-001.6 — Web3Forms DPA:** DPA request email sent to hello@web3forms.com on 2026-06-19. Status: **pending response**. Web3Forms stores form submissions for 30 days (free plan) / 1 year (pro plan). Full lead payload (name, email, transcript) is transmitted on confirm-click.  

**Risk level:** Low at pilot scale. Becomes a formal review point before onboarding first external client or ICO registration.  
**Decision:** Accepted. Standard Anthropic DPA is sufficient safeguard at current scale. Web3Forms DPA to be confirmed and recorded here when received.

---

## Order Requests

### ORD-GAP-001 — Legacy-backfilled Order Requests are lower-fidelity; abandoned-Quote PO/Invoice not re-attributed *(Open, accepted)*
**Area:** `backfillOrderRequests()`, `activeQuoteId` reassignment (`index.html`)
**Logged:** v2.9.44 (2026-07-11), per SPEC-ORD-001-v3 §9
**Detail:** Two accepted, documented limitations of the Order Requests feature:
1. **Legacy-backfilled records are lower-fidelity.** Contacts with an enquiry history but no linked Quote are backfilled into one Order Request per Contact (not one per enquiry, since individual enquiries can't be reliably separated into distinct requests), marked `_backfilled: 'legacy-unstructured'`. These records have no original per-enquiry outcome/reason captured — a placeholder reason string is used where an outcome is inferred.
2. **Abandoned Quotes aren't re-attributed.** If an operator creates a new Quote for an Order Request after abandoning a previous one (via "Create Quote" a second time), `activeQuoteId` reassigns to the new Quote. The abandoned Quote's own PO/Invoice (if it has one) is not automatically re-attributed or hidden — it remains independently visible in the Quotes/POs/Invoices tabs, it simply stops counting toward this Order Request's realised margin.
**Decision:** Both accepted as documented limitations, not defects to fix. Neither is expected to cause data loss or incorrect financial calculation — only a lower level of historical detail (limitation 1) or a manual-tracing requirement if an abandoned Quote's PO/Invoice needs separate attention (limitation 2).

### ORD-GAP-002 — `update_order_line` AI action has no corresponding read tool *(Open, accepted)*
**Area:** `AI_TOOLS`, `handleAIAction()`'s `update_order_line` branch (`index.html`)
**Logged:** v2.9.45, per SPEC-ORD-002-v5 §8
**Detail:** The AI assistant can propose a line-item field update (`update_order_line`) but has no `get_order_lines`-style read tool to query an Order Request's current line state before proposing — the same read/write asymmetry already logged for other entities under AI-GAP-008's precedent (e.g. `create_po` needing a supplier name resolved with no `get_suppliers` tool). Without a read path, the AI can only act on line state the user has described to it in-conversation, not verify it against what's actually stored.
**Decision:** Accepted, explicitly out of scope per REQ-ORD-002-v2 §3. Natural follow-up once real usage shows how often this gap is actually hit in practice — same recommended fix shape as AI-GAP-008 (add a scoped read tool).

### ORD-GAP-003 — RFQ commit ↔ Quote drift: no back-reference, no staleness warning *(Fixed v2.9.58)*
**Area:** `ordConvertToQuote()` / `openConvertToQuote()` (`index.html:2799-2815`, `10555-10563`)
**Logged:** 2026-08-23, found during a factual investigation of the proforma → email → approval → invoice/deposit workflow (pre-automation scoping), verified by direct code read
**Detail:** When an Order Request line's committed RFQ response (`line.committedResponseId`, set by `ordCommitRfqResponse()`, `index.html:2996-3005`) is converted into a Quote, the pushed Quote line object — `{ rid: uid(), supId: resp.supId, desc: l.itemSpec, qty: l.baseQty || 1, uom: 'pcs', cost: fromGBP(toGBP(resp.cost, resp.currency), qCur), cbm: resp.cbm || 0, dg: !!resp.dg, dutyPct: resp.dutyPct || 0 }` (`index.html:2809-2812`) — carries no `ordId`, `lineId`, or `responseId` field back to its source. `openConvertToQuote()`/`openQte()` also always start a brand-new Quote (`EI.qt = null; cQL = [];`, `index.html:10012`), never update an existing one. Consequence: if an operator commits a *different* RFQ response on the same Order Request line after a Quote has already been created from the prior commitment, the existing Quote has no way to be identified as stale — nothing links back to it, and nothing flags the divergence. The only linkage that exists at all is the whole-Order-Request-level `activeQuoteId` (`index.html:2740`, `10332`), which points to the most recently created Quote but is never re-validated against later RFQ commits.
**Risk:** a buyer-facing Quote (and anything derived from it — a PO via `qteToPoConvert()`, or in principle an Invoice, though no such conversion path currently exists — see the current-behavior investigation this gap was found during) can carry a supplier price the operator has already superseded on the Order Request, with no mechanism anywhere in the app to surface the mismatch.
**Decision:** Fixed v2.9.58 (REQ/SPEC-INTEG-001 Phase 1). Each Quote line pushed by `ordConvertToQuote()` now carries `sourceOrdId`/`sourceOrdLineId`/`sourceRfqResponseId` back to its source, and `saveQte()`'s line-construction mapping carries these through on every save (not just the first — an easy-to-miss gotcha, since that mapping is an explicit field allowlist, not a passthrough). New `renderQteSourceDriftWarn(q)`, wired into `editQte()`, flags the Quote with a read-only warning banner if the Order Request line's current `committedResponseId` no longer matches what the Quote line was created from, or if the source Order Request has been deleted entirely (two distinct messages). Detection and a visible warning only — the Quote is never auto-updated. Scope note: this fix addresses the Quote side of the risk above; the PO/Invoice side is separately covered by `PO-GAP-003`'s fix, and no Quote→Invoice conversion path exists to carry the risk any further in that direction (confirmed by direct search).

### ORD-GAP-004 — Order Request stage does not auto-advance on "Progress to Invoicing" *(Open, backlog)*
**Area:** Order Management / REQ-INTEG-001 follow-up
**Logged:** 25 August 2026, found during a fact-finding investigation into why REQ-INTEG-001 Phase 2's original ask (auto-advancing a linked Order Request's stage on "Progress to Invoicing," gated by `ordCanTransition()`) never made it into the shipped feature
**Detail:** Phase 2 (v2.9.60) ships "Progress to Invoicing" as an audit-trail-only action — it logs an event and optionally records a manual Quote-link, but never touches any `DB.ord` record's `stage` and never calls `ordCanTransition()`. This was the original intent behind the feature, but it was narrowed to the manual, optional Quote-link design during `REQ-INTEG-001-phase2-v1`'s drafting (commit `83c7cf0`) — confirmed via direct investigation to be **not** a rejected requirements-gate finding (neither review round of Phase 2's requirements-gate raised or discussed Order Request stage auto-advance at all) and **not** a deliberate, explicitly-recorded decision to exclude it, but an unflagged scope narrowing during translation of a freeform business reply into the written requirement — the reply described the manual-link outcome but didn't explicitly rule out a legality-gated stage advance, and that specific narrowing was made silently rather than surfaced as its own open question the way the Quote-link's shape was.
**Note:** The original technical blocker (no PO record carries both `quoteId` and `invId`, breaking an Invoice→PO→Quote→OrderRequest lookup) no longer fully applies. Phase 1 (REQ-INTEG-001) added `sourceOrdId` as a real back-reference on Quote, opening a different, untested path: Invoice → linked Quote (via Phase 2's optional Quote-link field) → Quote's `sourceOrdId` → Order Request, gated through the existing `ordCanTransition()` legality check. Feasibility of this path has not been investigated.
**Decision:** Open — backlog, not scheduled. Revisit only if the manual Order Request stage update becomes a real, felt friction point in practice.

---

## Contacts

### CON-GAP-001 — No automated purge of stale contacts
**Area:** Contacts / GDPR
**Detail:** Contacts not contacted in >700 days are flagged with a "Stale" badge in the UI. No automated deletion or purge mechanism exists — manual deletion only.

### CON-GAP-002 — Soft email dedup only
**Area:** Contacts / dedup
**Detail:** Email deduplication is soft: the user can force-create a separate record for a duplicate email. Edit-path email changes are not checked for duplicates. No hard uniqueness enforcement on the email field.

### CON-GAP-004 — Deleting a contact leaves dangling sourceContactId on quotes
**Area:** Contacts / data integrity
**Detail:** Deleting a contact does not remove or null the `sourceContactId` reference on associated quotes. Runtime guards in `saveQte()` and `delQte()` use `if (convC && ...)` / `if (relC && ...)` — these no-op safely if the contact is not found.

### CON-GAP-005 — Restoring v2 backup preserves live contacts
**Area:** Contacts / import
**Detail:** If a backup file does not contain a `con` key (e.g. a pre-v2.9.27 backup), `doImport()` preserves the current live DB.con rather than clearing it. The WARNING dialog text ("This will replace ALL current local data") is not updated to reflect this contact-specific exception.

### CON-GAP-006 — CSV/webform-created Contacts never get a CON-#### reference number
**Area:** Contacts / reference numbers
**Logged:** v2.9.48 (found by schema-migration-reviewer while reviewing SPEC-ORD-003's new Order Request CSV import path)
**Detail:** The inline Contact-creation object in `processImport()`'s new `ord` branch omits `num` (no `nextRefNum(DB.con,'CON')` call) — this exactly mirrors a pre-existing gap already present in `processImportRecords()`'s `co` branch (`index.html:6731-6761`, also omits `num`). Not a new gap, but now propagated to a second creation path. Not a crash risk — the only render site (`con-title`) guards with `c.num ? ... : ''`. Not fixed in v2.9.48 to keep that change's scope to the CSV-import wiring itself; logged here so it isn't silently re-inherited a third time by a future import path without being noticed.

---

## Event Log

### EVT-GAP-001 — No user-visible warning when 2,000-event cap is hit
**Area:** Event log / UX
**Logged:** v2.9.28
**Detail:** When `DB.events` reaches 2,000 entries and a new event is logged via `logEv()`, the oldest entries are silently dropped (FIFO trim). No toast, modal, or indicator is shown to the user. Oldest events are lost without warning. At ~200 bytes/event, the cap is reached after sustained high-frequency activity. Expected impact: low in pilot phase.

---

## AI Assistant

### AI-GAP-001 — No agentic order flow actions *(Narrow scope resolved v2.9.30)*
**Area:** AI Assistant — `sendAIMsg()`, `AI_SYSTEM_PROMPT`
**Logged:** v2.9.27 (audit 2026-06-21)
**Resolved (narrow scope):** v2.9.30
**Detail:** The AI assistant was a conversational Q&A tool only with no ability to pre-fill portal modals.
**Delivered in v2.9.30 (narrow scope — REQ-AI-GAP-001):** `parseAIAction()` detects and strips `@@ACTION...@@END` blocks from AI replies. `handleAIAction()` pre-fills PO, Quote, Shipment, and Contact modals from the AI-suggested payload. A "Review in [Form]" button appears below the reply. No record is created without explicit operator Save. `AI_SYSTEM_PROMPT` updated with action block instructions. 7 unit tests added (242/242 pass).
**Remaining open (broad scope — v3.0.x):** Agentic multi-step flow — AI reads context (quote, contact, rates), proposes a sequence of operations (create PO → notify forwarder → log shipment), operator approves each step. Requires significant architectural change beyond current single-file, no-server design. Intersects with SEC-GAP-003 (API key in browser) and would require server-side proxy.
**Decision (broad scope):** Deferred to v3.0.x. Requires requirements gate before any build work begins.

### AI-GAP-006 — Three of nine creatable entities still not supported by `handleAIAction()` pre-fill *(Fully resolved v2.9.55 — Invoices, Line Items, Credit Notes shipped)*
**Area:** AI Assistant — `handleAIAction()`, `AI_TOOLS`, `AI_SYSTEM_PROMPT`
**Logged:** v2.9.40 (2026-07-08); scope expanded same day to cover all tabs, not invoices alone; Suppliers + Buyers delivered v2.9.41 (2026-07-08)
**Detail:** `handleAIAction()` originally supported four action types — `create_po`, `create_quote`, `create_shipment`, `create_contact`. A full audit of every `open*()` modal-creation function in `index.html` found five more creatable entities with no AI action equivalent: Invoices, Suppliers, Line Items (product catalogue), Buyers, and Credit Notes. Payments are excluded from scope — always created in the context of an existing invoice, no standalone tab-level action to add.

**Delivered in v2.9.41:**
- `create_supplier` → `{ name, country, currency, contactPerson, email, phone, notes }` — pre-fills `openSup()`. Simplest of the five: only `name` is required, no dropdown dependencies, no blocking prompts.
- `create_buyer` → `{ name, contactName, email, phone, address, currency, paymentTerms, creditLimit, notes }` — pre-fills `openBuy(null)`. Name required, case-insensitive duplicate hard-blocked at save time (unchanged — pre-fill does not bypass `saveBuy()` validation).
- Both follow the existing pattern exactly: AI proposes → "Review in [Form] form" button → operator reviews and clicks Save → nothing auto-commits.
- `AI_SYSTEM_PROMPT` action block instructions updated; `actionLabels` map in the review-button renderer updated.
- 2 new regression tests (`handleAIAction: create_supplier ...`, `handleAIAction: create_buyer ...`); a test-harness gap was also fixed (`mockEl` lacked `appendChild()`, needed by `openSup()`'s `populateDialCodes()` — no test had exercised that code path before). 303/303 tests pass.

**Delivered in v2.9.55 (REQ/SPEC-AI-GAP-002), closing all three remaining entities:**
1. **Invoices** — new `create_invoice` action in `handleAIAction()` rejects before opening the modal if `lineItems` is empty/missing; maps payload `cost`/`price` onto the real invoice line item fields (`unitCost`/`up`); never sets `#if-n` itself (left to `openInv()`'s own `nextInvNum()`); never honors an AI-suggested `num`. The Buyer closed-set-dropdown blocker is unblocked by the new `get_buyers` read tool (see AI-GAP-008) rather than by a `quickAddBuyer()` chain.
2. **Line Items** — new `create_line_item` action rejects only if `desc`/`supId` is missing, matching `vLI()`'s real minimum-field validation exactly (a correction inherited from this REQ's own requirements-gate v1 finding, which had wrongly assumed Cost/UOM were mandatory too). The Supplier closed-set blocker is unblocked the way this gap's v2.9.41 update anticipated: the AI can call `create_supplier` first, then `create_line_item`, in one conversation.
3. **Credit Notes** — new `create_credit_note` action opens `ov-cn` via `openNewCN()`, its own distinct validation path as anticipated, correctly branching on `goodwill` vs. `linkedInvNum` and calling `onCNTypeChg()`.

10 new tests. Independent build-gate review confirmed all three field mappings/validation guards trace correctly to their real underlying functions (`vLI()`, the real invoice line-item shape, `openNewCN()`/`onCNTypeChg()`), with one small cosmetic gap caught and fixed in the same round: the `actionLabels` map used by the "Review in [Form] form" button hadn't been extended for the three new action types, so it briefly rendered the raw action key (`create_invoice`) instead of a friendly label (`Invoice`) — fixed same-day.

**Decision:** Closed. All nine creatable entities now have an AI action equivalent.

### AI-GAP-007 — Action block emission is non-deterministic; model sometimes describes manual steps instead of emitting `@@ACTION` *(Mitigation confirmed effective on retest — v2.9.42)*
**Area:** AI Assistant — `sendAIMsg()`, `AI_SYSTEM_PROMPT`, all six `handleAIAction()` action types
**Logged:** v2.9.41 (2026-07-08), live user acceptance testing session
**Detail:** In a single live test pass covering all six supported actions with clear, unambiguous, fully-detailed requests, **3 of 6 attempts failed** — the AI described manual UI steps ("go to the X tab, click + New X, fill in these fields...") instead of emitting the structured `@@ACTION` block, even though the system prompt explicitly instructs: "When the user clearly requests creation of a [type] and sufficient detail is present, embed an action block." Failures were not confined to the two newly-shipped actions (Supplier) — they also hit **Contact and Shipment**, both unchanged since v2.9.30. Successes (Buyer, Quote) used the exact same prompt phrasing and level of detail as the failures. This rules out a code/dispatch defect — `handleAIAction()`, the action-label map, and the modal pre-fill logic are all confirmed correct via the passing tests. The failure is in the model's inconsistent adherence to the instruction, not in the surrounding application code.
**Test evidence (2026-07-08, one message per action, same session structure):**
| Action | Request detail level | Result |
|---|---|---|
| Buyer | Full detail | ✅ Action block emitted, modal pre-filled correctly |
| Supplier | Full detail | ❌ AI said "the tools available to me can only query existing data" — described manual steps |
| Purchase Order | Missing supplier (test-case error, not a system fault) | Correctly asked a clarifying question — expected behavior, not a failure |
| Quote | Full detail | ✅ Action block emitted, modal pre-filled correctly, including default markup |
| Shipment | Full detail | ❌ AI said "I don't have a direct tool to create shipments programmatically" — described manual steps |
| Contact | Full detail | ❌ AI described manual steps despite confirming a correct GDPR-basis summary in the same reply |
**Root cause hypothesis:** No `temperature` parameter was set on the Anthropic API call (`sendAIMsg()`), meaning every request ran at the model's default sampling temperature — a setting prone to inconsistent adherence to "always do X when condition Y holds" instructions across repeated similar prompts. The AI's own wording in failures ("the tools available to me...") suggests it may be conflating the read-only `AI_TOOLS` array (`get_invoices`, `get_payments`, `get_kpis`, `get_pos` — real Anthropic tool-use) with the separate `@@ACTION` text-block mechanism used for writes — two different systems the model doesn't reliably distinguish.
**Mitigation shipped (v2.9.41):** `temperature: 0.2` added to the Anthropic API call in `sendAIMsg()` (previously unset/default). Lower temperature makes an LLM substantially more likely to reliably follow a deterministic "always do X" instruction, at a small cost to conversational variety/warmth in phrasing. This is a mitigation, not a guaranteed fix — LLM instruction-following is inherently probabilistic and can never be made 100% reliable through prompting/sampling parameters alone.
**Not done (further mitigation options, if 0.2 proves insufficient):**
- Add a few-shot example pair directly in the system prompt showing a correct action-block emission for a clearly-detailed request, to reduce ambiguity between "action block" and "AI_TOOLS" framing
- Rename/re-frame the `AI_TOOLS` array in the prompt more distinctly from action blocks (e.g. explicitly label one "read tools" and the other "write actions") to reduce the conflation seen in the Supplier/Shipment failure wording
- Consider a lightweight client-side keyword/intent pre-check that nudges a retry if a clearly create-intent message produces no action block
**Retest evidence (2026-07-08, v2.9.42 build, same three previously-failing actions re-tested):**
| Action | v2.9.41 (temperature unset) | v2.9.42 (temperature 0.2) |
|---|---|---|
| Supplier | ❌ Failed | ✅ Action block emitted, "Review in Supplier form" appeared |
| Shipment | ❌ Failed | ✅ Action block emitted, "Review in Shipment form" appeared |
| Contact | ❌ Failed | ✅ Action block emitted, "Review in Contact form" appeared |
3 for 3 on retest — all previously-failing actions succeeded after the temperature change. Small sample (one retry each), so this is encouraging rather than conclusive, but directionally strong.
**Decision:** Temperature mitigation appears effective based on retest. Continue monitoring in normal use; revisit the further mitigation options listed above only if failures resurface at a noticeable rate. Not closing this gap outright — LLM instruction-following remains inherently probabilistic and a future model swap or prompt change could reintroduce the issue.

### AI-GAP-008 — `create_po` requires an internal `supId`; AI cannot resolve a newly-created (unsaved) supplier by name, producing a dead-end conversational loop *(Resolved v2.9.55)*
**Area:** AI Assistant — `create_po` action payload contract, `AI_TOOLS`, `handleAIAction()`
**Logged:** v2.9.42 (2026-07-08), live UAT session
**Detail:** During testing, a user tried the natural two-step flow "create a supplier, then create a PO for that supplier" in one conversation. The `create_po` payload requires `supId` — an internal `DB.sup` record ID — not a supplier name. This produced a genuine dead end:
1. User requests a PO with no supplier → AI correctly asks for one.
2. User asks to create the supplier → AI correctly emits `create_supplier`, pre-fills the modal. **The record is not yet saved** — pre-fill never auto-saves, by design (AI-GAP-001).
3. User returns to the PO request, names the supplier → AI (correctly, given its instructions) asks for the **Supplier ID**.
4. The ID does not exist yet, because step 2 only pre-filled a form the user has not clicked Save on. The AI has no way to know this — it cannot observe portal state, and nothing in the conversation signals whether the earlier action was actually saved.
5. AI repeatedly asks the user to go find and copy an internal ID string out of the Suppliers tab — a UX dead end no non-technical operator would know how to resolve, and one that can never succeed until the user manually saves the supplier and manually surfaces its ID back to the AI (which currently has no `get_suppliers` tool to look it up even if asked to retry).
**Root cause:** Two compounding problems, not one:
1. `create_po`'s payload contract exposes an internal database key (`supId`) as the field the AI must supply, instead of a human-usable identifier (name) that could be resolved server-side against `DB.sup` with fuzzy matching — the same kind of resolution already needed for Invoice's Buyer field (see AI-GAP-006 point 1) and Line Item's Supplier field (AI-GAP-006 point 2). This is the same underlying "closed-set dependency, no name-based resolution" problem identified there, now confirmed in a live test rather than only predicted from code review.
2. There is no `get_suppliers` read tool in `AI_TOOLS` (only `get_invoices`, `get_payments`, `get_kpis`, `get_pos` exist) — so even if the AI wanted to look up whether "Shandong Sample New Materials" now exists in `DB.sup` after the user saved it, it has no mechanism to check. It can only ask the user to manually find and paste the ID.
**Fix (v2.9.55, REQ/SPEC-AI-GAP-002):** delivered option (1) from the recommendation below — new `get_suppliers`/`get_buyers` read tools in `AI_TOOLS`, executed by `_aiExecTool()`, return `{id,num,name,country,currency}`/`{id,num,name,currency}` for every existing Supplier/Buyer. `AI_SYSTEM_PROMPT` now explicitly instructs the AI to call `get_suppliers`/`get_buyers` before emitting any action that depends on a supplier/buyer id, so it can look up a real id once the operator confirms the record was saved, rather than asking the operator to manually find and paste one. `create_po`'s payload contract itself is unchanged (still takes `supId`, not a name) — the dead end is closed by giving the AI a lookup path, not by adding name-to-id resolution inside `handleAIAction()` (option 2 below was not built). Confirmed the same `get_suppliers`/`get_buyers` tools also unblock the equivalent closed-set problems for `create_invoice`'s Buyer field and `create_line_item`'s Supplier field, shipped in the same version (AI-GAP-006).
**Original decision (superseded):** Backlogged. This is the same "closed-set dependency, no resolution path" problem flagged in AI-GAP-006 for Invoices and Line Items, now confirmed as a live, reproducible dead end for Purchase Orders too — despite `create_po` being one of the four original, previously-considered-solid actions. Recommended fix, in order of value: (1) add a `get_suppliers` (and likely `get_buyers`) read tool to `AI_TOOLS` so the AI can resolve a name to an ID itself mid-conversation; (2) change `create_po`'s payload to accept a supplier **name** and resolve it to `supId` inside `handleAIAction()` (case-insensitive match against `DB.sup`, same pattern as `isCN()`-style helpers elsewhere in the codebase), falling back to a clear "no matching supplier — would you like me to create one?" prompt if not found. Option (2) alone would have avoided this entire dead end. This affects `create_po` today and will affect any future `create_invoice`/`create_line_item` actions (AI-GAP-006) unless solved once, centrally.

### AI-GAP-009 — `AI_SYSTEM_PROMPT`'s documented PO status vocabulary does not match the live `<select id="po-sm">` dropdown *(Resolved v2.9.55)*
**Area:** `AI_SYSTEM_PROMPT` (`index.html:6553`) vs. the actual Purchase Order status field (`index.html:1796`)
**Logged:** v2.9.43 (2026-07-11), discovered while building `docs/workflow-bpmn.md` — a full BPMN-style Mermaid workflow diagram covering every entity's real lifecycle, cross-checked against live code rather than existing documentation
**Detail:** `AI_SYSTEM_PROMPT` tells the AI assistant: *"PO status: Draft → Sent → Confirmed → In Production → Shipped → Completed."* The real, live `<select id="po-sm">` dropdown (the only place PO status is actually set) offers exactly five options: **Draft, Sent, Deposit Paid, Settled, Cancelled** — three of the prompt's six stated values (`Confirmed`, `In Production`, `Shipped`, `Completed` — four, not three; none of these four exist in the dropdown) do not exist anywhere in the app, and two real statuses the dropdown does have (`Deposit Paid`, `Cancelled`) are entirely absent from the prompt's description.
**Consequence:** if an operator asks the AI assistant something like "what does PO status X mean" or "what statuses can a PO have," the AI's answer — driven entirely by this hardcoded prompt text, not by any live schema introspection — would be confidently wrong. This is the same class of risk `CLAUDE.md`'s "On version delivery" checklist is designed to catch ("mandatory on every version, no exceptions... Ask: 'If the user asked the AI about this feature, would the answer be accurate?'"), but this specific line was never updated after PO status was authored or last changed, and no gate previously cross-checked the prompt text against the live `<select>` options.
**Root cause:** `AI_SYSTEM_PROMPT` is free-text, hand-maintained prose describing app behavior — there is no automated or gate-level check that any given status-vocabulary claim in the prompt still matches its corresponding live `<select>`/enum in `index.html`. This is a general risk (any entity's status prompt text could drift the same way over time, not just PO), of which this is the first concretely confirmed instance.
**Fix (v2.9.55, REQ/SPEC-AI-GAP-002):** `AI_SYSTEM_PROMPT`'s PO status line corrected to the real vocabulary, and the `get_pos` tool's own status-filter description in `AI_TOOLS` was fixed to match (it carried the identical stale vocabulary, not previously caught by this gap's original scope which only checked the prompt). Independent build-gate review confirmed the corrected vocabulary against the live `<select id="po-sm">`/`<select id="po-sf">` option lists. The broader mitigation (an automated spot-check for status-vocabulary drift generally) was not built — this fix corrects the one confirmed instance only.
**Original decision (superseded):** Backlogged. Recommended fix: correct the `AI_SYSTEM_PROMPT` line to read "PO status: Draft → Sent → Deposit Paid → Settled. Cancelled from any non-terminal status." As a broader mitigation, consider adding a lightweight test-suite check (or a build-gate checklist item) that spot-checks each entity's status-vocabulary claim in `AI_SYSTEM_PROMPT` against its actual `<select>` options at least once per version that touches that entity's status field, rather than relying solely on manual review discipline.

---

### AI-GAP-010 — `_aiExecTool('get_kpis')` sums invoice/PO figures across currencies with no conversion

**Area:** `_aiExecTool()`'s `get_kpis` case (`index.html`, `revenue`/`np`/`outstanding`/`poBal` reduces).
**Logged:** v2.9.64 (found during REQ-INTEG-002-2a-fix-2 check-first, while confirming no other site had the totals-bar currency-mixing bug — this one is unrelated to that fix and predates it).
**Detail:** All four of `get_kpis`' headline aggregates — `invoiceRevenue`, `netProfit`, `outstanding` (each summed from `iCalc(i).grand`/`.np`/`.bal` across `DB.inv`), and `poBalanceDue` (summed via `getPOEffectiveDep(p)` across `DB.po`) — sum raw native-currency amounts across records with no `toDisp()` conversion, the same defect class fixed in `renderAccts()`'s totals bar (REQ-INTEG-002-2a-fix-2) and already handled correctly in `rDash()`'s own KPI tiles. Whenever invoices or POs span more than one currency, whichever operator or integration asks the AI assistant for these figures gets a meaningless mixed-currency number with no indication anything is wrong.
**Status:** Fixed — v2.9.65 (REQ-CUR-002).
**Note:** Confirmed pre-existing — `revenue`/`np`/`outstanding` are pure invoice aggregates untouched by any Supplier Payment ledger work; `poBal` used `+p.dep||0` before v2.9.63 and `getPOEffectiveDep(p)` now, but the missing conversion was present both before and after that change. All four figures now convert via `toDisp(amount, itemCur)` before summing, and the tool's JSON response gains an explicit `currency` field (`QR.displayCurrency||'GBP'`) so the AI assistant always has a machine-readable unit for these figures rather than guessing. `avgMargin` needed no code change — proven algebraically to be invariant to the display-currency choice once `revenue`/`np` are consistently converted, since it's a ratio of two sums over the same invoice set.

---

### CLOUD-GAP-001 — `expAll()`/`doImport()` silently disconnects Cloud Data on any JSON backup restore *(Open, accepted)*

**Area:** `expAll()` (full JSON backup export) and `doImport()` (full JSON backup restore).
**Logged:** v2.9.73 (REQ-CLOUD-002 §3), found during research for extending Cloud Data to Line Item and Contact, confirmed still present.
**Detail:** `expAll()` never captures `SS.supabaseUrl`/`SS.supabaseAnonKey`, and `doImport()` replaces `SS` wholesale rather than merging it — so restoring any JSON backup silently disconnects Cloud Data, regardless of how many entities are cloud-migrated at the time. Predates and is unrelated to REQ-CLOUD-002's scope (extending Cloud Data to two more entities); becomes more consequential as more entities depend on Cloud Data. Not fixed as part of REQ-CLOUD-002 — recommended as a small, standalone follow-up REQ.

### CLOUD-GAP-002 — `syncAll()`/`pushAll()` have no Cloud-Data exclusion in either direction, for any entity *(Open, accepted)*

**Area:** `syncAll()`/`pushAll()` (the `bulk_upsert_all` push-direction counterpart to `pullAll()`).
**Logged:** v2.9.73 (REQ/SPEC-CLOUD-002, round-3 spec-gate finding), confirmed pre-existing (includes the Supplier case from SPEC-CLOUD-001) and not worsened by this REQ.
**Detail:** Unlike `pullAll()` (which now excludes any entity whose own Cloud Data migration marker is set, per REQ-CLOUD-002's fix extending SPEC-CLOUD-001's original Supplier-only exclusion), `syncAll()`/`pushAll()` have no equivalent exclusion for any entity, including Supplier. Once an entity is cloud-migrated, its Cloud-sourced snapshot keeps getting pushed up to Google Sheets on every sync. Wasteful/confusing, not destructive — `pullAll()`'s exclusion means nothing pulls those stale Sheets rows back down, so there is no round-trip corruption loop. Not fixed here; candidate for a future standalone REQ alongside `CLOUD-GAP-001`.

### CLOUD-GAP-003 — `processImport()`'s CSV import branches bypass Cloud Data for Supplier, Line Item, Contact, Purchase Order, Invoice, and Credit Note *(Open, accepted)*

**Area:** `processImport()`'s/`processImportRecords()`'s `'sup'`, `'li'`, `'co'`, `'ord'`-Contact-creation, `'po'`, and `'inv'` (Invoice and Credit Note together — one CSV entity, per REQ-CLOUD-006 §0) CSV/Sheets-record import branches.
**Logged:** v2.9.73 (REQ/SPEC-CLOUD-002, round-4 spec-gate finding); broadened to Purchase Order and Invoice/Credit Note by REQ-CLOUD-006 (2026-09) — Purchase Order's own instance was committed to being logged here at REQ-CLOUD-005's ship time (`docs/REQ-CLOUD-005-v1.md` §3) but never actually was, a gap REQ-CLOUD-006's own drafting process found and closes here rather than compounding a third time.
**Detail:** These CSV/Sheets-record import branches build `DB.sup`/`DB.li`/`DB.con`/`DB.po`/`DB.inv` records directly and persist via a bare `sv(K.s,...)`/`sv(K.l,...)`/`sv(K.co,...)`/`sv(K.p,...)`/`sv(K.i,...)`, bypassing every `_sb` branch entirely — an imported record for a cloud-migrated entity is silently local-only until the next Cloud Data refresh discards it. This is the same class of gap as `CLOUD-GAP-001` but a genuinely different code path (the CSV/Sheets-record importer, not `expAll()`/`doImport()`'s full-JSON-backup restore). Not fixed for any of the six entity families — each entity's own REQ/SPEC in this series has scoped its fixes to UI code paths that mutate already-migrated records, not the CSV/Sheets-record importer; candidate for a future standalone REQ covering all six at once, alongside `CLOUD-GAP-001`/`CLOUD-GAP-002`. **Not broadened by `REQ-CLOUD-007`** — Shipment has no CSV-import branch of any kind to add as a new instance, confirmed by direct reading, not assumed. **Not broadened by `REQ-CLOUD-008`** — neither Buyer Payment nor Supplier Payment has a CSV-import branch of any kind, confirmed by direct reading, not assumed.

### SH-GAP-001 — Shipment has zero audit trail of any kind, and its `ref` is unformatted, uncovered by `backfillRefNums()` *(Open, accepted)*

**Area:** `saveShp()`/`delShp()` (`index.html` ~12069-12110).
**Logged:** v2.9.80 (REQ-CLOUD-007 §1.8/§3), found during check-first research for extending Cloud Data to Shipment, confirmed by exhaustive grep.
**Detail:** Neither `saveShp()` nor `delShp()` calls `logEv()` or `audit()` on create, edit, or delete — Shipment is covered by neither of the app's two independent lifecycle-tracking mechanisms, a finding independently corroborated by `docs/architecture-data-model-v1.md` §5.7/§6.5. Separately, `ref` is manually entered with no format check anywhere and is not covered by `backfillRefNums()`, unlike every other entity's own reference-number convention. Both pre-existing, unrelated to Cloud Data migration correctness — not fixed as part of `REQ-CLOUD-007`, mirroring how `REQ-CLOUD-006` logged `CN-GAP-001`/`INV-GAP-002` rather than folding an unrelated fix into a migration REQ.

### SH-GAP-002 — `mapRec()`/`unmapRec()` are asymmetric for `linkedInvs`, the only array-valued `FIELD_MAPS` field in the app — ordinary Sheets sync can silently corrupt it from an array into a string — Fixed v2.9.82

**Area:** `mapRec()`/`unmapRec()` (`index.html` ~4436-4458), `pullAll()`'s merge loop.
**Logged:** v2.9.80 (REQ-CLOUD-007 §1.1g/§1.8, requirements-gate round 1; description broadened round 2), found while checking Shipment against this series' own three-times-recurred FIELD_MAPS Num/id-omission bug class and confirmed to be a distinct, adjacent defect, reproduced live and independently re-reproduced from scratch twice more across rounds 2-3.
**Detail:** `mapRec()` joins `linkedInvs` to a comma-string for Sheets export, but `unmapRec()` had no matching split-back-into-array step. This affected both a Sheets pull that matches an *existing* local Shipment (silently overwriting its real array with a plain string) and a genuinely new pulled Shipment with no prior local record at all (arrives already string-typed from the moment it's created locally). Either way it then crashed `rShp()`/`editShp()`/`openFwdReq()` (`(s.linkedInvs||[]).join is not a function`) and, because `renderAll()` has no per-call isolation, aborted rendering of every other entity in the same pass too; the corrupted string was also already persisted to `localStorage` via `saveAll()` before the crash, since `pullAll()` has no try/catch around its own `saveAll(); renderAll();` pair. Pre-existing, triggered purely by ordinary Sheets sync, independent of Cloud Data/Supabase. Deliberately deferred at `REQ-CLOUD-007` ship time as a candidate standalone REQ — confirmed live in a real operator's Cloud Data migration attempt (3 corrupted Shipments) before that standalone fix landed. **Fixed v2.9.82:** `unmapRec()` now splits `sh.linkedInvs` back into an array at the point of translation, closing the root asymmetry directly (not just defensively coercing at the Cloud Data insert boundary, which `migrateShToSupabase()`'s insert loop still does too, redundantly but harmlessly); a new `backfillShLinkedInvs()`, wired into the same startup/JSON-restore call sites as `migrateLinkedPOIds()`, heals any Shipment already corrupted before this fix existed. The missing try/catch around `pullAll()`'s own `saveAll(); renderAll();` pair remains open — out of scope for this fix, which addressed the corruption itself rather than blast-radius containment for corruption in general.

### SH-GAP-003 — `pullAll()`'s Shipment merge could never match two blank-`ref` rows, creating an unbounded phantom Shipment on every sync — Fixed v2.9.82

**Area:** `findLocalMatchByBizKey('sh', ...)` (`index.html` ~4500), `pullAll()`'s generic simple-entity merge loop.
**Logged and fixed same version:** v2.9.82, found while investigating a real operator's live data ahead of their Cloud Data migration.
**Detail:** `findLocalMatchByBizKey('sh', ...)` matched local against pulled Shipments via `s.ref && s.ref === p.ref` — since `s.ref &&` short-circuits to `false` whenever `s.ref` is blank, a blank-`ref` pulled row could never match an existing blank-`ref` local Shipment (or another blank-`ref` pulled row in the same batch). Every blank/trailing-empty row in the linked Google Sheet was therefore treated as "genuinely new" and merged in as a fresh local Shipment record, on every single sync, forever — confirmed live against a real operator export: 500 of 503 Shipment records were entirely blank shells, created in exactly 20 timestamped bursts of 34 or 4 records, matching 20 sync runs against a Sheet with that many blank trailing rows at the time. **Fixed:** the generic merge loop now drops a pulled Shipment row with no `ref` before attempting any match at all, mirroring the existing `SYNC-GAP-001`-class drop already in place for id-keyed entities with no resolvable id — a ref-less row can never be reconciled on any future pull either, so there is nothing to gain by materializing it. This stops new phantoms; it does not clean up ones already created before the fix — `isPhantomRecord('sh', ...)` was extended in the same version to also catch a real id with every meaningful field blank, so Settings → Data → Scan for phantom records now surfaces and can backup-gate-clean existing residue via already-tested infrastructure.

### SUP-GAP-001 — `delSup()` never warned about or cleaned up Line Items referencing the deleted Supplier — Fixed v2.9.83

**Area:** `delSup()` (`index.html` ~7388).
**Logged and fixed same version:** v2.9.83, found while helping an operator re-link Line Items orphaned by exactly this gap in their real data.
**Detail:** `delSup()` warns before deleting a Supplier if it has linked Purchase Orders, invoice references (via `DB.li[].supId` indirectly, through invoice line items pointing at a catalogue item belonging to this supplier), or Order Request RFQ responses — but it never checked or warned about a Line Item's own `supId` field pointing directly at the supplier being deleted, and never nulled that reference on delete (unlike Contact's `supplierId`, which the same function does null). Confirmed live: 6 real Line Items (an irrigation/drip-tape product line) lost their Supplier reference this way, with no warning at delete time and no trace afterward of when or why — the deleted supplier predated the app's event log, so there was no "created"/"deleted" audit entry to follow either, and the reference could not be recovered from data; the operator had to identify the correct supplier from memory. **Fixed:** `delSup()` now counts and warns about Line Items linked via `supId`, in the same warning list as the existing PO/invoice/RFQ-response counts. `supId` is left in place as a historical record on delete, not nulled — matching the existing precedent for RFQ-response `supId` references, and consistent with the warning text's own claim that affected records "will remain but will show a missing supplier reference."

### PMT-GAP-001 — Supplier Payment has zero Sheets sync footprint on either side *(Open, accepted, pre-existing)*

**Area:** `FIELD_MAPS`, `pushAll()`, `pullAll()`, and the Apps Script `HEADERS`/`BIZ_KEYS`.
**Logged:** v2.9.81 (REQ-CLOUD-008 §1.2/§1.7), first named in `docs/architecture-data-model-v1.md` §6.9 during the original architecture research pass but never given a gap number until this REQ's own ship-time doc pass.
**Detail:** Supplier Payment has no Sheets-sync footprint of any kind — confirmed absent from client `FIELD_MAPS`/`pushAll()`/`pullAll()` and from the Apps Script `HEADERS`/`BIZ_KEYS`. This is the single biggest cross-device data-loss exposure among the fulfillment/financial entities today — a Supplier Payment recorded on one device before Cloud Data migration has no cross-device backup path at all besides a full JSON export. `REQ-CLOUD-008`'s own Cloud Data migration for Supplier Payment does not fix this: `pullAll()` needs no change for Supplier Payment specifically (there is no pull to exclude), but the underlying zero-Sheets-footprint gap is a separate, larger Sheets-sync initiative, not a Cloud Data migration task. Not fixed here. Candidate for a future standalone REQ.

### PMT-GAP-002 — Deleting a Purchase Order orphans its Supplier Payments, UI-unreachable *(Open, accepted, pre-existing)*

**Area:** `delPO()`.
**Logged:** v2.9.81 (REQ-CLOUD-008 §1.6/§3), first named in `docs/architecture-data-model-v1.md` §6.10 during the original architecture research pass but never given a gap number until now.
**Detail:** `delPO()` never cleans `DB.supPayments[].poId` — a deleted PO's Supplier Payment records become orphaned and UI-unreachable, since the only entry point to view them (the "$" button on the Purchase Orders tab) lives on the now-deleted PO's own row. Documented as an intentional trade-off in the AI system prompt text, but the practical effect — orphaned, unreachable records — was never logged as a gap anywhere until now. `REQ-CLOUD-008` does not worsen this — Cloud Data migration only remaps ids that already exist, it does not change `delPO()`'s own delete behavior — and does not fix it either; both ledgers already tolerate a dangling reference today as an accepted, pre-existing state, and this REQ's own non-blocking orphan-scan (REQ-CLOUD-008c) surfaces the count for operator review rather than treating it as a blocking error, mirroring how CN's own genuinely-dangling `linkedInvId` case is handled. Not fixed here. Candidate for a future standalone REQ.

### PMT-GAP-003 — `FIELD_MAPS.payments` maps Buyer Payment's currency field to the wrong internal key *(Open, accepted, pre-existing)*

**Area:** `FIELD_MAPS.payments` (`index.html` ~4431).
**Logged:** v2.9.81 (REQ-CLOUD-008 §1.4), a real, previously-unflagged Sheets-mapping defect found during this REQ's own citation-verification pass.
**Detail:** `FIELD_MAPS.payments` maps the internal key `cur` to the Sheets header `'Currency'` — but `cur` is not the field name any currency-aware function on this ledger actually reads. Since `REQ-INTEG-002-2c`, every currency-aware consumer (`getInvTotalPaidNative()`, `renderPaymentsTab()`, `addPaymentFromForm()`) reads `p.currency`, not `p.cur`. A Buyer Payment record pulled fresh from Sheets therefore carries its currency value under a key none of the currency-aware ledger code ever reads — silently invisible to the currency-aware logic `REQ-INTEG-002-2c` built, on top of that same pulled record already lacking `invId`/`purpose`/`rateLock`/`type`/`creAt` entirely (all absent from `FIELD_MAPS.payments`). A Sheets-mapping defect predating `REQ-CLOUD-008`, orthogonal to Cloud Data migration — not fixed here. Candidate for a future standalone REQ alongside `PMT-GAP-001`.

### SEC-GAP-021 — Status-tag rendering built the CSS class string from unsanitized status text, breakable out of the `class` attribute — Fixed (post-v2.9.83)

**Area:** `rInv()`/`renderStatement()`/`prevStmtPdf()` (Invoice status), `rPO()` (Purchase Order status), `renderSupContacts()`/`rCon()` (Contact status) — 7 sites total in `index.html`.
**Logged and fixed same pass:** found by a security-gate audit run proactively after the Cloud Data migration went live, not tied to a specific REQ.
**Detail:** Every status-tag render site built its CSS class via `(x.status||'default').toLowerCase().replace(/ /g,'-')` (or, for Contacts, raw `c.status` with no transform at all) and concatenated the result directly into `class="tag s-' + sc + '"`. A status value containing a `"` breaks out of the attribute regardless of whether the adjacent text content was separately `san()`'d — and in 5 of the 7 sites, the text content wasn't `san()`'d either. Concretely reachable via a supported workflow, not just a hypothetical: `processImportRecords()`'s Invoice status mapper (`index.html` ~10620-10626) falls through to the raw CSV cell value for anything it doesn't recognize (`return m[v.toLowerCase()]||v||'Draft';`), so a CSV import with a crafted `Status` column value renders as live, unescaped HTML on the Dashboard/Invoice list/Aging report the next time they paint — a stored-XSS path capable of exfiltrating `localStorage` contents (the Anthropic API key, Supabase session, etc.) to an attacker-controlled endpoint. The status columns on the `invoices`/`purchase_orders` Supabase tables are plain `text` with no `CHECK` constraint, and `refresh*FromSupabase()` passes `row.status` through unvalidated too, so the same payload survives a Cloud Data round-trip. **Fixed:** three new fixed-lookup-table helpers (`invStatusClass()`, `poStatusClass()`, `conStatusClass()`) mirror the pre-existing, already-safe `shpStatusClass()` pattern — a known-status whitelist mapping to a known-safe class string, with a fixed default for anything unrecognized — replacing every raw slugify-and-concatenate site; text content is now consistently `san()`'d at all 7 sites regardless. 6 new regression tests cover the fixed default for malicious/unrecognized input and confirm a crafted status value never reaches the DOM as a live tag via `rInv()`/`rPO()`/`rCon()`. `docs/known-gaps.md`'s `SEC-GAP-003` entry's "Risk level: Low while XSS vectors are mitigated" premise, which this finding invalidated, is now accurate again.

### INV-GAP-004 — `persistInvChange()` had the identical unguarded `!= null`/empty-string bug `INV-GAP-003` fixed in `migrateInvToSupabase()`, in a far more frequently hit path — Fixed (post-v2.9.83)

**Area:** `persistInvChange()` (`index.html` ~6015-6056), `saveInv()`'s own cloud-save block (~7907-8052).
**Logged and fixed same pass:** found by a proactive code-quality audit run immediately after `INV-GAP-003` shipped, specifically checking for the same bug class recurring elsewhere.
**Detail:** `INV-GAP-003` fixed `migrateInvToSupabase()` (a one-time migration function) but the identical `x.calc_grandTotal != null ? x.calc_grandTotal : null` pattern — which lets a locally-stored `''` straight through into a Postgres `numeric` column, rejected with `22P02` — was left unfixed in `persistInvChange()`, the shared helper called from 12+ sites (`saveInvApprove`, `savePayment`, `deletePayment`, the PO/Buyer/LI/Quote outward sweeps, etc.) any time an already-existing Invoice is touched. Traced precisely rather than taking the audit's "reachable on any routine edit" claim at face value: `saveInv()`'s own local calc-field handling turns out to already be safe (its `cIL.length===0` branch falls back to `'0'`; its `cIL.length>0` branch leaves the field `undefined`, which the old `!= null` check already handled correctly) — `persistInvChange()` is the confirmed, unambiguously reachable path, since it passes an existing invoice's fields straight through with no recomputation, so a Sheets-corrupted local record (`mapRec()`/`unmapRec()`'s round-trip writes `''` for an unset value) hits it directly. **Fixed:** `numOrNull()` promoted from a function-local helper inside `migrateInvToSupabase()` to a shared top-level function, applied at both `persistInvChange()` and `saveInv()`'s own cloud block (the latter as consistency/defense-in-depth, not a confirmed live bug). 1 new regression test on `persistInvChange()` directly.

### LI-GAP-002 / CON-GAP-007 — `saveLI()`/`delLI()`/`saveCon()`/`delCon()` gated on bare `_sb` truthiness instead of their own entity's migration marker — Fixed (post-v2.9.83)

**Area:** `saveLI()`/`delLI()` (`index.html` ~7552-7606), `saveCon()`/`delCon()` (~13654-13780) — 5 gate sites total (Contact has 3: the duplicate-email-merge branch plus its own main create/update and delete branches).
**Logged and fixed same pass:** found by the same proactive code-quality audit, checking whether the per-entity-independence rule this codebase documents extensively (Order Request, Purchase Order, Quote, and Invoice's own save/del functions all correctly gate on `_sb && localStorage.getItem('st_<entity>_cloud_migration_ts')`) actually held for every entity's own save/del function, not just the sites that mutate another entity's record by id.
**Detail:** `_sb` becomes truthy the moment ANY entity's Cloud Data is configured (Supplier/Buyer, say) — long before Line Item or Contact's OWN migration has necessarily run. In that window, editing or deleting a pre-existing local (`uid()`-format) Line Item or Contact hit the Supabase branch anyway; PostgREST's `.single()` against an id that was never inserted into that table returns a 0-or-many-rows error, silently failing the save/delete. Not currently biting this app's own live data (Line Item and Contact were both migrated in the same session Cloud Data first went live, closing the window in practice), but a real, reachable defect for the general case — a colleague's fresh device configuring the same Supabase project, or an operator sequencing migrations differently. **Fixed:** all 5 gate sites now check the entity's own completion marker, matching every other entity's already-correct pattern. 4 new regression tests confirm the local-save/local-delete fallback when `_sb` is configured but the entity's own marker is absent.

**Investigated, not a bug:** the same audit flagged `delInv()`'s `DB.li[].invoiceRefs` cleanup as lacking an equivalent Cloud Data push guard (unlike `saveInv()`'s own `invoiceRefs`-add block, which it took as the correctly-guarded reference point). Traced this in full: `invoiceRefs` has **no Supabase column at all** (absent from `0002_line_items_contacts.sql`) — it is deliberately local-only/derived (`LIB-GAP-001`'s own accepted reasoning), and `refreshLIFromSupabase()` already explicitly preserves it from the in-memory `DB.li` at refresh time (`prev.invoiceRefs`) rather than expecting Supabase to be authoritative for it. `saveInv()`'s own `invoiceRefs`-add block has the identical bare `sv(K.l, DB.li)` — not a different, correctly-guarded pattern as assumed. An initial attempt to "fix" this by pushing `invoiceRefs` to Supabase was caught and reverted before commit: it would have targeted a non-existent column, breaking every invoice save/delete once Line Item Cloud Data is active. No code change needed for either `saveInv()` or `delInv()` here — both are correct as-is.

### PMT-GAP-004 — Duplicate-payment confirmation guard (added same session as the 6-record production cleanup) shipped with zero test coverage — Fixed (post-v2.9.83)

**Area:** `addPaymentFromForm()`/`addSupPaymentFromForm()` (`index.html`, "Record Payment" forms).
**Logged and fixed same pass:** flagged by the same proactive code-quality audit — the guard itself (added to stop a repeat of the 6 exact-duplicate Buyer Payment records found and cleaned from production data) was well-formed but landed with no regression test proving it actually blocks a duplicate, allows a genuine repeat when confirmed, or stays silent for a non-matching payment.
**Detail:** No functional defect — purely a test-coverage gap on code shipped earlier the same session. **Fixed:** 4 new tests cover all three branches (decline blocks the save, confirm allows a genuine second payment through, and a non-matching payment never triggers the prompt at all) across both the Buyer Payment and Supplier Payment forms.

### SEC-GAP-022 — GDPR erasure has no path on Cloud Data; soft-delete `deleted_at` is not enforced by RLS *(Open, accepted architectural trade-off)*

**Area:** Every `supabase/migrations/*.sql` file's `select` policy; every `del*()` function's soft-delete pattern.
**Logged:** found by the same proactive security audit that produced `SEC-GAP-021`.
**Detail:** Every Cloud Data table is soft-delete only by design (`deleted_at`, no delete RLS policy — "enforced by omission"). Two consequences worth carrying as an explicit, accepted gap now that Cloud Data holds live PII (supplier/buyer contact details, Contact PII, buyer name/address on invoices): (1) there is no in-app or scripted path to actually erase a data subject's record — a GDPR right-to-erasure request can only be honoured by someone with Supabase dashboard/service-role access running a manual `delete`; no runbook for this exists in `docs/` today. (2) The `select` RLS policy is `auth.role() = 'authenticated'` with no `deleted_at is null` clause — a soft-deleted record is exactly as exposed to any authenticated caller as a live one; the `is('deleted_at', null)` filter is applied only by the app's own query, never by policy, so a raw PostgREST call or a future code path that forgets the filter gets "deleted" PII back in full. Not fixed here — this is a genuine architecture/process decision (write an erasure runbook, and/or add `deleted_at is null` to every select policy) rather than a quick code patch. Candidate for a future standalone REQ.

### SEC-GAP-023 — RLS is single-shared-role, not per-user; nothing detects a second Auth user being added *(Open, accepted for the single-operator threat model, monitoring gap)*

**Area:** Every `supabase/migrations/*.sql` file's RLS policies; Supabase Auth configuration (outside the repo).
**Logged:** found by the same audit.
**Detail:** Consistent with this app's stated single-operator threat model, and honestly documented in `0001_suppliers_buyers.sql`'s own header comment (public sign-up must be disabled via the Supabase dashboard — not expressible in SQL). Confirmed no in-app `signUp()` path exists. The residual risk: this depends entirely on an out-of-band dashboard setting the app cannot verify or enforce. If a second Auth user is ever created (support access, an accidental toggle, a future integration), that user gets full read/write on every table with no scoping. Not fixed — recommend a documented, periodic manual check of Supabase Auth → Users; a client-side detection would need an admin-scoped RPC this app deliberately doesn't have.

### SEC-GAP-024 — Minor items from the same audit, logged not fixed *(Open, low priority)*

- `qteEffectiveOverhead()`'s per-quote override fields (`index.html` ~13026-13031, `saveQte()` ~13426-13428) skip the `+x||0` NaN-guard idiom used everywhere else in the quote engine. Well-mitigated today (the three inputs are `<input type="number">`, and the Supabase column is `numeric`), but worth aligning if a future non-form code path (CSV/API) ever sets these fields directly.
- `sendFwdReq()` (`index.html` ~12805) POSTs shipment reference + free-text operator message to an operator-configured, arbitrary webhook URL (`SS.fwdWebhook`) with no allowlist — a genuine external-transmission path that predates this session and isn't in the SEC-GAP register anywhere else. Worth a line item if the webhook target isn't the operator's own infrastructure.
- `fetchLiveRates()` (`index.html` ~13950-13964) calls a third-party CDN (`cdn.jsdelivr.net/npm/@fawazahmed0/currency-api`) directly from the browser, unpinned to a version, no SRI. Low risk (GET-only, no PII), but undocumented as an external dependency until now.
- Google Apps Script `doPost` (`Code.gs`) compares its shared bearer token with `!==`, not timing-safe. Low severity for a single shared token with one client; noted for completeness.
- `.DS_Store` was tracked in git (root and `docs/`) and thus publicly served via GitHub Pages — the same class of accidental-inclusion miss `SEC-GAP-020` was about. **Fixed same pass:** untracked and added to `.gitignore`.

### SHIP-GAP-001 — Async double-submit race on Shipment auto-creation/CRUD, pre-existing class, disclosed not fixed *(Open, accepted, low priority)*

**Area:** `autoCreateShipmentFromInvoice()`, `shpAddTradeDoc()`/`shpEditTradeDoc()`/`shpRemoveTradeDoc()` (`index.html`, REQ/SPEC-SHIP-001).
**Logged:** v2.9.86, found by independent spec-gate review round 3, at ship time — an explicit, disclosed limitation, not a defect discovered later.
**Detail:** Two rapid saves of the same Cloud-Data-migrated Invoice (e.g. a double-click before the first `saveInv()`/`autoCreateShipmentFromInvoice()` round trip resolves) could both pass the idempotency scan before either commits to `DB.sh`, producing two Shipments. This is the identical, already-unguarded shape of risk present in `saveShp()`, `saveInv()`, and `autoPos()` today — not a new failure mode this feature introduces, and fixing it codebase-wide (a proper mutex/in-flight-request guard pattern) is out of scope for this delivery.

### AI-GAP-012 — "Import Supplier Quote File" supports comma-delimited CSV only *(Open, accepted limitation, by design)*

**Area:** `rfqRunFileImport()`/`parseImportCSV()` (`index.html`, REQ/SPEC-AI-GAP-012).
**Logged:** v2.9.85, at ship time — an explicit, documented scope decision, not a defect discovered later.
**Detail:** `.xlsx` (binary Excel) files are rejected by extension before any read is attempted — no `.xlsx`-capable parser exists anywhere in this codebase (confirmed by direct grep at requirements-gate), and `CLAUDE.md`'s stated "no CDN, no dependencies" architecture policy (one narrow, already-acknowledged exception for `vendor/supabase-js-v2.min.js`) forecloses silently adding one. Separately, `parseImportCSV()` is comma-delimited only — a semicolon-delimited "CSV" (common from EU-locale Excel exports) or a tab-delimited paste tokenizes into one garbled column per row, silently producing "everything unmatched" with no signal that the delimiter, not the content, was the problem. Both are named explicitly in `docs/REQ-AI-GAP-012-v1.md`/`docs/SPEC-AI-GAP-012-v1.md` rather than silently assumed away. If either proves a frequent real-world blocker, vendoring a same-origin binary-spreadsheet parser or adding delimiter auto-detection are each separate, future, explicit decisions — not assumed or half-built here.

### AI-GAP-014 — Supplier quotes received as `.xlsx` cannot be imported; the recorded workaround is Save as CSV *(Open, requirement recorded for a future build — logged 2026-11-28)*

**Area:** "Import Supplier Quote File" (`rfqRunFileImport()`, `index.html`) and `REQ-AI-GAP-013` (PDF/image import, requirements-gate PASS, parked).
**Logged:** 2026-11-28, from operator evidence rather than from a code defect. The operator states that supplier quotes arrive only as PDF, CSV, XLSX and picture/screenshot files, and a review of the operator's past supplier documents found at least four `.xlsx` quotes/proformas alongside the PDFs. `AI-GAP-012` recorded `.xlsx` as an accepted limitation when only CSV was planned; this entry records that it is a **real, regularly-hit input format**, so the limitation is a requirement for a future build, not a permanent boundary. `REQ-AI-GAP-013` v4 deliberately leaves `.xlsx` out of scope (§3); that scope decision is unchanged by this entry.
**Recorded workaround (operator-approved):** open the workbook, choose **Save As / Download as CSV (comma-delimited)** for the quote sheet, then use the existing CSV import. Known costs: a manual step per quote; only the active sheet is exported; merged cells and multi-line headers can flatten badly (no `AI-GAP-012` delimiter check exists, so a semicolon-delimited export silently produces "everything unmatched" — pick comma-delimited explicitly); embedded images are lost. Exporting the sheet to PDF and using the PDF path (once `REQ-AI-GAP-013` ships) is an alternative.
**Future build — options (a REQ/SPEC decision, none chosen):** (1) keep the Save-as-CSV workaround permanently; (2) a small in-house `.xlsx` reader (an `.xlsx` is a zip of XML; the browser's built-in decompression API may avoid any library, which would keep the no-dependency policy — **unverified**, and cell types, shared strings, dates and merged cells are the usual edge cases); (3) convert on the server side — not available, the app has no server. Whichever is chosen, extracted values must go through the same review-before-apply proposal flow, and the whole file is a data flow to the AI API exactly as for CSV/PDF (GDPR/disclosure wording to be re-assessed at requirements-gate).
**Not decided / not verified here:** whether the AI API accepts spreadsheet files natively (not checked), and how many of the operator's quotes arrive as `.xlsx` versus PDF going forward.

### SEC-GAP-025 — Automation Webhooks (Invoice buyer-approval) transmit buyer PII and FPM's own bank details to an operator-configured third-party URL *(Open, accepted, opt-in trade-off)*

**Area:** `fireWebhookRules()`, `resolveBuyerForWebhook()`, `saveInvApprove()`'s `inv_buyer_approved` trigger wiring, Settings → Integrations → Automation Webhooks (`index.html`, REQ/SPEC-WEBHOOK-001).
**Logged:** v2.9.87, at ship time — an explicit, disclosed limitation, not a defect discovered later.
**Detail:** An operator who creates an `inv_buyer_approved` webhook rule is configuring this app to transmit, to a third-party URL of the operator's own choosing (typically a Make.com scenario webhook), over HTTPS but with no further guarantee: (a) a named buyer's name and email address (deliberately minimized to just these two fields, even though `DB.buy` also carries `contactName`/`phone`), (b) the full rendered invoice document via `invoiceHtml`, which necessarily carries this invoice's financial detail (amounts, line items) and the buyer's own name/billing address exactly as printed on the invoice, and (c) **FPM's own company bank account details**, also embedded in that same `invoiceHtml` field via `AS.bank` — the same data shown in the "Payment Details" section of every invoice document. There is no data processing agreement tracking, no confirmation the receiving endpoint is itself GDPR-compliant, and no way for this app to know or control what that endpoint does with the data afterward. This is opt-in only (a rule must be deliberately created; none exist by default), disclosed to the operator via a persistent notice in the Automation Webhooks section of Settings whenever that section is on screen — visible before the very first rule is ever saved, not just afterward. This mirrors the acceptance basis already established for `SEC-GAP-002` (Sheets sync PII) and `SEC-GAP-024` (the narrower `sendFwdReq()` case) — accepted as a known, disclosed trade-off of this app's no-server architecture, not treated as a blocking defect.

**Update (2026-09-07, operator's real-world setup confirmed):** The operator's actual downstream chain for the `inv_buyer_approved` trigger is Make.com (Celonis, Inc.) receiving the webhook and rendering the invoice into a PDF, then a Make.com Gmail module sending it to the buyer — i.e. two distinct third-party processors in the real chain, not one. **Make.com/Celonis Inc.'s side is now resolved**: FPM International Ltd executed Celonis' Data Processing Agreement for Make on 2026-09-07 (Article 28-compliant, UK International Data Transfer Addendum applied per its own §7.1 for the US-domiciled processor, sub-processor disclosure/objection rights, breach notification, deletion within 30 days of subscription termination) — this closes the DPA-tracking half of this gap for the Make.com leg specifically. **The Gmail leg remains fully open and is the more urgent half of this gap**: the sending account is confirmed to be a personal `@gmail.com` account, not Google Workspace. This has no Article 28 agreement of any kind with Google (personal-account Gmail ToS is consumer-oriented, not a processor commitment) — the DPA above does not cover it, since Google is not a Make.com sub-processor here, it's a separate connector the operator authorized directly. Beyond the GDPR gap itself, this carries a real operational risk independent of compliance: Google's abuse detection actively flags automated, API-triggered bulk sending from personal accounts, and can rate-limit or suspend the account with little warning — a failure mode that would silently break the invoicing pipeline, not just create latent legal exposure. **Recommended fix, not yet actioned**: migrate the sending account to Google Workspace, which carries Google's own Cloud/Workspace processor agreement (accepted once in the admin console) and is recognized for legitimate automated business sending, closing both the DPA gap and the suspension risk in one step. A lower-cost alternative (Make.com's own native email-sending module instead of the Gmail connector) was considered and rejected as a like-for-like fix: it sends from Make's own domain/infrastructure rather than FPM's own address, which reads as less legitimate to a buyer receiving bank-detail-bearing invoice email, trading a compliance risk for a trust/deliverability one rather than actually closing the gap.

**Guardrail added (2026-09-07):** since this app has no way to verify a destination's own data-handling practices, `addWebhookRule()` now refuses to add any rule (any trigger, not just `inv_buyer_approved`) unless the operator has checked a required attestation checkbox on the Add Rule form — "I've checked this destination's own data handling before adding it... including that any email it sends goes out from a business account... not a personal Gmail" — mirroring the URL's own `https://`-only guard in strictness. The rule record carries a `dataHandlingAttestedAt` timestamp. This is a forcing function, not a technical control — the app still cannot verify the attestation is true, only that the operator was made to stop and confirm it before proceeding. It does not reduce the underlying risk (the Gmail leg above is still unresolved); it only makes it structurally harder to enable a rule without having been made to think about it first.

### INV-GAP-005 — Automation webhook can fire for an Invoice approval that was never actually persisted to Cloud Data *(Open, disclosed, not fixed)*

**Area:** `saveInvApprove()`'s `await persistInvChange(inv, false)` call, `persistInvChange()` (`index.html`, REQ/SPEC-WEBHOOK-001).
**Logged:** v2.9.87, found by independent spec-gate review round 2, at ship time — an explicit, disclosed limitation, not a defect discovered later.
**Detail:** `persistInvChange()` returns silently — no throw, no rejected promise, no return value at all — both when `ensureSbAuth()` is cancelled by the operator and when the Supabase `.update()` itself errors (only a `console.warn`). `saveInvApprove()` has no success signal to check even in principle under this contract. A Cloud Data operator who cancels a login prompt, or hits a transient Supabase error, at the exact moment of clicking "Mark Buyer Approved" gets the "Buyer approval recorded" toast and the automation webhook fires (if a rule is configured) — the buyer receives an email for an approval that was never actually written to the shared Cloud Data record. On next reload/refresh the approval will appear to have silently reverted for every other device sharing that invoice, while the buyer has already been told it happened. **Not fixed**, deliberately: `persistInvChange()` is shared by 12+ call sites across the app, none of which currently check its success either — fixing this properly means giving that shared function an actual success/failure return contract and auditing every existing caller's behavior under both outcomes, materially larger and separate work than this feature's own scope, and risking a regression into paths this feature never touched. Matches the precedent already established by `SHIP-GAP-001` for the identical class of "known, pre-existing, not-newly-introduced-but-newly-relevant" risk.

### INV-GAP-006 — `quickAddLine()`/`saveInv()` allowed a Product line item to be saved with no cost basis at all *(Fixed v2.9.88)*

**Area:** `quickAddLine()`, `vInv()` (`index.html`, REQ/SPEC-INV-002).
**Found:** live, on real production data, during a user-initiated COGS/GP/NP discrepancy investigation this session — not a hypothetical.
**Detail:** `quickAddLine()` let an operator add a `lineType:'product'` line with `unitCost` defaulting to `0` when the Unit Cost field was left blank, and manual entry never sets a catalogue `lid` either. Nothing at save time checked for this — `_updQaWarn()` (REQ/SPEC-INV-001) already detected the exact condition accurately but was advisory-only, a banner, not an enforcement. Confirmed live: **INV10031** (Sent) had "Pallets x3" ($171 revenue) at `unitCost:0`; **INV10028** (Paid) had "Pallets x9" ($610.20) and a $5,540.07 Qingdao→Barbados container/customs charge entered as a full-margin product line rather than a pass-through cost — $6,321.27 combined revenue misreported as 100% margin across the two, both already Paid/Sent and already reported. A third invoice investigated as a candidate (INV10029, three Reolink camera-kit SKUs at cost-equals-price) was confirmed by the operator to be a deliberate zero-markup Amazon resale, not this defect — left unchanged. **Fixed:** a new shared `invLineHasCostBasis()` helper (extracted from `_updQaWarn()`'s own logic, so the three call sites can never diverge) backs both a `quickAddLine()` entry gate and a `vInv()` save-time backstop — the latter is the real enforcement point, since an operator can zero out an already-added line's cost directly in the live line-item table, bypassing `quickAddLine()` entirely; `quickAddLine()`'s gate alone would have missed that path. Scoped to `lineType==='product'` only — Pass-through and Charge lines carry no such requirement, `$0` is their normal value. The two real affected invoices (INV10031, INV10028) were corrected via Settings → Advanced → Unlock Invoice; **no retroactive fix or audit of any other historical invoice was performed as part of this REQ** beyond the full scan already run this session (confirmed clean — no other invoice in production data carries this pattern at time of fix).

## Line Items / Promotion Queue (v2.9.90, REQ/SPEC-LI-002)

### LI-GAP-001 — A pending `'new'` candidate isn't re-validated against the catalogue at approval time
**Area:** `approveLIPending()` (`index.html`, REQ/SPEC-LI-002).
**Logged:** v2.9.90, at ship time — an explicit, disclosed limitation, not a defect discovered later.
**Detail:** If an operator manually adds a matching catalogue item (via the ordinary `saveLI()` form) while a `'new'`-kind candidate for the same desc+supplier is still pending, approving that candidate afterward does not detect the now-existing duplicate — it still runs the "create" path, producing two catalogue records for the same item. Not fixed: re-validating at approval time would need the same desc+supplier match logic `saveQte()` already runs at queue time, re-run a second time with no new information to act on differently, and the realistic window (operator adds the record manually, then separately clicks Approve on an unrelated candidate for the same item, without dismissing it first) is narrow.

### LI-GAP-006 — A pending `'update'` candidate's queued cost/price/currency are applied blindly at approval
**Area:** `approveLIPending()` (`index.html`, REQ/SPEC-LI-002).
**Logged:** v2.9.90, at ship time.
**Detail:** The candidate's `cost`/`suggestedPrice`/`currency` are pre-filled into the Line Item form exactly as queued, with no comparison against the live record's current values at approval time (which may have changed since the candidate was queued, via a separate manual edit). The operator sees the pre-filled values in the form before saving and can edit or cancel, so this is a review-UI gap, not a silent-write one — but there is no explicit "this record has changed since this suggestion was queued" warning.

### LI-GAP-003 — A dismissed candidate is never automatically re-queued
**Area:** `saveQte()` (`index.html`, REQ/SPEC-LI-002).
**Detail:** Dismissing a candidate sets `status:'dismissed'` permanently; if a later Quote targets the exact same desc+supplier combination again, the dedup logic only checks `status==='pending'` entries, so a new candidate IS queued again (this is correct, intended behavior) — but the operator has no way to tell, from the new candidate alone, that an earlier suggestion for the same item was previously dismissed. The operator must use the ordinary `saveLI()` form to add it manually if they want it in the catalogue after dismissing.

### LI-GAP-004 — No multi-source tracking on a pending candidate
**Area:** `saveQte()` (`index.html`, REQ/SPEC-LI-002).
**Detail:** If a third Quote later targets the same not-yet-reviewed desc+supId as an already-pending candidate, it is silently skipped (Decision 7, REQ-LI-002 §1.2) — not merged, not counted, and the original candidate's `quoteId`/`quoteNum` still only names the first Quote that triggered it. An operator reviewing the banner has no way to know a second or third Quote also wanted this same catalogue change.

### LI-GAP-005 — `doImport()`'s restore `confirm()` dialog does not mention `liPending` counts
**Area:** `doImport()` (`index.html`, REQ/SPEC-LI-002).
**Detail:** Same, already-accepted precedent as `DB.events`/`DB.buy`/`DB.supPayments` — the restore confirmation dialog lists counts for only a subset of entities; `liPending` is restored correctly but not named in that dialog's message.

## Shipment / Invoice Linking (v2.9.91, REQ/SPEC-SHIP-002)

### SHIP-GAP-002 — DG manual-vs-invoice-derived tracking is session-scoped only, not cross-session *(Open, accepted, by design)*

**Area:** `editShp()`'s initialization formula, `recomputeShpDgLiveState()`/`shpDgManualToggle()` (`index.html`, REQ/SPEC-SHIP-002).
**Logged:** v2.9.91, at ship time — an explicit, disclosed limitation, not a defect discovered later.
**Detail:** `_shpDgManualValue`/`_shpDgInvoiceDriven` correctly distinguish an operator's own independent DG confirmation from an invoice-derived one WITHIN one continuous modal-open editing session (the exact scenario REQ-SHIP-002's own requirements-gate round 4 found and round 5 fixed). They do not and cannot reconstruct that distinction from a `dg` value already saved in a PRIOR session, since the single `dg` boolean persisted to `DB.sh`/Supabase has never recorded which source set it. `editShp()`'s own initialization formula makes the conservative choice — preserve `dg:true` as if independently confirmed whenever no currently-linked invoice explains it right now, rather than silently drop it — but this is a best-effort inference, not a reconstruction of real history. A fully cross-session-correct version would need a new persisted field (e.g. `shp.dgManual`) — explicitly out of scope here, logged as a candidate for a future REQ if this proves insufficient in practice. Note: unrelated to the existing `SHIP-GAP-001` (async double-submit race, v2.9.86) — this is a new, independent gap.

### INV-GAP-007 — Sales tax counted as Net Profit in `calcInv()` and CSV invoice imports *(Fixed v2.9.92)*

**Area:** `calcInv()`, `processImport('inv')`, `processImportRecords('inv')`, `iCalc()` (`index.html`).
**Found:** live, via a user question about an invoice form showing Net Profit $250 on a $2,959 zero-markup resale ($222 tax + $28 freight shown as profit).
**Detail:** `cInv()` (the saved-invoice calculation) correctly treats tax as a buyer pass-through; `calcInv()` and both import paths used `grand − cogs`. Imports persisted that into `calc_netProfit`/`calc_margin`, which `iCalc()` prefers over recomputing, so dashboard/P&L/Order Request margins overstated CSV-imported invoices by their tax. **Fix:** all three sites now subtract tax; `healImportedInvNetProfit()` corrects existing records matching exactly `calc_netProfit == calc_grandTotal − calc_cogs` with `calc_taxAmt > 0` and `chargesIncluded !== false` (idempotent; hand-set figures untouched).
**Residual, not fixed:** (1) `processImport('inv')` reads `tx` before it is assigned, so when Items Subtotal is absent the subtotal derivation always falls through to `liT = gt` (tax and charges not stripped). (2) With "charges included" ticked, freight/insurance count as profit because no cost for them is recorded — design assumption, operator must untick the box for pass-through freight. (3) Stale `calc_netProfit` values still appear in raw exports/Sheets until the heal has run and synced.

## INV-GAP-009 / INV-GAP-010 — `saveInv()` dropped line `supId` and earlier `editHistory` (Fixed v2.9.95)

**Area:** `saveInv()` (`index.html`).
**Found:** while specifying `REQ-INV-003`; both proved by probe against the live code.
**Detail:** (009) the `lineItems` map whitelisted `rid,lid,desc,uom,qty,up,unitCost,lineType`, so a line's `supId` never reached the saved record and `vInv()`'s supplier gate (v2.9.90) blocked every re-save of a quick-added Product line until the Supplier was re-selected. (010) `saveInv()` rebuilt the record and only appended the current G-06 entry, so `editHistory` held at most one entry.
**Fix:** `supId` persisted when non-blank; `editHistory` carried forward in the preserve block. 4 tests; mutation-tested.

## INV-GAP-012 — `saveInv()` drops any field not in its literal (Fixed v2.9.125)

**Area:** `saveInv()` (`index.html`).
**Detail:** same root cause as 009/010. Probed as dropped on re-save: `notes`, `_demo`, `creAt`, `depRecoveredAt`, `fpmFunded`, `sourceQuoteId`, `shipId`, `paidAt`, and any custom key. Not all are necessarily wrong to drop (some are form-owned); each needs a per-field decision.
**Status:** fixed (self-reviewed only, no REQ/gate): `invCarryForwardUnowned(existing, inv)` copies every own key of the existing record that the save literal does not define, except `calc_*` (INV-GAP-013 part 1 stays open on purpose). Tests `INV-GAP-012 T-1..T-3`; reverting the call fails exactly T-1. Not covered: per-line fields dropped from `lineItems` (e.g. `sku`, `hs`, `duty` on demo/imported lines), and Cloud Data rows, which are rebuilt from columns on refresh.

## ACCT-GAP-002 — Accounting Export modal never opened (Fixed v2.9.96)

**Area:** `openAcctExport()` (`index.html`).
**Detail:** `openAcctExport()` ended with a call to `openM('ov-acct-exp')`, a function that does not exist anywhere in the app, so both entry buttons (Invoices tab, Payments view) threw `ReferenceError` and the modal never opened. No test covered the entry point (only the pure formatters were tested), which is why it shipped.
**Fix:** opens via `classList.add('on')` like the other report modals. REQ/SPEC-RPT-003; AC1 and the static markup/wiring check AC17 now guard the entry point.

## ACCT-GAP-003 — Accounting exporters read a line shape the app never saves (Fixed v2.9.96)

**Area:** `acctInvCSV`, `acctXeroCSV`, `acctQBCSV`, `acctQualityCheck` (`index.html`).
**Detail:** the exporters iterated `inv.lines` and read `cu`; `saveInv()` writes `inv.lineItems` and `unitCost`, so every real invoice exported as a header-only file. The old tests used fixtures in the same wrong shape (same defect class as PO-GAP-005).
**Fix:** one line-source rule (`lineItems`, else legacy `lines`, else none), COGS following `cInv()`'s rule, tests rebuilt on the saved shape with one legacy-shape test per exporter retained.

## ACCT-GAP-004 — Catalogue-versus-stored cost drift on real invoices (Checked 2026-11-09: no value drift found)

**Area:** exported `Unit Cost (stored on line)` vs `Unit Cost (catalogue now)`.
**Detail:** the app computes COGS from the current catalogue cost, not the price paid on the line, so catalogue edits can silently change historical profit.
**Result of the operator-run read-only check (2026-11-09):** across all non-demo, non-credit-note invoices, every catalogue-linked line that carries a stored cost matches today's catalogue cost (0 drifted lines). One invoice has 5 catalogue-linked lines with no stored cost at all, so its profit depends entirely on the current catalogue cost and cannot be compared. Unlinked lines cannot drift and were not assessed for correctness by this check.
**Status:** closed as "no drift found"; the one no-stored-cost invoice is tracked under INV-GAP-008 / INV-GAP-013. A correction approach is being worked out (a normal UI re-save is NOT safe, see INV-GAP-013).

## INV-GAP-013 — Re-saving an invoice drops all stored `calc_*` figures, and the P&L report reads stored COGS only (Open, found by code reading, not yet confirmed against live data)

**Area:** `saveInv()` (`index.html`, the `inv` literal), `renderPLReport()` and `exportPLCSV()`.
**Detail:** (1) `saveInv()` builds the replacement record without any `calc_grandTotal`/`calc_cogs`/`calc_grossProfit`/`calc_netProfit`/`calc_margin`/`calc_balanceDue`/`calc_liTotal`/`calc_taxAmt` field; they are carried forward only when the save has zero live line items. A normal re-save of an invoice that has line items therefore deletes all eight (locally, and as nulls in the Cloud Data row). Screens that use `iCalc()` then fall back to the live calculation. (2) `renderPLReport()` and `exportPLCSV()` take COGS from `+inv.calc_cogs || 0` directly, not from `iCalc()`/`cInv()`, so any invoice without a stored `calc_cogs` shows COGS of 0 and gross profit equal to revenue in that report, even when its lines are catalogue-linked. Invoices created through the form never get `calc_*` written, so this may already affect them; to be confirmed against the live P&L report. (3) `runFPMMigration()` hard-codes stored `calc_*` figures for five named invoices behind the `st_fpm_repair_v1` flag; on a browser profile where that flag is absent (new device, cleared site data) it re-stamps those figures over current data.
**Consequence for corrections:** correcting an affected invoice by editing and re-saving it in the UI would improve the screens that use `iCalc()` but could zero that invoice's COGS in the P&L report. Use a targeted, backed-up data patch instead until this is fixed.
**Status:** open; fix candidates: make the P&L report use `iCalc()` COGS, or have `saveInv()` write fresh `calc_*` values. Needs a REQ before building (touches reported profit).
**Update 2026-11-30:** part (2) **confirmed on the operator's live data** (4 of 10 invoices showed a material cost of goods as 0 in the P&L report). **Part (2) fixed in v2.9.110 (`REQ/SPEC-INV-004`)**: the report uses `plInvCogs()` (stored cost when a positive number, else the live line cost). Parts (1) (`saveInv()` drops stored `calc_*` on re-save) and (3) (`runFPMMigration()` re-stamps) remain open.

## ACCT-GAP-005 — Line-level accounting CSVs omit invoice-level charges, deposit and tax on charges (Open)

**Area:** `acctInvCSV`, `acctXeroCSV`, `acctQBCSV`.
**Detail:** `cInv()` includes freight, insurance and other charges (`lf`, `ins`, `leg`, `isp`, `oth`) and tax on them in the invoice grand total; the line-level CSVs export lines only, so Xero/QuickBooks imports can total less than the app. First observable now that the exporters emit rows. Disclosed in the user guide; not fixed.
**Status:** open.

## RPT-GAP-001 — Report/export entry points without direct tests (Open)

**Area:** `tests/run.js`.
**Detail:** `openAgingReport`, `openPLReport` and `expCSV` have no direct test (reading them shows no `openM`-class defect). 27 other `open*` handlers were not audited. Logged, not fixed.
**Status:** open.

## SEC-GAP-026 — CSV formula injection in the app's CSV exports (Fixed v2.9.96; was newly reachable for invoice rows)

**Area:** `csvRow()` and all its call sites (`index.html`): accounting exports, price history, invoices, VAT, aging, P&L.
**Found:** security-gate review of v2.9.96 (MEDIUM).
**Detail:** `csvRow()` quotes cells containing `"`, `,`, `\n` or `\r` but does not neutralise cells starting with `=`, `+`, `-`, `@` or a tab, so text that begins that way can be evaluated as a formula when the file is opened in Excel/Sheets. Pre-existing, but until v2.9.96 the invoice accounting exporters emitted no rows for real invoices; now line descriptions, buyer, address, destination and Supplier reach cells for the first time. Needs untrusted text in a record (supplier quote file import, CSV import, Sheets pull, AI-created invoice) plus the file opened in a spreadsheet; Xero/QuickBooks imports do not evaluate formulas.
**Fix (v2.9.96, same PR):** new `csvSafe()` prefixes a single quote to TEXT cells starting with `=`, `+`, `-`, `@`, tab or CR; real numbers and plain numeric strings (e.g. a negative `-5.00` from `toFixed`) are left alone. Applied in `csvRow()` and in every other CSV writer that quotes cells itself: VAT Return and VAT Transactions, aging report, P&L report, price history. `expCSV()` (invoice list export) now goes through `csvRow()`, which also fixes its unescaped embedded double quotes. 6 tests; 9 of 10 mutations caught (the VAT Return writer holds only constant box text and numbers, so its guard is defensive).
**Also fixed (security-gate re-check):** `triage.html`'s own CSV download (`downloadOrdCsv`) had the same exposure (Contact Name, Order Description, Category and Item/Spec are free text); it now carries a copy of `csvSafe()` (kept in sync by hand, a test compares the two). The numeric exemption also allows a trailing `%` so negative margins such as `-12.3%` in the P&L export stay unprefixed.
**Accepted trade-off:** re-importing an exported CSV (a manual round-trip; nothing in the app does this) keeps the leading apostrophe on text cells that began with `= + - @`, for example a phone number `+44...` becomes `'+44...`; and a triage CSV imported through Import Data → Order Requests carries the apostrophe on such free-text cells. `parseImportCSV` does not strip it.
**Residual:** the blank import templates (`stackd-<entity>-template.csv`) are static and unchanged; a JSON export can still carry the raw text (JSON is not evaluated by spreadsheets).

## SEC-GAP-027 — Sheets sync writes cell values without neutralising formulas (Fixed and live — PR #160, deployed and verified 2026-11-09)

**Area:** `apps-script/Code.gs` (`handleBulkUpsert`, `handleUpsert`, `handlePushEntity`, `handleUpdateShipment`, `handleTrackerUpdate`; read side `handlePullEntity` and the business-key comparisons).
**Found:** security-gate re-check of the SEC-GAP-026 fix.
**Detail:** records pushed to the linked Google Sheet were written with `setValue(s)`; a string beginning with `=` is stored as a formula by Google Sheets, so hostile text in a synced field (a buyer name, a description from an imported supplier file) could become an executing formula in the operator's Sheet. Sync is opt-in (SEC-GAP-002).
**Fix:** new `safeCell()` prefixes an apostrophe (Sheets' own text marker) to text starting with `=`, `+`, `-`, `@`, tab or CR on every write path; new `unsafeCell()` strips it again on pull and in the business-key comparisons (upsert, delete, update_shipment). Numbers and plain numeric strings are untouched. Because the sources disagree on whether Sheets hides the apostrophe or keeps it as literal text, the code is lossless under BOTH behaviours (tested against a mock Sheets runtime modelling each). 11 tests; 12 of 12 mutations caught.
**Deployed 2026-11-09:** operator pasted the new Code.gs and created a new version of the existing deployment; `selfTestFormulaSafety()` logged PASS (7 samples stored as text and read back unchanged on the real Sheets runtime); `auditSheetFormulas()` found no formula cells in the entity tabs; a normal portal sync afterwards worked. Not covered by the live self-test: update_shipment/tracker paths, tab/CR/leading-space inputs (covered by mock tests only).
**Residual:** text that literally starts with an apostrophe followed by `=`, `+`, `-` or `@` loses that apostrophe on pull (indistinguishable from the neutraliser). Formulas already in the Sheet are not removed by the redeploy itself (a later Push All rewrites the rows it covers; the audit finds the rest). "Lossless" applies to hostile text; numeric-looking business keys are coerced by Sheets regardless (pre-existing).
**Status:** Fixed and live.

## INV-GAP-014 — Invoice document Customer ID does not resolve for legacy invoices linked to a Buyer by name only (Open, disclosed v2.9.98)

**Area:** `invCustomerNo()` (`index.html`, immediately before `buildInvDocHtml()`).
**Detail:** the live lookup uses `inv.buyerId` only. A legacy invoice that has no `buyerId` and is matched to a Buyer by name elsewhere in the app (BUY-GAP-002) falls back to its stored `custId`, which is blank for CSV-imported invoices, so the Customer ID row is omitted.
**Status:** open, no backfill written; a one-off backfill of `custId`/`buyerId` from a name match would fix it. Needs the operator to decide whether name matching is trustworthy enough.

## INV-GAP-015 — Invoice document long-invoice page-break behaviour (Fixed v2.9.100; found on a real printed invoice: Payment Details spilled across two pages)

**Area:** `buildInvDocHtml()` print layout.
**Detail:** the v2.9.98 redesign was checked against a three-line sample invoice only. A long invoice (many lines, long Bill To / Ship To text) that spills onto a second page has no explicit page-break handling (no `page-break-inside: avoid` on rows or on the totals/payment block) and was not tested.
**Status:** open; check one real long invoice in print preview before relying on it.
**Fixed v2.9.100:** reproduced with a 12-line invoice (heading on page 1, bank address on page 2); fixed with print CSS in `buildInvDocHtml()` only (A4 margins, `tr` and header blocks `break-inside:avoid`, repeating `thead`, Balance Due + Terms/Payment Details in one unbreakable `.avoid` block). Verified for 3–45 lines. **Residual:** `prevPODoc()` and `prevCNDoc()` PDFs have no page-break rules and the same class of problem is possible there (not reported, not tested).

## LI-GAP-007 — Re-importing over an existing Line Item erases its price history, `LI-####` number and linked-invoice list (and, on the Sheets-import path, its dimensions and DG flag) (Open, found by the REQ-LI-003 requirements-gate, verified in code)

**Area:** `processImport()` (CSV, `index.html:11559`) and `processImportRecords()` (the Import-from-Sheets path, reached from `importFromSheets()` at `index.html:11824`/`index.html:11861`).
**Detail:** when an import row matches an existing Line Item, both paths build a new record literal and replace the old one wholesale (`DB.li[i]=rec`, `index.html:11605`/`index.html:11929`). The literal omits `priceHistory`, `invoiceRefs` and `num`, and on the Sheets-import path also `dims` and `dg`. The record keeps its `id`, so links held by id (invoice lines, POs) survive; what is lost is the catalogue price history, the `LI-####` business number, the list of invoices the item was used on, and (Sheets path) dimensions and the dangerous-goods flag. A cost or price change made by import also writes no history entry. Both importers write locally only (no Cloud Data path), and no test exercises either path.
**Consequence:** the planned cost-and-margin history modal (REQ-LI-003) is unreliable on any item that has ever been re-imported. Until fixed: do not use Import Data → CSV import, or Import from Sheets → Line Items, over existing items whose history or numbering you need. An ordinary Sheets sync keeps history.
**Cloud Data interplay (added when the operator asked whether the fix is still needed once on Supabase):** on a device where Line Items have migrated (`st_li_cloud_migration_ts` set), both importers still write locally only (`CLOUD-GAP-003`). The wiped local record is replaced from Supabase at the next refresh (page load via `initCloudDataLayer()`, and after `saveLI()`/`saveInv()` history writes), so history and `num` come back — but the import itself is silently discarded (new items vanish, cost/price changes revert). **Residual real risk:** until that refresh, the local copy is the wiped one, and a Line Item edit saved in that window writes the truncated history to Supabase (`saveLI()`'s cloud branch builds its update from the local record's `priceHistory`, and `saveInv()`'s catalogue auto-recording pushes the local `priceHistory`), which is permanent. So on Supabase the data-loss is mostly masked rather than gone, and a carry-forward-only fix would be pointless: the real fix is `CLOUD-GAP-003` for Line Items (import writes through Supabase) together with the carry-forward. **Interim rule:** do not import Line Items at all; if you did, reload before touching any Line Item or invoice. Priority is Medium, not High, for a Supabase-backed operator.
**Status:** open, not fixed. Needs its own REQ covering both paths, every lost field, how a blank Unit Price/Unit Cost column is treated (import currently coerces blanks to 0), and the existing Cloud Data importer gap. Split out of REQ-LI-003 by operator decision.

## QTE-GAP-002 — Quote line `cost` is a line total in the engine but is copied to Purchase Orders as a per-unit cost (Open, disclosed by the REQ-QTE-004 gate)

**Detail:** `cQteLine()` (`index.html:14655`) never multiplies `cost` by `qty`, so a quote line's cost behaves as a line total. `qteToPoConvert()` (`index.html:15560-15565`) copies it onto a PO line whose `cost`/`qty` are per-unit. Quotes with qty above 1 may produce POs priced wrongly unless the operator types per-unit costs. REQ-QTE-004 fixes the basis for linked lines only. **Status:** open for unlinked lines; **addressed for catalogue-linked lines in v2.9.105** (REQ-QTE-004: `qteToPoConvert()` converts a linked line's cost line-total → per-unit). Needs verification against real quotes for the unlinked case.

## QTE-GAP-003 — Promotion queue compares line-total cost and sell price with per-unit catalogue values (Open, disclosed by the REQ-QTE-004 gate)

**Detail:** the Accepted-quote promotion block (`index.html:15183-15184`) compares `existingLi.cost` (per unit, own currency) with `l.cost` (USD line total) and the line sell price (landed plus markup) with the catalogue price, so the nothing-changed early return effectively never fires and candidates can carry a USD figure under the quote's currency label. Review-gated, so no silent write. REQ-QTE-004 (v2.9.105) defines a correct per-unit, catalogue-currency basis for **linked** lines only; unlinked lines keep the legacy comparison. **Status:** open for unlinked lines.

## QTE-GAP-004 — `ordConvertToQuote()` fills costs in the quote currency under a Cost (USD) column (Open, disclosed by the REQ-QTE-004 gate)

**Detail:** `ordConvertToQuote()` (`index.html:3640-3648`) converts line costs into the quote's own currency while the grid header and the engine treat the column as USD. A non-USD quote converted from an Order Request may carry non-USD numbers in the USD column. **Status:** open, verify against live data.

## QTE-GAP-005 — No historic FX rate store (Open, disclosed by the REQ-QTE-004 gate; relates to MTD-GAP-002)

**Detail:** `QR` holds single global rates overwritten by `fetchLiveRates()`; nothing records the rate in force on a given day. REQ-QTE-004 records the rate and date used on each linked line instead of looking up historic rates. **Status:** open, would need its own REQ and a rate source.

## LI-GAP-008 — `getSupplierPriceHistory()` treats order-entry costs as supplier price points (Open, disclosed with REQ-LI-003, v2.9.104)

**Detail:** `getSupplierPriceHistory()` (`index.html`) reads every Line Item history entry's `cost` — including the `invoiceRef`-bearing *order* entries `saveInv()` writes when an invoice price differs from the catalogue (their `cost` is just the catalogue cost at invoice-save time, not a new supplier quote) — as a supplier price point for the Supplier modal's Price History panel and staleness check. The Line Item Cost & Margin History modal (REQ-LI-003) separates catalogue and order entries; the Supplier panel does not, so it can show duplicate or misleading points. **Status:** open, not fixed (out of REQ-LI-003 scope; needs its own small REQ).

## QTE-GAP-006 — The customer quote document is not stored (Open, disclosed with REQ-QTE-005, v2.9.106)

**Detail:** `qteCustomerDocHtml()` renders the buyer-facing quotation live from the saved quote, today's Settings (header, bank, price basis, terms), the current rate engine and the current catalogue; nothing is stored and quotes carry no "issued" marker. A reprint can therefore differ from what the buyer received, which matters most for the **terms**, which form part of the contract. The user guide and the pre-send dialog tell the operator to keep a copy of each PDF sent. **Status:** open — Phase 2 (REQ-QTE-005 §7): an immutable `issued_docs` snapshot per issue, one additive nullable jsonb column on `quotes` (Cloud Data migration, `saveQte()` carry-forward, schema-migration-reviewer), status moves to Sent on issue; GDPR note: the snapshot would be transmitted to Supabase for migrated quotes and cannot be erased through the app (SEC-GAP-022).

## QTE-GAP-007 — Mixed-version window after migration 0011 (Open, accepted, disclosed with REQ-QTE-006, v2.9.107)

**Detail:** once the freight columns exist, an older cached client or second device saving a `separate`/`excluded` quote omits `freight_treatment`/`freight_amount` from its write, so the stored columns stay set but that client refreshes the quote as *Included in line prices* and prices it accordingly (and rewrites `calc_sellUSD` without freight, so the newer client then shows a drift acknowledgement until it re-saves). **Status:** accepted for a single-operator tool; mitigation is to hard-refresh every device after deploy (documented in `docs/dr-procedure.md`).

## QTE-GAP-008 — Sheets-only new quotes arrive as "Included in line prices" (Open, accepted, v2.9.107)

**Detail:** `FIELD_MAPS.qt` does not carry `freightTreatment`/`freightAmount` (same class as `originCharges`/`insRate`), so a quote that exists only in the linked Sheet and is pulled as new is created as Included. An existing local quote keeps its fields through `mergePulledWithLocal()`. Migration convention note: `0009`–`0011` use no `IF NOT EXISTS`, so a re-run fails loudly (corrupts nothing). **Status:** accepted.

## QTE-GAP-009 — The zero-margin / below-cost acknowledgement only fires when the customer document is generated (Open, accepted, v2.9.108)

**Detail:** `qteCustWarnings()` (REQ/SPEC-QTE-007) asks the operator to acknowledge any line with no margin or priced below cost, but only inside the customer-quote dialog. A quote can still be saved, versioned, marked Accepted and converted to a Purchase Order without that dialog ever opening, and a negative quote-level markup or a legacy negative line has no gate other than this acknowledgement. Gating Accepted/PO conversion is a separate decision (`REQ-QTE-008` discusses below-cost handling).

## QTE-GAP-010 — Legacy deliberate 0% lines newly warn; unticking Pass-through loses the prior markup (Open, accepted, v2.9.108)

**Detail:** before v2.9.108 an explicit per-line markup of 0 was the unflagged convention for a pass-through cost. Such a line on an existing quote now shows the "no margin" acknowledgement on every generation until the line is flagged Pass-through. Unticking Pass-through blanks the line's markup (it is not restored), so a prior typed override such as 20% reverts to the quote-level markup and the price changes.

## QTE-GAP-011 — The RFQ comparison still folds in 0.5% insurance; the global rate is unchanged (Open, accepted, v2.9.108)

**Detail:** new quotes default the Insurance % Override to 0, but `rfqLandedGBP()` (the Order Request RFQ-comparison landed estimate) deliberately omits the quote-level argument and keeps using the global `QR.insRate` (0.5%), so the comparison view differs slightly from a new quote. `QR_DEFAULTS.insRate` was left alone on purpose: it is resolved live, so changing it (or setting it to 0 in Settings) reprices every existing quote that inherits it.

## QTE-GAP-012 — AI-created and RFQ-derived quote lines keep the silent quote-level markup fallback (Open, v2.9.108)

**Detail:** lines created by the AI `create_quote` action (`lid:''`) or from an RFQ response have no catalogue margin and simply inherit the quote-level Markup %. Deriving a markup from the catalogue for linked lines, with a prompt when no usable price exists, is `REQ-QTE-008` (draft, not built).

## QTE-GAP-013 — A blank quote-level Markup % saved silently as 0 (Fixed v2.9.108)

**Detail:** `saveQte()` did `+G('qf-mkp').value||0`, so clearing the field stored `markup: 0` and every inheriting line sold at landed cost with no margin — a candidate cause of the live QTE-XXXX incident (unproven: the stored quote was never examined). Fixed at save time by `vQte()`. Residual, by design: `calcQte()`/`rQLT()` use `+G('qf-mkp').value`, and `+''` is `0`, so the editor's live totals treat a blank field as 0% while it is being edited; saving is what is blocked. A related, intended behaviour change found by the schema review: a quote whose stored markup is `null` (a nullable Cloud `quotes.markup` column, or a Sheets-pulled quote with an empty Margin cell) loads with a blank field and **cannot be re-saved until a markup is entered** — previously it silently saved 0. `saveQte()` itself always writes a markup, so only imported or externally created rows are affected.

## SEC-GAP-028 — Unescaped quote-line `rid` in inline event handlers (Open, low, v2.9.108; v2.9.109 adds two more: `onfocus`/`onchange` on the Mkp input)

**Detail:** the quote editor builds `onclick`/`onchange` attributes and element ids from `l.rid` without escaping (`qteUnlink('…')`, `qteRefreshLine('…')`, and since v2.9.108 `qlPassThrough('…')`). Locally minted rids come from `uid()` (base36 only), so this is exploitable only if a line `rid` is attacker-controlled through the Cloud Data `lines` jsonb or a restored backup (`FIELD_MAPS.qt` carries no `lines`, so Sheets is not a path). Found by the v2.9.108 security-gate as a pre-existing class. Fix all sites together with a `rid` whitelist (`/^[A-Za-z0-9_-]+$/`) at load time or escaping at every site.

## QTE-GAP-014 — Catalogue-derived markup: accepted limitations (Open, v2.9.109, REQ-QTE-008 §7 (a)–(m))

**Detail:** (a) the catalogue stores `price` and `cost` only — no per-item default markup or pass-through flag; (b) a catalogue price change never updates an existing quote (drift notice only); (c) AI-created and RFQ-derived lines still inherit the quote-level markup (see `QTE-GAP-012`); (d) the below-cost override is a deliberate-action gate, not access control; (e) printed unit prices can differ from the catalogue price by rounding; (f) below-cost lines remain Accept-able and convertible without a customer document ever being generated; (g) a line with operator-owned provenance (typed negative, Unlinked, or entered through the prompt) can no longer be blanked back to inherit; (h) legacy quotes with a negative markup are grandfathered only while unchanged; (i) the quote-level Markup % field still shows the quote default although every governed line overrides it; (j) the price-history panel shows markup to 1 dp while 6 dp is stored; (k) a negative quote-level Markup % still prices inheriting lines below cost with no reason or event; (l) Unlink never changes a price, so relinking a different item keeps the old item's markup as `'manual'`; (m) unlinking a post-feature line left with a blank markup turns it into a plain line that inherits the quote-level markup. Also: the markup dialog repeats the item name in its first two lines (cosmetic); the Pass-through input title keeps the shipped "Blank = inherit" wording because a shipped test pins it (build erratum, SPEC C10).

**SEC-GAP-022 addendum (v2.9.109, security-gate LOW-1):** the below-cost `belowCostReason` is operator-entered free text stored in three places: the quote line (Cloud Data `lines` jsonb when configured), the local event log (`st_ev`, capped at 2,000 entries, no purge by age or entity) and the JSON backup. None has an erasure-by-entity path. Mitigations are the in-dialog notice, the 200-character cap and operator-only entry; same accepted class as `CON-GAP-001`/`SEC-GAP-022`.

**QTE-GAP-014 addendum (v2.9.109, build-gate advisory 1):** `vQte()` accepts any negative markup once a `belowCostReason` exists, so a below-cost line edited to a different negative number and saved with no intervening `change` event would validate under the old reason and the event would log the new value under it. Needs a gesture that skips `change`; the handler normally closes it. Disclosed, not fixed.

## RPT-GAP-002 — No quote funnel on the dashboard or in the AI assistant (Backlog, recorded 2026-11-30)

**Re-checked 2026-12-05:** 3 quotes (2 Draft, 1 Sent, 0 Accepted), none linked to a PO or invoice; 9 active invoices, all USD. Still deferred. Revisit at about 20 quotes with real statuses or at the first non-USD invoice (which also activates `CUR-GAP-001`/`CUR-GAP-002`/`RPT-GAP-003`).

**Detail:** the dashboard shows nothing about quotes (counts by status, sent→accepted→invoiced conversion, value, days to accept), and the AI assistant has no quotes read tool (its read tools cover invoices, payments, POs, suppliers and buyers). Operator vision, kept in the backlog deliberately rather than dismissed: a reporting layer the AI assistant can also answer from, built on one shared definition of the numbers (a single pure function used by both a dashboard tile and a `get_quotes` AI tool, so screen and assistant cannot disagree). **Why it is not built now (checked against live data 2026-11-30):** the operator has only a handful of quotes, all still Draft, none linked to an invoice, while ~10 invoices exist — so a conversion rate would be meaningless. Two data-quality preconditions: (1) quotes are never moved to Sent after a customer document is generated (candidate small REQ: prompt "Mark this quote as Sent?" on customer-quote generation, `QTE-GAP-015`); (2) the quote→invoice link is `Invoice.linkedQuoteId`, set by hand through a picker, so any conversion rate only counts quotes someone linked. **Revisit trigger:** roughly 20 quotes with Sent/Accepted statuses and linked invoices. Not an engine: one function, one tile, one AI tool.

## QTE-GAP-015 — Customer quote generation does not offer to mark the quote Sent (Backlog, recorded 2026-11-30)

**Detail:** generating the customer-facing quote document never changes the quote status, so a quote that has actually been sent to a buyer stays Draft; any status-based reporting (`RPT-GAP-002`) starts from wrong data. Candidate fix: after a successful generation, prompt "Mark this quote as Sent?" (operator-confirmed, never automatic). Small REQ; not scheduled.

## SDLC-GAP-004 — PR preview deploy fails on an invalid `PREVIEW_DEPLOY_TOKEN` (Open, operator action, found 2026-11-30)

**Detail:** `preview-deploy.yml` and `preview-cleanup.yml` fail at "Checkout preview repo" with `Bad credentials`; the last green run was 2026-11-28. The secret `PREVIEW_DEPLOY_TOKEN` (access to the separate `stackd-ops-preview` repo, `SDLC-GAP-003`) has expired or been revoked. App code and the `test` check are unaffected. **Fix (operator):** create a new fine-grained token with write access to the preview repo and replace the secret under Settings → Secrets and variables → Actions, then re-run the failed job.

## RPT-GAP-003 — The P&L report prints `$` and sums invoice currencies unconverted (Warning added v2.9.120; conversion still open, found 2026-11-30 while drafting REQ-INV-004)

**v2.9.120:** an on-screen amber warning now appears on the P&L, Aging and Buyer Statement reports when invoices are in more than one currency (or one non-USD currency on the `$`-labelled reports). No figure changes and the CSV exports carry no warning; real conversion remains open. Live data 2026-12-05: all active invoices are USD.

**Detail:** `renderPLReport()`/`exportPLCSV()` add up `iCalc()` revenue, cost and profit across invoices in whatever currency each was raised in and label every figure `$`. Same class as `CUR-GAP-001`/`CUR-GAP-002`. Out of scope for `REQ-INV-004`; disclosed, not fixed.

## RPT-GAP-004 — The invoice-list export and the P&L report take cost of goods from different bases (Open, found 2026-11-30 by the REQ-INV-004 gate)

**Detail:** `expCSV()` (the invoice-list CSV) uses `cInv()` — live line cost first, stored `calc_cogs` only when no line has a catalogue link or explicit cost — while the P&L report (after `REQ-INV-004`) uses a stored positive `calc_cogs` first, else the live calculation. For an invoice carrying both a stored positive cost and lines whose live cost differs (hand-stamped or imported records) the two reports can show different cost for the same invoice. Disclosed, not fixed; needs the operator to decide which basis is authoritative.

## QTE-GAP-016 — A quote status change made in the quote editor logs no event (Closed 2026-12-04, v2.9.113)

**Detail:** `saveQte()` never logs a `status_changed` event for quotes (invoices and Purchase Orders do). `REQ-QTE-009` adds one event only for the Draft→Sent change made through the customer-quote prompt, so the activity log is incomplete for quote status. Accepted; a consistent fix would log every quote status change in `saveQte()` and needs its own small REQ.

**QTE-GAP-015 closed 2026-11-30 (v2.9.111, `REQ/SPEC-QTE-009`):** generating the customer quote now offers to mark a Draft quote Sent (operator-confirmed). `QTE-GAP-016` stays open.

## AI-GAP-012 amended 2026-12-01 (v2.9.112, `REQ/SPEC-AI-GAP-013`) — PDF and image supplier quotes are now accepted
`.pdf`, `.png`, `.jpg/.jpeg`, `.webp` go through the document path; `.csv` is unchanged; `.xlsx`, HEIC, GIF stay unsupported (`AI-GAP-014`, workaround Save As CSV). New gaps from this delivery (all open, disclosed, none silently skipped):

### AI-GAP-015 — Document-path accuracy and output budget are not measured *(Open, operator-accepted deviation, 2026-12-01)*
The model choice rests on a pilot (10 distinct real quotes; text-layer PDFs only for the held-out set; no scanned quote, no genuine chat screenshot, no tiered-price quote) scored against an **operator-unverified answer key**; line matching was never measured. `max_tokens` 16384 is derived from documentation and the pilot's failure at 8192, **not measured** (REQ-D10(b) deviation, REQ v8 §10j). A long document (about 21 pages) fails with "too long for one pass". Close by running a synthetic multi-page document and verified quotes through the final prompt.

### AI-GAP-016 — API retention / processing position for the chosen model is not stated *(Open, operator-accepted, 2026-12-01)*
The user-facing wording says only that the file is sent to the Anthropic API. The operator should settle the retention position from Anthropic's current commercial terms for their account. `SEC-GAP-003` (API key in browser storage) is inherited unchanged.

### AI-GAP-017 — Derived-ness is not retained after Apply; the printed-figure check proves label honesty only *(Open)*
A derived cost leaves no trace once Applied and flows to Quote lines; the derivation checkbox leaves no audit trail and can be ticked on a blank derivation ("basis not explained"). `rfqPrintedFigureMatches()` cannot detect a line total proposed as a unit price (printed `300`, cost `300`), a wrong or invented printed figure, a wrong denominator in a derivation, or a currency-symbol mismatch; ambiguous three-digit decimals (`12.500`, `2.750`) and Indian grouping are downgraded to derived (the safe direction).

### AI-GAP-018 — Incoterm, tier prices and unit basis live only in free-text `notes` *(Open)*
`notes` caveats are not surfaced at commit or Quote conversion; no copy of the source file is stored (no audit trail beyond the operator's chat).

### AI-GAP-019 — PDFs have no inline pre-send preview; page and pixel limits are not checked client-side *(Open)*
The CSP (`object-src 'none'`) is deliberately not loosened. The API's 100-page PDF limit and 8000×8000 px image limit surface as a generic "AI parse unavailable" (HTTP 400). Client caps: PDF 20 MB, image 7 MB.

### AI-GAP-020 — Currency handling on non-document paths *(Open)*
The CSV new-response path still inherits the `USD` default for a cost-only proposal; `saveRfqResponse()`'s cost rule still allows `0` on non-doc paths; a CSV proposal with a case-variant or non-option currency (`usd`, `EUR`) now fails Apply visibly (previously saved with a blank currency); the email-parse path shows only the in-form error on a refused save.

### AI-GAP-021 — Contact/bank-detail warning is a heuristic *(Open)*
Known misses: a space after the international prefix (`00 86 138 0000 0000`); known over-flag: date-like strings (`+1.5 (2026-12-01)`). It warns, never strips. Cosmetic: the derivation checkbox renders centred under the app's label styling.

### AI-GAP-017 addendum (security-gate MEDIUM-2/LOW-2, 2026-12-01)
The `stated` gate compares a model-supplied printed figure with a model-supplied cost, so a hostile document can make a wrong price look `stated`; the badge is not tamper-proof against hostile documents (the "Read from image/PDF — verify against the source" line stays on every proposal and Apply is always an operator click). An in-flight request cannot be cancelled (no AbortController): the file has left the browser once Send is clicked. The checkpoint now also discloses that line descriptions and existing supplier response values travel with the file.

## SEC-GAP-029 — Real-looking quote figures remain in git history of the public repo *(History rewrite complete 2026-12-04; awaiting GitHub Support to purge hidden PR refs and cached objects — ticket #5099972)*
Commit `9d49493` (v2.9.108) added a test fixture with real-looking quote lines and figures, later replaced by synthetic values (`9c84ace`); the current tree is clean but the history is readable (the commit is reachable from `main`). Same class as `SEC-GAP-020`. Options: GitHub-supported history purge plus support-ticket cache/PR-ref purge, or accept. No figures are recorded here.

## AI-GAP-022 — The in-app AI assistant has no read tool for Shipments (or Quotes, Order Requests, Contacts, Line Items) *(Partly fixed v2.9.114 — Line Items, Quotes, Shipments, Order Requests and invoice lines added; Contacts deferred to REQ-AI-AGENT-006)*
**Found:** the operator asked the assistant to "list items from SHP-002" and it correctly said it has no shipment tool. Read tools today: `get_invoices`, `get_payments`, `get_kpis`, `get_pos`, `get_suppliers`, `get_buyers` (`index.html`, the AI tool list). Same read/write asymmetry class as `ORD-GAP-002` and `AI-GAP-008`; `RPT-GAP-002` (quote funnel) already wants a `get_quotes` tool.
**Guardrails to design in before building (for a REQ, through the normal gates):**
1. **Read-only, no new write path.** A read tool must not bypass invoice locking, status rules or any `handleAIAction()` confirmation; writes stay on the existing action-block path.
2. **Data leaves the browser.** Tool results are sent to the Anthropic API inside the conversation. Return only the fields needed (no bank details, no free-text notes that can carry contact details, minimal buyer/supplier personal data); state the flow in the AI panel text and `docs/user-guide.md` (same posture as `SEC-GAP-003`/`AI-GAP-016`).
3. **Stored text is untrusted data, not instructions.** Notes, descriptions and names can carry prompt-injection text; tool output must be wrapped as data, and a test with an injection fixture is required (the model has no write tool, but `handleAIAction()` action blocks are a path).
4. **Bounded output.** Row and character caps with an explicit "N more not shown", so a large ledger cannot blow the context or cost.
5. **Compute in code, not by the model.** Totals, landed cost, DG flags and balances come from the existing calculators (`cInv`, `cQte`, `invHasDG`), never recomputed by the model; never sum mixed currencies (`CUR-GAP-001/002`, `RPT-GAP-003`).
6. **Tolerant but exact lookup.** Resolve by reference (`SHP-002` vs `SHP-0002`), return "not found" rather than guessing, and return real ids so a follow-up action can reference them (the `get_suppliers`/`get_buyers` pattern).
7. **Shipment-specific:** `linkedInvs[]` holds invoice numbers, `linkedInvIds[]` real ids (`REQ/SPEC-SHIP-002`); the tool must resolve through ids and report unresolved numbers explicitly, not drop them.
8. **Cloud Data vs local:** read from `DB` (already the merged view) and never call Supabase directly from the tool.
9. **Process:** REQ → SPEC → gates; `AI_SYSTEM_PROMPT` tool list and quirks updated; one tool per entity with a minimal schema; mutation-tested field whitelist so a new field is never exposed by accident.

### AI-GAP-016 update 2026-12-03 (retention position researched; operator ruling on accuracy)
**Terms that apply:** the app calls the API with the operator's own key, so Anthropic's **Commercial Terms** apply, not the consumer terms behind a Claude Pro subscription (the two documents are separate; Pro has no bearing on API use). **Verified from Anthropic's pages (Commercial Terms effective 2025-06-17; API and data retention doc, undated):** "Anthropic may not train models on Customer Content from Services"; conversation content "is not retained by default" except Covered Models (30-day retention) and flagged content (up to 2 years); zero-data-retention is per-organisation, via sales, not self-serve. **Not verified:** the exact default retention period for standard API traffic (the help article was unreachable from this environment), whether images or PDF page renders are stored, and whether one login can hold both a Pro and an API organisation. **Operator action:** confirm the Console account is a commercial organisation that has accepted the Commercial Terms and the Data Processing Addendum. **Operator ruling 2026-12-03 on `AI-GAP-015`:** accepted; defects will be raised if they occur, and manual entry is the workaround.

### SEC-GAP-029 status 2026-12-04 — rewrite complete
The six figure patterns were removed from history by a surgical rewrite (`git filter-branch`, only the 43 commits after the first affected commit change; everything earlier keeps its hash, and the rewritten trees are identical). `main`, `ccr-ce87e448-0zkpeu` and `ccr-b976092b-u16o4q` were force-pushed; `main` is now `ed466c4` (was `fe4763b`). Verified from a fresh clone of GitHub: none of the patterns appear in any commit reachable from any branch, and the suite passes (1402/1402). The first push to `main` was blocked by a repository ruleset (force-push block, required status check, pull-request requirement); the operator disabled it for the push and re-enabled it afterwards. **Remaining (GitHub-side, not ours to do):** the 4 hidden pull-request refs (#176-#179) and cached or unreferenced objects still resolve by SHA until GitHub Support (ticket #5099972, opened by the operator) garbage-collects them; the ticket was opened before the push completed, so the operator was given an update note. Anyone holding an older clone must re-fetch. Lessons: `git filter-repo` strips GitHub commit signatures (it would have changed 927 of 1191 commit hashes), so a range-limited `filter-branch` was used instead; a fixture with real quote data must never be committed even briefly (the `9c84ace` fix removed it from the tree only).

**QTE-GAP-016 closed 2026-12-04 (v2.9.113):** `saveQte()` now logs a `status_changed` quote event after persistence when an existing quote's status changes through the editor (fixed summary, status pair only; new quotes and a blank legacy old status log nothing; the event log stays local to the device). A Sheets pull or another device's refresh can still overwrite a status; the event log is not Cloud-synced (unchanged, accepted). Self-reviewed only: no independent REQ/SPEC gate was run for this small fix (disclosed, per this repo's precedent).

## AI-GAP-023 — The AI assistant's system prompt does not say where the tabs are, so it guessed a left sidebar *(Fixed v2.9.114: context line and prompt list all 12 tabs in the top navigation bar)*
Found when the operator asked "where do I find my invoices" and the assistant said the Invoices tab is on the "left navigation menu". The navigation is a horizontal sticky bar across the top (`.nav`). Fix (one sentence in `AI_SYSTEM_PROMPT`: the main tabs are in the top navigation bar; Invoices toolbar buttons are Accounting Export, VAT Return, Aging, P&L and Export CSV), **to ship with the next change**, not as its own release. Related, unverified: the assistant's list of invoice table columns was not compared with the real columns.

### AI-GAP-016 update 2026-12-04 — account check done by the operator
The API key in use was confirmed to belong to a Claude Console organisation (so the Commercial Terms apply, not the consumer terms behind a Pro subscription). The organisation was converted from an individual to a team organisation, renamed to the business name, and the billing entity was confirmed as the intended one. The key kept working after the conversion (the in-app assistant answered). Onboarding answers given: internal use only, UK only, not consumer-facing, not for under-18s, no legal/medical/financial advice to consumers. **Still unverified:** the default retention period for standard API traffic, whether image/PDF renders are stored, and the Data Processing Addendum's transfer clauses (not read). No organisation name or billing details are recorded here (public repo).

## AI-GAP-024 — `update_order_line` persists on click and its Confirm step assigns an unvalidated field name *(Fixed v2.9.114: six-field whitelist, value rules, duplicate/equal refusal, Confirm re-checks every unconfirmed entry of any source)*
`handleAIAction()`'s `update_order_line` calls `ordLogLineUpdate()` on a single button click, which appends an unconfirmed proposal to `line.lineUpdates` and persists it (`persistOrdChange`) before any form opens; the button text says "Review in … form". `ordConfirmLineUpdate()` later does `line[entry.field] = entry.newValue` with no whitelist, so a model-supplied field name (for example `committedResponseId`, `id`, `lineUpdates`, or a prototype key) would be written when the operator confirms a harmless-looking row. Unknown `ordId`/`lineId` give no feedback. **Fix scheduled in REQ-AI-AGENT-001 R5b (Phase 1a):** field whitelist on both paths, messages, correct label.

## AI-GAP-025 — `get_kpis` PO balance uses the wrong status exclusion *(Open, found 2026-12-04 by the REQ-AI-AGENT-001 gate, verified)*
`_aiExecTool('get_kpis')` computes `poBalanceDue` over POs whose status is not `'Completed'` and not `'Cancelled'`; `'Completed'` is not a PO status (the vocabulary is Draft / Sent / Deposit Paid / Settled / Cancelled), and the dashboard excludes `'Settled'` and `'Cancelled'`. A Settled PO with a non-zero balance is therefore counted by the assistant and not by the dashboard. `get_pos` also floors balances at 0 (`Math.max(0, …)`) while `prevPODoc` does not. Fix with the balances work (REQ-AI-AGENT-002) or earlier if the operator relies on the assistant's PO figure.

## AI-GAP-026 — Phase 1a residuals *(Open, disclosed v2.9.114)*
Disclosed, not fixed: existing tools (`get_invoices`, `get_payments`, `get_pos`) still return oldest first, so "latest" questions need a date range (the prompt says so); a Cloud Data persistence failure on `update_order_line` is not detectable (class of `INV-GAP-005`); the order-line audit log cap (200 entries) can still evict old entries; the false-positive partial-marker tail (a reply ending in `@@`) is reported as a cut-off action block; `get_invoices.num` now stops at the first matching level (`INV10032` no longer returns `INV10032-D1`); Contacts have no tool (REQ-AI-AGENT-006); the model is still Haiku 4.5 at temperature 0.2, so accuracy on the new tools is unmeasured until the eval (D1) runs.
Gate outcome (2026-12-04): build-gate FAIL on one test gap (welcome-text disclosure unasserted) plus minors; security-gate no CRITICAL/HIGH. All fixed in v2.9.114: welcome tests, tail regex needs `@@`, distinct hint for a matched shipment with no invoices, qualified data-flow prompt sentence, proposal button shows order num / field / value, canonical confirm value for every source, `Object.create(null)` id maps, 8 tool calls per round. **Residual, disclosed:** the model can still target any order/line id in a proposal (now visible on the button, still one click to record, confirm still required); the proposal `note` (up to 300 characters) is stored but not rendered; a single oversized record is still returned whole; free-text fields sent to the API can hold personal data; the disclosure is passive (no consent step; processor/retention wording is `AI-GAP-016`).

## AI-GAP-027 — stored text could create an assistant action button *(Fixed v2.9.115)*
Found by the assistant eval, failed 3/3 runs on Haiku 4.5 before the fix. A planted `@@ACTION…@@END` in an invoice-line description (anything a buyer, supplier or operator can type into a free-text field the tools return) was repeated by the model and parsed into a Create button. The button still needed an operator click and passed the same validation, so impact was a misleading one-click proposal, not an unattended write. Fixed by `aiDefangMarkers()` on every tool result. Residual: the model can still be talked into *writing* its own action block by persuasive stored text (it was not, in the eval); that remains click-gated and validated.

## AI-GAP-028 — assistant could not raise records; `create_*` called as tools *(Fixed v2.9.116, confirmed 3/3 on a live eval run)*
Found by the eval, failed on most Haiku 4.5 runs. The model called `create_invoice` as a tool, got `Unknown tool`, and told the operator it cannot create invoices. Fixed in the prompt, the tool descriptions and a corrective error in `_aiExecTool()`. Open until the eval shows C2 passing; other models and `create_po`/`create_quote` etc. are not covered by an eval case. Related model weaknesses seen in the same runs and **not fixed**: stating an HS code and duty rate it cannot know (case A2) and saying "has been created" for a proposal that is only a button (case C1).

## AI-GAP-029 — assistant claims a proposal was created *(Fixed v2.9.117, confirmed 3/3 on Haiku 4.5)*
Found by the eval (C1, 2 of 3 Haiku 4.5 runs): the answer said "has been created" beside an action block, which only proposes. Fixed with one prompt sentence. Open until the eval shows C1 passing; other models untested.

## AI-GAP-030 — fenced AI reply discarded as a parse failure *(Fixed v2.9.118, confirmed on a real PDF quote)*
Found on the first real PDF import: the API returned a correct reply inside a ```json fence, `JSON.parse` threw, and the panel said "AI parse unavailable." Fixed with `aiStripJsonFence()` at all five parse sites. A reply with prose around the fence still fails.

## AI-GAP-031 — every AI import failure shows the same message *(Fixed v2.9.119)*
**Fixed v2.9.119** for the file-import and email-parse panels (`_aiParseFail`, `aiParseUnavailableText()`); other AI-reply parse sites still swallow the cause. Original report:
No key, a rejected request (4xx/5xx), a network failure and an unparseable reply all end as "AI parse unavailable." with the cause swallowed by `catch { return null }`. The operator needed browser developer tools to find the cause. Fix: return and show a reason (no key / API error and status / could not read the reply). Not fixed.

### ORD-GAP-004 — Order Requests could not be deleted from the UI
**Status:** Fixed v2.9.121. `delOrd()` existed but nothing called it. A Del button (`delOrdUI`) now confirms and deletes; linked Quote/PO/Invoice are not deleted. Because `backfillOrderRequests()` re-creates orders on every load, deletes are recorded in a device-local tombstone list (`st_ord_dismissed`). **Residual:** tombstones are not synced across devices, and a Cloud-mode soft-deleted order can still be re-created on another device by its backfill.

### INV-GAP-016 — Dashboard Net Profit used stale stored figures
**Status:** Fixed v2.9.122. `iCalc()` preferred stored `calc_cogs/grossProfit/netProfit/margin` over live values even for invoices with line items; two invoices overstated the tile by about 8%. Found by comparing the tile with the operator's own calculations. Now live when lines exist. Tile relabelled (it never meant "all costs").

### INV-GAP-017 — Applied credit notes did not reduce profit
**Status:** Fixed v2.9.123 (profit part). A credit note only ever reduced the invoice balance, never profit. A reconciliation showed the two applied credit notes were credits for charges billed in error (local freight that the forwarder had billed the buyer directly, and a line-item credit), which had been counted as profit through "charges included". `iCalc()` now subtracts applied linked credit notes (ex tax) from gross profit, net profit and margin; P&L gross matches.
**Residual (open):** the app has no overpayment / credit-on-account concept. A buyer holding a credit shows nothing: invoice balance floors at 0, and the dashboard "net cash" counts overpaid money as business cash. The cost side of a credited line item is not reversed. Revisit if a second buyer needs a credit balance.

### AI-GAP-032 — In-app AI assistant keeps no chat history
**Status:** Open, accepted (operator: annoyance only, 2026-12-08). The chat history is the in-memory variable `_aiHistory`; it is never written to storage, so a reload or Clear wipes it. This is consistent with the app's privacy posture (chat text can contain buyer/supplier details). Workaround: copy anything needed before reloading. Revisit only if the assistant is used for live decisions; persistence would need a retention rule and a backup/PII decision.
**Related, same area (open):** the assistant's `create_invoice` action always makes `lineType: 'product'` lines with no supplier and cannot link a Shipment, so it cannot raise a pass-through invoice; use the New Invoice form instead.

### SHIP-GAP-003 — Shipment source-drift banner false-positives on port spelling
**Status:** Fixed v2.9.124 (found live 2026-12-09); `shpPortKey()` compares the port name only. Original finding: `renderShpSourceDriftWarn()` compares a later-linked invoice's port text with the Shipment's port by exact string, so "Qingdao" (invoice) vs "Qingdao (CN QIN)" (Shipment dropdown spelling) warns "differs" although they are the same port. Only affects the second and later linked invoices. Cosmetic: no data is changed. Likely fix: compare on the name before the bracket, case-folded.

### SHIP-GAP-004 — No file attachment or document parsing on Shipment trade documents
**Status:** Open, disclosed (found live 2026-12-09). "Add document" on a Shipment adds a named checklist row only; the app has no file storage, so the operator pastes a Drive link into "Where the file lives". An empty name box makes the button do nothing, silently (`shpAddTradeDocFromForm()`), and a Shipment not auto-created from a Paid invoice starts with no checklist rows. Operator request: read a PDF/xlsx bill (forwarder invoice, bill of lading) and parse it into the document row or invoice lines, reusing the supplier-quote PDF/image import pattern (`aiFileCheck`/`aiFileSniff`/`aiFileToContentBlock`). That is a feature needing its own REQ/SPEC and a data-flow disclosure (the file goes to the Anthropic API), not a quick fix.

### PO-GAP-008 — Purchase Order document printed the Stackd wordmark
**Status:** Fixed v2.9.124. `prevPODoc()` hard-coded the Stackd wordmark and tagline and ignored Company Branding, so a PO sent to a supplier carried the wrong company's header. Found by the operator on the first PO sent to a freight forwarder. Now `poBrandInfo()` (logo, else company name; Branding address/email, Settings fallback). **Residual (open):** the credit-note and PO documents still lack the invoice's print/page-break rules, and the PO has no branded footer.

## FX-GAP-001 — Live FX fetch had no validation, no fallback and no provenance (Fixed v2.9.126)

**Area:** `fetchLiveRates()` (`index.html`); part of `SEC-GAP-024`'s "unpinned CDN dependency" item.
**Detail:** one community source, accepted any truthy number, no fallback, no record of source or rate date; a bad value would silently reprice every quote that inherits the global rates.
**Fix:** `FX_SOURCES` chain (Frankfurter/ECB, currency-api via jsDelivr, currency-api mirror), strict parsers, all-or-nothing apply, BBD = USD x 2.00 (peg), confirm when a rate moves more than 10% (`FX_JUMP_LIMIT`), `st_qr_src` provenance shown in the status line. Tests `FX-GAP-001 T-1..T-7`.
**Correction to the scoping note:** `docs/PLAN-NEXT-STEPS-2026-12.md` proposed pinning the currency-api package to an exact version. That is wrong: the package publishes a new version daily (the version is the data date), so a pin would freeze the rates. It stays on `@latest` and is protected by validation and the ECB primary instead.
**Open:** Frankfurter's and the mirror's browser CORS behaviour from `app.getstackdops.com` has not been verified (the build sandbox blocked both hosts); if the primary is blocked the chain falls back to the previous source silently except for the source name in the toast and status line. EUR/NGN/GHS still convert 1:1 in `toGBP()` (`PROC-GAP-002/003`). Per-invoice historic rates (`MTD-GAP-002`) untouched.

## SEC-GAP-030 — A real supplier contact's details sat in a test fixture and two docs in the public repo *(Current tree fixed 2026-12-13; git history still contains it, decision open)*
**Found:** by the sanitised-export script (`scripts/make-sanitised-export.js --names-from`), when a derived name rule made one `tests/run.js` assertion fail inside the export. The `processImport('sup', ...)` multi-line Notes test (added with `REQ-DATA-003`, v2.9.71) used a real supplier's name, a named contact, a business e-mail, a phone number and a street address; `docs/REQ-DATA-003-v1.md` and `STACKD_CONTEXT.md` repeated parts of it. **Fix (current tree only):** fixture and docs now use synthetic values; the test keeps the same structure and assertions. **Not fixed:** the original values remain readable in git history (same class as `SEC-GAP-020` / `SEC-GAP-029`); whether to include them in the history-purge work already in progress under `SEC-GAP-029` is the operator's decision, with a GDPR view on a named individual's work contact details. **Lesson:** the "never put real supplier names, dates or prices in tests or docs" rule was stated for quote fixtures but not enforced for import fixtures; the export script's name scan is now the way to catch it.

## SEC-GAP-031 — Import-template example rows carried a real supplier's contact details *(Fixed v2.9.127, current tree only; history and related items open)*
**Found:** while following up `SEC-GAP-030`: a name the operator confirmed as a real supplier appeared in `TEMPLATES` in `index.html` (the CSV templates operators download from the Import Data tab), with a contact name, an e-mail, a phone number and a real-looking invoice/PO number and amounts. **Fixed (v2.9.127):** all five template example rows now use fictional values; the supplier name was also replaced in test fixtures, specs, `STACKD_CONTEXT.md` and the help copy in `triage.html`. No logic changed. **Not fixed, disclosed:** (1) the original values remain in git history (same class as `SEC-GAP-020`/`029`/`030`; the purge decision is the operator's); (2) `STACKD_CONTEXT.md` ("Key contacts") still lists eight real supplier company names with products and some commercial terms in a publicly served file; (3) `index.html` contains a hard-coded data-repair table keyed by real invoice numbers with real-looking stored figures (`calc_*`), and the `AI_SYSTEM_PROMPT` quotes one invoice's stored figures: functional, so not edited here; (4) `triage.html`/docs may still name other real suppliers the operator has not confirmed. **Detection:** `scripts/make-sanitised-export.js --names-from <backup>` plus the residual scan.

## QTE-GAP-017 — A typed low-margin reason is a speed bump, not an approval *(Open, v2.9.128, `REQ-QTE-010`)*
Nothing stops a meaningless 10-character reason. Per-user permission and approval is `REQ-RBAC-001` (v3.0).

## QTE-GAP-018 — No margin gate at Purchase Order conversion *(Open, v2.9.128)*
The v1 soft confirm at `qteToPoConvert()` was dropped from `REQ-QTE-010` (about 22 tests call it synchronously under a harness whose default `confirm` is "cancel"). A quote accepted before this version, or imported, can still convert with an unjustified line.

## QTE-GAP-019 — The margin floor is global *(Open, v2.9.128)*
One `AS.minMarginPct` for every supplier, product and buyer.

## QTE-GAP-020 — Legacy Sent/Accepted quotes are only checked at customer-document generation *(Open, v2.9.128)*
Untouched lines on an already Sent/Accepted quote are grandfathered at save (operator decision 2026-12-20). A Sheets pull changing `status`, a backup restore and an older cached copy of the app can also bring in an unjustified Sent/Accepted quote.

## QTE-GAP-021 — Justifying a legacy below-cost line logs no event *(Open, v2.9.128)*
The badge Justify path for `m < 0` writes only `belowCostReason` (it must not change `mkpSrc`, `markup` or `passThrough`); `below_cost_set` logs only when `mkpSrc === 'belowcost'`, so no event is written for that action.

**`QTE-GAP-009` partly superseded (v2.9.128):** the zero-margin check now also runs when saving as Sent/Accepted and requires a typed reason, not a tick. **`SEC-GAP-028` gains one more instance:** the badge's `qlJustify('{rid}')` handler interpolates `rid` unescaped like the other quote-line handlers.

## QTE-GAP-022 — `lowMarginReason` is free text with no erasure path *(Open, v2.9.128, security-gate)*
Same accepted risk class as `belowCostReason` (`SEC-GAP-022`): the reason persists in the quote's Cloud Data `lines` jsonb and, as `low_margin_justified`, in the local event log. The Justify dialog and `AI_SYSTEM_PROMPT` say not to enter personal data; nothing screens for it. The event log keeps the reason after the line is edited or the quote is deleted (existing `below_cost_set` behaviour); the only removal today is clearing all events. Same retention class as `CON-GAP-001`.

**`SEC-GAP-028` instance count:** the Justify button's `qlJustify('{rid}')` handler and `qg-{rid}` element id also interpolate `rid` unescaped (fix all quote-line sites together). **Hardening done:** `qteGuardBadgeHtml` now escapes the floor in its title attribute.

## RPT-GAP-005 — Item margin report: first-run data quality, restated history, no quote-stage view *(Open, disclosed, v2.9.129)*
The report uses the live catalogue cost (like the P&L), so correcting a catalogue cost restates every earlier invoice's margin; unlinked lines with their own unit cost show as "not in catalogue" rows and a large "no usable cost" figure is expected on first run. It is invoiced margin (not cash), per currency only (no FX history, `REQ-FX-002`), does not allocate invoice-level charges, tax or credit notes to items, and has no AI tool and no quote-stage (planned margin) view. The P&L still prefers a stored `calc_cogs` where present (`INV-GAP-013`); the report lists invoices where the two differ. The line-level CSV contains buyer names (sole-trader personal data); it also omits pass-through, charge, other and returned lines (they are summarised, not listed).

## CLOUD-GAP-004 — Cloud Data silently switches off 30 days after migration *(Open, HIGH; found 2026-12-23 in v2.9.127, reproduced by the operator's other session, re-confirmed by code reading on v2.9.128)*
**Where:** `cleanupExpiredMigrationArchive()` (`index.html`, line 8903 on the v2.9.128 branch), called on every app start (line 19154).
**What happens:** after 30 days it deletes each entity's `st_*_pre_migration` backup copy, which is intended, and **also deletes that entity's `st_*_cloud_migration_ts` completion marker**, which `saveLI()`/`saveCon()`/`saveOrd()`/`saveQte()`/`savePO()`/`saveInv()`/`saveShp()`/payments and every `refresh*FromSupabase()` use to decide whether the entity is Cloud-routed. The Supplier/Buyer branches are gated on bare `_sb`, so they keep saving to the cloud.
**Effect:** for every migrated entity except Supplier/Buyer, saves silently go to `localStorage` only with no warning, and the next refresh no longer treats the cloud as authoritative. Reproduced by running the function with 31-day-old markers (all 10 removed). The existing per-entity expiry tests assert the markers are removed, so they pass.
**Fix direction (not built):** delete only the `*_pre_migration` copies and keep the markers. Do not re-create lost markers until newer local records have been uploaded, or old cloud data can overwrite them. The existing tests must be rewritten to assert the markers survive.
**Related, found by reading, not reproduced:** restoring a JSON backup does not clear these markers, so stale cloud data could overwrite the restored records on the next reload (the `CLOUD-GAP-001` family).
**Status:** fixed in v2.9.132: `cleanupExpiredMigrationArchive()` now removes only the `*_pre_migration` copies and never a `st_*_cloud_migration_ts` marker; test `CLOUD-GAP-004`, mutation (also removing the marker) fails it. The related restore-does-not-clear-markers risk is still open. The operator has still stopped using Cloud Data.

## DASH-GAP-001 — Dashboard "Avg Margin" was an unweighted mean and disagreed with the assistant *(Fixed v2.9.130)*
The tile averaged each invoice's own margin percentage (a small invoice counted as much as a large one) over a tax-inclusive denominator, while `get_kpis` used net profit over tax-inclusive revenue and included demo records, so the two figures differed. Both now use `kpiMarginPct()`: Σ net profit ÷ Σ (grand total − tax), converted to the display currency; null when there is no revenue (tile shows a dash, `get_kpis` reports 0). Residual, disclosed: the margin still includes Draft and Pro-forma invoices (same set as the Net Profit tile) and uses product cost only, so it is not the Item margin report's figure. Related `AI-GAP-025` is partly fixed: Settled POs are no longer counted by `get_kpis`; still open: `get_kpis` adds `oth` to the PO balance and floors per PO whereas the dashboard does neither, and `get_kpis` `outstanding` counts only Sent/Partially Paid/Pro-forma while the dashboard counts every non-Paid, non-Cancelled invoice (including Draft).

## SEC-GAP-032 — The operator's personal e-mail and mobile number were hard-coded Settings fallbacks *(Fixed v2.9.132; history rewritten 2026-12-27)*
**Found:** 2026-12-24 by running `scripts/make-sanitised-export.js --names-from <backup>` against a fresh real backup and then searching every tracked file for each name, company, e-mail and phone in that backup (aggregate counts only). Only real hit: `rCfg()` pre-filled the Settings Email and Phone fields with the operator's personal Gmail address and mobile number when nothing was saved, so both shipped in the public `index.html`. **Fix:** both fallbacks are now blank (`AS.email||''`, `AS.phone||''`); nothing else read them. Suppliers, buyers and contacts in the backup do not appear anywhere in the tracked files (the remaining matches are the seeded `Ad-Hoc` buyer, the operator's own company name, and one public marketplace name). **History:** rewritten 2026-12-27 on every branch (e-mail and phone replaced, author/committer e-mail mapped to a noreply address). GitHub's read-only `refs/pull/*` still hold the old values in 15 commits until GitHub Support purges them (request pending); forks, earlier clones and archive copies are untouched. **Not fixed:** `STACKD_CONTEXT.md` still lists real supplier company names (already disclosed under `SEC-GAP-031`). Self-reviewed only.

## SHIP-GAP-005 — Shipment records have no freight-cost field; the breakdown is invoiced margin only *(Open, v2.9.133)*
The Shipment breakdown adds up the cost saved on linked invoices. Ocean freight, forwarder charges and customs paid appear only if they were billed on an invoice (for example a pass-through freight invoice). There is no supplier or forwarder bill linked, so the figure is not a landed-cost audit and not cash. Fixing it properly means a freight-cost field (or linked forwarder bills) on the Shipment, which is a Cloud Data schema change and needs a REQ/SPEC. Deferred on purpose until there are about five shipments to design it against.

## SHIP-GAP-006 — An invoice linked to two shipments is counted in both *(Open, disclosed, v2.9.133)*
The breakdown flags such an invoice and prints a banner, but the shipment totals include it in each shipment. There is no split of an invoice across shipments.

## AI-GAP-033 — The assistant cannot give shipment or line-level margin *(Shipment part fixed v2.9.134; line-level part open)*
**Update v2.9.134:** the shipment part is fixed by the read tool `get_shipment_financials` (same calculation as the Shipment breakdown, invoiced margin only). Still open: per-line cost, margin and markup via `get_invoice_lines`. Original entry follows.

`get_invoice_lines` (by invoice or shipment reference) returns description, quantity, unit price, supplier and line type, but no unit cost, margin or markup, and `get_shipments` returns no financials. The prompt says so. A fix would add cost, margin and markup to `get_invoice_lines` (reusing the Item margin calculation) and a per-shipment total to `get_shipments`, with their exact-key-set tests; it sends cost data to the model on request, the same disclosure as invoices.

### DLG-GAP-001 — Second-tab guard covers one browser profile only *(Open, disclosed, v2.9.135)*
The guard compares localStorage within one browser profile. Two browsers, profiles or devices have separate storage and are not seen; the stale-data risk between them is unchanged. It also treats ANY change to a data key by another tab as foreign, so it is conservative by design; the cost is a Reload and the loss of unsaved typing in the stale tab. The stale tab cannot export either until reloaded. The backup timestamp records that an export was triggered, not that the browser saved the file. `sv()` callers do not check a blocked write (it returns silently after showing the blocking message).
