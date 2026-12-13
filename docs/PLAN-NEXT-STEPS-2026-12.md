# Next-steps scoping — FX hardening, Pixel, document storage, React decisions

Date: 2026-12-12. Status: scoping notes, not a REQ. Self-reviewed only. No operator data in this file.
Not verified from the build sandbox: any live API call (the sandbox network blocked `api.frankfurter.dev` and `data.jsdelivr.com`). Every API claim below must be checked once in a real browser.

---

## 1. FX hardening (scope: small, one version, one REQ-lite)

### What is wrong today (`fetchLiveRates()`, `index.html` ~17939)
1. Source is `cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/...` — an unpinned `latest` tag on a community package (`SEC-GAP-024`). A bad publish changes your quote prices.
2. No sanity check. Any truthy number is accepted: `if (r.usd) QR.fxGBPUSD = ...`. A rate of 0.0001 or 9000 would be saved and used on the next quote.
3. No fallback. One failure = a toast, nothing else.
4. Source and rate date are not stored. Only `st_qr_ts` (fetch time) is, so you cannot tell later which rate a quote used or where it came from.
5. `toGBP()` returns the amount unchanged for any currency it does not know (EUR, NGN, GHS): a silent 1:1 (`PROC-GAP-002/003`). Out of scope here except for the warning below.
6. Zero tests on `fetchLiveRates()`.

### Proposed change
- **Source chain:** primary = Frankfurter (ECB reference rates, `api.frankfurter.dev`); fallback = the existing currency-api package. **Correction (2026-12-13): do NOT pin it** — the package publishes a new version every day (the version is the data date), so a pin freezes the rates. It stays on `@latest`, protected by validation. CSP is `connect-src https:` so no CSP change is needed.
- **BBD:** the Barbados dollar is pegged at 2.00 BBD per USD (since 1975). Derive `fxGBPBBD = fxGBPUSD × 2` instead of depending on any feed to list BBD. ECB data does not carry BBD.
- **Sanity band:** reject a fetched rate that is not a finite number > 0, or that differs from the currently stored rate by more than 10% (the operator is asked to confirm in that case; never auto-applied). Apply all three rates or none — no half-updates.
- **Provenance:** store `st_qr_src` (`{source, rateDate, fetchedAt}`) and show it in the existing FX status line ("ECB via Frankfurter, 2026-12-11"). The quote editor's existing stale-rate warning is unchanged.
- **Out of scope:** per-invoice historic rates (`MTD-GAP-002`), EUR/NGN/GHS conversion (separate REQ), a server-side proxy.

### Tests (mock `fetch`)
success; primary fails then fallback succeeds; both fail; non-JSON; missing currency; zero/negative/NaN; >10% jump (refuse, then confirm path); BBD derived; nothing is written to `QR` on any failed path (snapshot before/after); `st_qr_src` written only on success. Mutation: remove the band check, remove the all-or-nothing guard, point back to `@latest`.

### Open questions to settle before building
- Does Frankfurter send CORS headers to `app.getstackdops.com`? (Test in the browser console once.)
- Which exact package version to pin, and who re-checks it (pinning trades a bad-publish risk for staleness; the package is only the fallback).
- Is the 10% band right for GBP/CNY? (CNY rarely moves 10% between two manual fetches; wrong band = nuisance prompts.)

Effort: about half a day including tests. Risk: low (one function, one status line). Release steps per CLAUDE.md still apply (version strings, changelog, `AI_SYSTEM_PROMPT`, user guide).

---

## 2. Pixel (phone) — plan and what will not work

Prerequisite (yours, on the laptop): Settings → Cloud Data, confirm every entity shows migrated. Take a JSON backup first.

### Facts from the code
- The app has a viewport meta tag but only 8 `@media` queries. It was built desktop-first; assume cramped tables and modals on a phone. **Unverified** until you open it on the Pixel.
- No web app manifest and no service worker: it will not install as an app or work offline. "Add to home screen" gives a shortcut only.
- It sits behind a client-side password gate.

### Steps
1. Open `app.getstackdops.com` in Chrome on the Pixel and log in.
2. Settings → Cloud Data: enter the same project URL and key, sign in with the same Supabase user.
3. Run each entity's refresh (do **not** click any "Migrate" button on the phone — migration is a one-time action done on the laptop).
4. Re-enter the per-device settings (they are not synced): company address, bank details, terms, price basis, Branding, FX rates, and an Anthropic key if you want the assistant (use a spend-capped key, per your earlier decision).
5. Check the first reload for the **tombstone issue**: deleted Order Requests may reappear (`st_ord_dismissed` is per device). If so, delete them again on the phone, or leave Orders alone there.

### Do not do on the phone
- No new-entity migration, no backup restore (`CLOUD-GAP-001`: restore silently disconnects Cloud Data), no Sheets Push All (`CLOUD-GAP-002`).
- Treat it as read-and-light-edit. Invoice PDFs from the phone only look right after step 4.

