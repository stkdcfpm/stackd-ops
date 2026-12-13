# Stackd — v3.0.0 Architect Handoff (refreshed)

**Purpose:** everything an external data/solution architect needs to scope the v3.0.0 rebuild — the stated target being a Supabase backend, real multi-tenancy, MFA, RBAC, a server-side API proxy and referral mechanics. This is a handoff for scoping and technical design, not a finished spec. Several open questions below are genuine forks that need an architect's judgment or a business decision.

**Refreshed:** 13 December 2026 (previous version: 23 August 2026, written against v2.9.57 / 521 tests, now superseded).
**Code state described:** v2.9.126, 1,460/1,460 tests passing. `main` is at v2.9.125; v2.9.126 (FX hardening) is on an open pull request at the time of writing.

> **How facts are labelled.** Code-level facts were checked directly against the repository on the refresh date. Facts about the business (section 1) and about live data volumes (section 7) are *last-known or not known*, and are marked. Anything marked **[OPERATOR TO CONFIRM]** is something this document cannot know.

> **Sharing note.** Sections wrapped in `SCRUB` comments contain commercial strategy. They are removed by `scripts/make-sanitised-export.js` unless you pass `--keep-strategy`. Share them only under an NDA.

---

## 0. What changed since the August version

| Area | August 2026 (v2.9.57) | Now (v2.9.126) |
|---|---|---|
| Tests | 521 | 1,460 |
| `index.html` | ~850 KB | ~1.3 MB, 19,095 lines, ~700 top-level functions |
| Supabase | Suppliers and Buyers only | All entity types are Cloud-capable, migrated **per entity** by the operator (see section 3) |
| Migrations | 1 file | 11 numbered files (`0001`–`0011`; two files share the number `0007`) |
| AI assistant | chat plus create-record actions | adds read tools, injection hardening, PDF/image supplier-quote import, an offline eval harness (`tests/evals/`) |
| Quoting | basic quote engine | per-line markup/insurance overrides, freight treatment, catalogue-linked lines, customer-facing quote document |
| FX | single unvalidated feed | validated multi-source fetch, BBD derived from the 2.00 peg, 10% jump confirm |
| Outbound integrations | Sheets sync only | adds an outbound webhook (Make.com), see section 2 |

---

## 1. The business, in brief *(last-known, not re-verified)*

<!-- SCRUB:BEGIN strategy -->
- **Product:** Stackd — a trade operations platform for sole traders to mid-size firms managing international trade (sourcing, quoting, purchase orders, invoicing, shipment tracking).
- **Founding client / proof of concept:** FPM International Ltd, a UK trade intermediary sourcing from Chinese manufacturers and supplying Caribbean markets (primarily Barbados).
- **ICP:** UK-based sole traders to micro-firms sourcing from Asia, selling into the Caribbean and West Africa, expanding toward UK–Nigeria, UK–Ghana and UK–India corridors.
- **Wedge feature:** live shipment visibility without a human chasing it. Everything else is retention.
- **Design principle:** "Automation First" — a feature is judged on whether it removes manual work or only moves it.
- **Pricing tiers defined** (business-side, **not enforced anywhere in the code**):

| Tier | Price | Users | Key threshold |
|---|---|---|---|
| Starter | £49/mo | 1 | Up to 5 active shipments |
| Growth | £149/mo | Up to 3 | Unlimited shipments + API tracking |
| Scale | £399/mo | Up to 10 | Supplier portal + MTD |
| Enterprise | Custom | Unlimited | Not shown on the pricing page |

This table is the clearest signal of what "multi-tenancy" must mean: **other trade operators become paying tenants of one shared product**, each with isolated data, seat limits and feature gates by tier — not just FPM's own team using the tool.
<!-- SCRUB:END strategy -->

---

## 2. Current technical state

**The application is one static file with an optional backend.**

