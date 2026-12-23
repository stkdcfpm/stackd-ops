# REQ-FX-003: Shared FX rate history on Cloud Data (v3.0)

**Status:** v1 STUB, operator-requested 2026-12-22 as the v3.0 follow-on to `REQ-FX-002` decision F1. Not for gating until the v3.0 architecture and `REQ-FX-002` exist.
**Why it exists:** `REQ-FX-002` keeps the dated rate snapshots in local storage, so two devices can hold different histories (`DATA-GAP-003` class) and a lost browser loses the history. Once Cloud Data is the system of record, the history should be shared and durable.

## Requirements (to be refined)
1. A Supabase table for dated rate snapshots (date, kind, source, rates jsonb, created_at), additive-only migration, reviewed by `schema-migration-reviewer`; same RLS posture as the other Cloud Data tables (`SEC-GAP-023`).
2. A per-entity migration button and completion marker (same independence rule as every other Cloud Data entity), with the local-store entries merged by date, never duplicated; where two devices disagree on a date, the earlier `fetched` entry wins and the conflict is listed, not silently resolved.
3. `refreshFxFromSupabase()` obeying the existing refuse-to-overwrite-local-data guard, wired into `initCloudDataLayer()` with the known test-harness retrofit (marker contamination).
4. A scheduled server-side snapshot (for example a Supabase scheduled function) so the history no longer depends on someone opening the app, which is the true form of the operator's "poll weekly" ask. Needs its own source, key and failure-alert decisions.
5. No existing conversion changes by being shared; consumers opt in per REQ as in `REQ-FX-002` REQ-FX2-006.

## Open questions
Retention length; who may edit history (`REQ-RBAC-001`); whether the scheduled job writes with a service role (new secret handling, security-gate required).