### Honest limits
- If it is unusable on a 6-inch screen, the fix is a responsive pass, which collides with the reskin/React question (section 4). Chrome Remote Desktop remains the zero-cost fallback.
- Cloud Data's RLS is single-shared-role (`SEC-GAP-023`): a phone that is lost while signed in is a full-data exposure. Set a screen lock; sign out when done.

---

## 3. Document storage (invoices, POs, quotes, shipments)

### Decide first: what is the pain?
- **Finding the file** (supplier proforma, bill of lading, signed approval) → a **link field** is enough.
- **Keeping the file with the record for audit** → real storage.

### Options
| Option | Cost | Fits | Main risk |
|---|---|---|---|
| A. Link field (`documents[]` of `{name, url, kind}`), files stay in Drive | ~1–2 days | local and Cloud modes | links rot; permissions live in Drive |
| B. Supabase Storage private bucket + metadata array per record | ~1–2 weeks | Cloud-migrated entities only | public-repo + shared-role RLS; GDPR retention/erasure (`SEC-GAP-022`); files outside the JSON backup |
| C. base64 in localStorage | — | — | **No.** 5 MB cliff (`BACKUP-GAP-002`) |

### Recommendation
Ship **A** first on Shipment (already has a trade-document checklist, `SHIP-GAP-004`), then Invoice/PO/Quote by copying the same shape. Decide on B only after A has been used for a month and you can name documents that links did not solve.

### If B is chosen later (design constraints)
- Private bucket, signed URLs with short expiry, never public URLs.
- Per-file metadata `{id, name, mime, size, storagePath, uploadedAt, kind}` in a nullable `documents` jsonb column (same pattern as `trade_docs`).
- Allow-list of types (PDF/PNG/JPG), hard size cap, and a retention/erasure rule written down before launch.
- A separate file-backup story; a JSON backup does not contain the files.
- Extends the existing PDF/image supplier-quote import: the uploaded file could be the same one that is parsed.
- Needs its own REQ → SPEC → gates; touches the data-flow disclosures (GDPR) and `schema-migration-reviewer`.

---

## 4. React: ten decisions to make before any code

There is no React spec in the repo. These are the decisions it would need. **Decision 1 comes first and may end the project.**

1. **Why?** Name the business problem React solves that the current app does not (speed of change, hiring, mobile, testability, UI quality). If the answer is mainly "the file is hard to work in", modularising the existing code (no framework) may cost a fifth as much.
2. **Rewrite, strangler, or no migration.** The app is ~19,000 lines, ~700 top-level functions, global mutable state (`DB`, `EI`, `cIL`/`cPL`/`cQL`, `QR`, `SS`). Screen-by-screen strangling is hard with one global state object. Recommendation: do not start a rewrite without decision 3.
3. **Extract the business logic first.** Calculators (`cQte`, `cInv`, `iCalc`), status rules, Cloud Data mapping and migrations into pure, tested modules with no DOM. This pays off with or without React, and is the only de-risked first step.
4. **Test strategy.** The 1453 tests run in a Node VM against globals and mock DOM, many asserting exact HTML. They will not survive a UI rewrite. Decide: re-point logic tests at the extracted modules (keep), rebuild UI tests with a component test tool (new).
5. **State management.** A store (Zustand or Redux Toolkit) replacing the globals, with Cloud Data as a synced layer. Decide the source of truth: Supabase tables vs local cache.
6. **Backend and local mode.** Keep "works with localStorage only" or go Supabase-only? Per-entity migration, completion markers and refresh guards exist because both modes coexist. Dropping local mode would delete a large amount of fragile code — but it is a product decision (offline use, first-time setup).
7. **Auth and security.** Replace the client-side password gate with Supabase Auth, and RLS per user/role instead of one shared role (`SEC-GAP-023`). Decide whether the Anthropic key stays in the browser or moves behind an edge function.
8. **Build, hosting and the public repo.** A bundler (Vite) and a CI deploy replace "no build step, GitHub Pages". Build output and source maps are public; decide the repo split (private source, public deploy) given the public-repo policy.
9. **Documents and print.** Invoice/quote/PO documents are HTML strings printed by the browser, tuned against real PDFs. Decide: port as-is, or server-side PDF. Tie this to the document-storage decision (section 3).
10. **Sequencing and budget.** Lock the v3 data model and backend (the architect handoff), extract logic (decision 3), then UI. Set a time and money cap and a stop rule ("if logic extraction is not done in N weeks, stop"). Without one, this becomes the multi-month "interesting problem" that displaces FPM deals.

### Dependencies (summary)
React + router + form library (large modal forms), state store, Supabase client (already vendored v2), Vite and a CI workflow, a component test tool, Supabase Auth, optionally an edge function for AI calls, a hand-synced `triage.html` import contract that must stay in step with `TEMPLATES.ord`.

### Recommended order of work
1. Release the `INV-GAP-012` fix (version bump, changelog, PR).
2. FX hardening (section 1).
3. Pixel setup and a real phone usability check (section 2) — its result informs the reskin/React case.
4. Link-field documents on Shipment (section 3, option A).
5. Revisit React only after the phone check and a written answer to decision 1.