```
index.html                    — the whole app: HTML + CSS + JS, no build step, no framework
triage.html                   — standalone enquiry-triage tool; exports a CSV whose header contract is duplicated by hand
tests/run.js                  — 1,460 tests in a Node VM sandbox against index.html (mock DOM)
tests/fixtures.js             — shared fixtures (synthetic data)
tests/evals/                  — offline AI-assistant eval harness (needs an API key, not part of the suite)
apps-script/Code.gs           — Google Apps Script webhook handler (Sheets sync); secrets read from script properties
cloudflare-worker/worker.js   — CORS proxy in front of the Apps Script endpoint
vendor/supabase-js-v2.min.js  — vendored Supabase client (same-origin, no CDN)
supabase/migrations/          — 0001–0011 (the only server-side schema)
scripts/                      — check-req-citations.js (doc tooling), make-sanitised-export.js (this handoff)
```

- **Hosting:** static GitHub Pages on a custom domain. **The whole repository is publicly readable**, which is why a hard rule exists that no live data, backups or PII are committed (SEC-GAP-020).
- **Data model:** `localStorage`, per browser, per device. `DB` holds `sup, li, inv, po, payments, sh, qt, con, events, buy, ord, supPayments`. Credit notes live inside `DB.inv` (`type`); RFQ responses are nested at `DB.ord[].lines[].rfqResponses[]`. Local-only regardless of Cloud Data: `liPending` (catalogue promotion queue), `events` (activity log), and all settings (`AS`, `QR` rates, `SS` incl. webhook rules).
- **No single entity declaration:** adding an entity means editing about seven places by hand (`K`, `DB`, `EI`, `saveAll`, view routing, export snapshot, import list).
- **Auth:** a client-side password overlay hides the app shell. It is a UX gate, not a security boundary (SEC-GAP-004 class). Cloud Data adds a separate Supabase sign-in, only when configured. No per-user accounts, roles or MFA anywhere.
- **Test suite as behaviour spec:** `tests/run.js` is the closest thing to an executable specification. Written against globals and mock DOM, many tests assert exact HTML, so they will not survive a UI rewrite. The logic tests (calculators, status rules, mappings) are the reusable part.

### Integrations and data flows

| Integration | Direction | Data | Where config lives |
|---|---|---|---|
| Supabase (Cloud Data) | browser to Supabase | all migrated entities | per-device settings, per-entity completion markers in `localStorage` |
| Google Sheets sync | browser to Cloudflare Worker to Apps Script to Sheet | entities incl. contact PII | sync URL in settings; sheet id and token in Apps Script properties |
| Outbound webhook | browser to operator-chosen URL (a no-code automation, then email) | buyer name/email plus a rendered invoice **including bank details** | `SS.webhookRules`, per device |
| Anthropic API | browser directly to the API | chat and tool results, supplier-quote files | API key pasted by the operator, stored in `localStorage` on each device (SEC-GAP-003) |
| FX rates | browser to public rate feeds | none sent | fetched on demand; stored in `QR` |

### Core domain logic worth extracting first

These are the parts a v3 build should reproduce exactly, and the best candidates for pure, tested modules: the quote engine (`cQteLine`, `cQte`, markup/insurance/freight/overhead resolution), invoice maths (`cInv`, `iCalc`, tax, credits, balance), profit rules (COGS basis, applied credit notes), currency conversion (`toGBP`, FX fetch), status machines, and the Cloud Data row mappers. A large share of the project's historical defects sit at the seams between these and the UI.

---

## 3. Supabase today — real prior art, not a template

Cloud Data (REQ/SPEC-CLOUD-001 to 008) connects each entity type to one shared Supabase project. The operator migrates each entity separately from Settings → Cloud Data, behind a mandatory backup, with automatic foreign-key remapping across entities and a 30-day local rollback archive.

**What it proves**
- The app can run against Supabase under its CSP with a vendored client.
- A backup-gated, per-entity, reversible migration path works, including outward reference remapping between entities.
- A soft-delete convention (`deleted_at`, no delete policy) exists and could carry forward.

