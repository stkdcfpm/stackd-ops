# PLAN: Operations Q&A agent as "v2" of the in-app AI assistant

**Status:** v1 — PLANNING DRAFT, no code written, nothing applied to the operator's Anthropic organisation. Not a REQ/SPEC: it exists to decide *whether and how* before the normal REQ → SPEC → gate cycle starts.
**Input reviewed:** the operator-supplied `operations-q-and-a-assistant` quickstart bundle (a Claude Platform **Managed Agent** definition for the `ant` CLI: system prompt, model `claude-opus-5-5` at effort `low`, two MCP servers — Supabase and GitHub — the built-in agent toolset on `auto`, and the `pdf` and `xlsx` skills). Its lock file holds a real agent id; it must not be committed to this public repo. API facts below come from the Managed Agents documentation bundled with the Claude API skill (read 2026-12-04); anything not in it is marked **unverified**.

## 1. What the bundle is, and what it is not
A server-hosted agent: Anthropic runs the loop and a per-session sandbox container (bash, files, web, skills). The browser app would create **sessions** against it and stream events. It is not a prompt you paste into the existing assistant, and it is not free: sessions bill runtime on top of tokens and **session history is kept until you delete it**; Managed Agents is not eligible for zero-data-retention (per the bundled docs).

## 2. Blunt assessment (read before the design)
1. **The agent as written is the wrong shape for this app.** Its Supabase MCP connection can read **and write** the production database with a management-level token, bypassing everything the app enforces (invoice locking, validation, id formats, the local event log, `Order Request` nested-id rules). "Ask before writing" is a prompt and a permission setting, not a control. Its GitHub MCP is `auto` and is irrelevant to operators (the repo is public and the AI already has the app's own documentation in its prompt).
2. **A browser-held API key turns a spend risk into a data risk.** Today `SEC-GAP-003` (key in `localStorage`) means a stolen key costs money. If a Supabase credential sits in an Anthropic **vault**, anyone holding the key can start a session that *attaches that vault* and tell the agent to dump the database. Do not combine them.
3. **The app is local-first.** Data not migrated to Cloud Data exists only in the operator's browser; a server-side agent connected to Supabase cannot see it, and would answer from a partial, possibly stale picture. The existing v1 reads the live `DB` in the page.
4. **Overlap and priority.** Most of what the operator tried (`list items from SHP-002`) failed because v1 lacks read tools (`AI-GAP-022`), not because it lacks an agent. A managed agent is justified only for what v1 genuinely cannot do: (a) long research with live web verification of regulations and tariffs, (b) reading `.xlsx` (`AI-GAP-014`) and large PDFs in a sandbox. Cost also rises: v1 uses a small model; this agent specifies Opus 5.5.
5. **Process drift flag.** The PDF/image import is still unproven on real quotes and `SEC-GAP-025`'s Gmail leg is open. This plan should not displace either.

## 3. Options
| | A. Managed agent as supplied | B. Managed agent, hardened (recommended if v2 proceeds) | C. "v2 knowledge mode" on the Messages API (no sandbox) |
|---|---|---|---|
| Data access | Supabase MCP read/write | **Custom client-side read tools** executed in the page against `DB` (AI-GAP-022 guardrails); no DB credential anywhere in Anthropic | Same custom tools via the existing tool loop |
| Writes | MCP | None from the agent; proposals go through the existing `handleAIAction()` confirm UI | Same |
| Web | auto | `web_search`/`web_fetch` on, restricted to named official sources (allow-list) | Server `web_search`/`web_fetch` tools |
| Files | pdf + xlsx skills in sandbox | Same, files uploaded per session | PDF/image blocks (as shipped in v2.9.112); **no xlsx** |
| Hosting/secrets | Key in browser | **Thin proxy** holds the key (see §5) | Key in browser (as today) |
| Cost / state | session runtime + retained history | same | tokens only, no stored sessions |
Recommendation: decide the **need** first (§7). If the need is knowledge questions plus data lookups, **C** is enough and ships with far less risk. Choose **B** only if `.xlsx` or long research is a real, recurring need.

## 4. Target design (option B)
- **UI:** a mode switch inside the existing AI panel ("Assistant" = v1, "Ops Agent" = v2). v1 stays default and is the fallback on any v2 failure (strangler pattern, no big-bang replacement).
- **Session lifecycle:** one session per conversation; the app stores only the session id; sessions are **deleted** when the conversation is closed or after a retention window (retention is the operator's data-protection decision, `AI-GAP-016`).
- **Tool bridge:** the agent calls app-defined **custom tools** (`get_shipments`, `get_quotes`, …); the session emits `agent.custom_tool_use`, the page runs the existing read functions, and returns `user.custom_tool_result`. Field whitelists, row caps and "N more not shown" per `AI-GAP-022`. Tool results are wrapped as untrusted data.
- **Approvals:** any permission prompt (`tool_confirmation`) is rendered in the app; nothing runs on `auto` that can read private data or reach the network unless its target is allow-listed.
- **Files:** upload through the Files API, mount into the session; the agent cites sheet/cell/page. Extracted values still go through the existing review-before-apply flows (never auto-written).
- **Cost control:** per-session dollar `budget`, effort tuned per route, and a visible spend note.
- **Observability:** session id shown in the UI for Console tracing; no transcripts stored in `localStorage`.

## 5. Non-negotiable security conditions
1. The Anthropic API key **must not be usable to attach a data credential**. Either (a) no vault at all (option B has none), or (b) calls go through a small proxy (an existing Supabase Edge Function would do) that holds the key, pins the agent id/version and session settings, and exposes only "create session / send / stream / delete". A workspace-scoped key limits blast radius but does not remove the need.
2. **Read-only.** The agent never gets a write path. Changes are proposed as structured actions the operator confirms in the app.
3. **Prompt injection:** web pages, uploaded files and stored notes are untrusted. Private data + untrusted content + outbound web is the dangerous combination: restrict web domains, keep contact/bank fields out of tool results, and test with an injection fixture before release.
4. **GDPR:** a new processor flow with retained session history and no ZDR; update the AI panel text, `docs/user-guide.md` and the processor record; settle `AI-GAP-016` first.
5. **Never commit** the bundle's lock file, agent ids, vault ids or any credential (public repo).

## 6. Phases (each ends at a gate; no calendar estimates)
0. **Decide the need** (operator, §7) and run a short **spike** with the operator's own org: confirm browser-side access works (CORS/streaming for sessions is **unverified**), measure real cost per question and per file, confirm session deletion and retention behaviour. Throwaway code, nothing merged.
1. **REQ + SPEC** for the chosen option (requirements-gate, spec-gate, security-gate on the design, `schema-migration-reviewer` only if a stored field is added).
2. **Proxy** (only for option B) — separate small deliverable, security-gated.
3. **Read-tool bridge** — builds `AI-GAP-022` for the entities v2 needs; this part also improves v1.
4. **v2 panel + session lifecycle** behind a toggle; v1 fallback.
5. **Files/xlsx** — only if the spike shows value.
6. **Writes via agent: not planned.** Revisit only with a separate REQ.

## 7. Decisions needed from the operator
1. Which real, recurring questions can v1 not answer today? (If the answer is "look up my own data", build `AI-GAP-022` read tools first; no agent needed.)
2. Is `.xlsx` or long live-web research a recurring need? (That is the case for a sandbox agent.)
3. Accept a proxy (and who maintains it), or stay with option C?
4. Retention: how long may v2 session history live, and is no-ZDR acceptable for supplier/buyer data?
5. Budget ceiling per month and per session.
6. Authorise a spike in your Anthropic organisation (I will not run `ant apply` or use your key without an explicit go).

## 8. Disclosed unknowns
Browser access (CORS/streaming) to the sessions API; real per-session cost; whether the `xlsx` skill meets the accuracy bar on the operator's sheets; the default retention period for standard API traffic (`AI-GAP-016`); behaviour of vault-free sessions with custom tools at the operator's scale. All to be settled in the spike, not assumed.