**What it does not answer**
- **No tenancy.** Every migration uses the same policy shape: any authenticated user may read, insert and update. A search of all migrations finds no tenant or organisation column. All signed-in users see all data (SEC-GAP-023: the isolation also depends on a dashboard setting this code cannot verify).
- **Soft-delete is not enforced by RLS**, and there is no GDPR erasure path (SEC-GAP-022).
- **Dual-mode complexity.** Local-only and Cloud modes coexist, so each entity carries a completion marker, a refresh guard, and per-site "is this id a Supabase UUID or a local id?" checks. This produced a recurring defect class (documented in the repo's `CLAUDE.md` as "self-marking test contamination", recurring four times, plus several unguarded-write sites found only in review). It is the strongest evidence for decision 6 in section 4: **keep or drop local-only mode.**
- Some columns are opaque `jsonb` (order lines and RFQ responses; quote lines; shipment trade documents), so nested ids are never relationally enforced.

---

## 4. Decisions only the architect (or the business) can make

1. **Tenant isolation model.** Schema or database per tenant, versus shared schema with `tenant_id` and RLS that actually checks it. This shapes everything else; decide it first.
2. **Auth model and MFA.** Are users global across tenants (one person advising two operators) or per tenant? Which MFA method fits non-technical sole traders?
3. **RBAC roles.** None exist. Owner, operator, viewer, accountant, platform admin?
4. **Server-side proxy scope.** At minimum, take the Anthropic key out of the browser (SEC-GAP-003). Does the assistant's whole tool loop move server-side? Does Sheets sync still exist for tenants?
5. **Referral mechanics.** Appears nowhere in code, gap register or tracker. Pure business definition needed.
6. **Keep or drop local-only mode.** Dropping it deletes a large amount of fragile code but removes offline use and the zero-setup first run. Product decision with technical consequences either way.
7. **Build, hosting and the public repo.** A bundler and CI deploy replace "no build step". Build output and source maps are public unless the source repo goes private with a separate public deploy. Decide the split.
8. **Documents.** Invoices/quotes/POs are HTML strings printed by the browser, tuned against real PDFs. Port as-is, or server-side PDF? Tied to file storage: a link field first, private Supabase Storage later, never base64 in `localStorage`.
9. **React (or other UI framework) — and whether at all.** No React spec exists. First decide what business problem it solves; modularising the existing code may cost far less. If it proceeds, extract the section 2 business logic into pure tested modules first.
10. **Multi-currency.** Only USD, GBP, RMB and BBD are converted. EUR, NGN and GHS fall through to 1:1 (PROC-GAP-002/003). This must be solved before the Nigeria/Ghana corridors.
11. **Migration of FPM's own data.** About 290 records, currently not migrated to Cloud Data on the operator's main device (section 7). Trivial volume, but it is the proof case for tenant onboarding.
12. **Hosting, budget, compliance runway.** ICO registration is required before the first external client; Terms and Privacy Policy are backlogged until before v3.0 launch. A multi-tenant service has materially higher compliance stakes than today's single-operator tool.

---

## 5. Known gaps most relevant to v3.0

Full register: `docs/known-gaps.md`. The ones that shape scope:

| ID | Gap | Why it matters for v3.0 |
|---|---|---|
| R-001 | Data lives only in the operator's browser (local mode) | Core reason a backend is needed |
| SEC-GAP-003 | Anthropic key in browser `localStorage` | Server-side proxy |
| SEC-GAP-004 | Invoice locking and the app password are client-side UX controls | Needs server enforcement |
| SEC-GAP-011 | Sheets sync has no conflict resolution ("Sheets wins") | Multi-user concurrent editing needs real conflict handling |
| SEC-GAP-022 / 023 | No GDPR erasure path; soft-delete not enforced by RLS; single shared role | The tenancy and RLS redesign |
| SEC-GAP-025 | Outbound webhook sends buyer data and bank details to a third-party chain | Processor agreements and a proper outbound-integration design |
| SEC-GAP-028 | Unescaped ids interpolated into inline event handlers | Disappears with a component framework, otherwise needs a sweep |
| INV-GAP-005 | A webhook can fire for an approval that failed to persist | Needs transactional server-side side effects |
| INV-GAP-013 | Stored `calc_*` figures dropped on re-save; reports mix stored and live | One calculation source of truth |
| PROC-GAP-002 / 003 | Unsupported currencies convert 1:1 | Real multi-currency |
| BUY-GAP-001 / MTD-GAP-001 | Held or deferred features waiting for a real backend (Buyer sync, input VAT) | Concrete backlog the migration unblocks |
| SEC-GAP-020 | The public repo once exposed live data (resolved, history rewritten) | Why the architect must never be sent or commit live data, including schema dumps with rows |

---

## 6. Where to find more depth

Read these in this order.

1. `docs/architecture-data-model-v1.md` — entity map, ER diagram, cross-cutting systems. **Written at v2.9.71: structurally right, but predates the later entity migrations.**
2. `docs/architecture-call-graph-2026-12-10.md` — static call graph at v2.9.122 (hubs, communities, limits).
3. `supabase/migrations/` — the actual server schema. Read `0001` for the policy and soft-delete pattern, then `0006` (invoices) and `0004` (quotes) for the denormalisation style.
4. `docs/SPEC-CLOUD-001-v4.md` to `SPEC-CLOUD-008-v1.md` — how each entity was migrated, including the reference-remapping rules.
5. `docs/known-gaps.md`, `docs/requirements-tracker.md` — the gap register and every feature's review history.
6. `docs/user-guide.md` — operator-facing behaviour, the fastest way to learn the domain.
7. `CLAUDE.md` — dense, authoritative notes on non-obvious invariants and past bug classes. Treat as a list of traps.
8. `docs/dr-procedure.md` — current backup/restore baseline.
9. `docs/PLAN-NEXT-STEPS-2026-12.md` — the operator's own scoping of FX, mobile, document storage and the React question.

---

## 7. To complete before sending **[OPERATOR]**

This document cannot supply these. An architect will ask for all of them.

- [x] Record counts on the live system (read from the app on 13 Dec 2026, FPM's one live dataset, about 290 records in total; the 175 events are a local-only activity log):

| Entity | Count | Entity | Count |
|---|---|---|---|
| Suppliers | 20 | Quotes | 3 |
| Line items | 36 | Contacts | 6 |
| Invoices | 11 | Buyers | 2 |
| Purchase orders | 18 | Order requests | 7 |
| Payments | 9 | Supplier payments | 0 |
| Shipments | 2 | Activity events | 175 |

  Implication: migrating FPM's own data is trivial; scope the tenant model, auth and proxy, not data volume.
- [ ] Number of devices and users, and expected tenants in year one.
- [x] Cloud-migrated entities, read from the operator's main device on 13 Dec 2026: **none of the real entities.** Only the Supplier Payments marker is set, and that table is empty (the app marks an empty entity itself on load). So FPM's roughly 290 records exist only in one browser's `localStorage` plus manual JSON backups. Markers are per device: **[OPERATOR TO CONFIRM]** no other device was used to migrate.
- [ ] Budget range, target dates, and who makes the final decision.
- [ ] The deliverable you want (design only, estimate, or build), and whether "no build step, single file" is a constraint or negotiable.
- [ ] Your answers to decisions 5, 6, 7 and 10 above, or an explicit "architect to recommend".
- [ ] An NDA in place, and a decision on whether the `SCRUB`-marked strategy sections are included.
- [ ] Access method: a sanitised private export (see `scripts/make-sanitised-export.js`), never the live public repo's history, never a data export.

---

*Prepared by Claude Code against `stkdcfpm/stackd-ops` at v2.9.126. Code-level facts were checked against source on the refresh date; section 1 and section 7 are business facts that were not and cannot be verified from the repository.*
