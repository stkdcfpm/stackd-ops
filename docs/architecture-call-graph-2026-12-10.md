# Static call-graph of `index.html` (architect handoff supplement)

**Generated:** 2026-12-10 against `main` @ `5199d91` (v2.9.122). Supplements `docs/v3-architect-handoff.md`, which describes the v2.9.57 state.

**Purpose:** give the v3.0 architect an objective map of how the single-file app is wired, to inform where module/service boundaries could go. It is a structural map only. It does not recommend a split, and the architecture decisions in the handoff (§4) are unchanged.

## Method (reproducible, fully local)

- Tool: Graphify (`graphifyy` on PyPI, repo `Graphify-Labs/graphify`), run in a scratch copy, **not installed into this repo** (no hooks, no `CLAUDE.md` or `settings.json` changes).
- `index.html` is skipped by Graphify (`.html` is a doc type and `index.html` is ignored by name), so the inline `<script>` block was extracted to `app.js` (948 KB) and that file was analysed with tree-sitter only.
- `GRAPHIFY_BACKEND=none`, run with networking disabled. No code, data or file left the machine; "Token cost: 0".
- Commands: `graphify update <dir>`, then `graphify def|callers|god-nodes` for spot checks.
- Spot check: `callers cQteLine` returned `rfqLandedGBP`, `cQte`, `rQLT`, `calcQte`, `saveQte`, matching the call-site enumeration in `CLAUDE.md`.

## Headline numbers

- 728 nodes, 2,890 edges, 32 communities; 99% of edges EXTRACTED (static), 1% INFERRED (15 edges, e.g. dispatch via `showV`'s `fns` map).
- About 696 top-level functions in a single script scope. No import cycles, because there are no imports.

## What it says about the architecture

1. **The hubs are cross-cutting utilities, not domain code:** `G()` (DOM lookup, 309 edges), `toast()` (140), `sv()` (localStorage write, 104), `san()` (XSS escaping, 84), `ensureSbAuth()` (Cloud Data auth gate, 49), `uid()` (37). Any module split needs these as a shared kernel; they are the first things to extract.
2. **UI and persistence are fused.** `sv()` and `G()` are called directly from render and save functions everywhere. There is no repository/service layer. This is the main work in moving to a backend with per-tenant access.
3. **`ensureSbAuth()` at 49 edges** shows how widely Cloud Data branching is spread across individual save/delete functions rather than being behind one data-access seam. It matters for the multi-tenant `tenant_id` and RLS work.
4. **Natural seams already exist as communities:** Quote engine and editor (community 1), Quote customer document / invoice documents (10), Line Item cost history (9), RFQ and AI file import (11, 14, 15, 17), AI assistant tools (21), Shipment documents and DG (18, 25), PO payments (19), invoice approval and webhooks (16), auth/session (27). These are plausible module or bounded-context candidates.
5. **Community 0 ("toast", 110 nodes) is a catch-all** of save/delete/backfill functions across entities. The weakest-structured area and likely the largest refactor cost.
6. **The 1,442-test suite is the behaviour spec** and runs against this one file in a VM (see handoff §2); it does not survive a module split unchanged.

## Limits (do not over-read this)

- Inline `onclick="..."` handlers live in HTML strings and in markup, so those call edges are **missing**. In this app they carry a lot of UI wiring; real coupling is higher than shown.
- Calls through string-keyed maps (`showV`'s `fns`, `FIELD_MAPS`) appear only as INFERRED edges or not at all.
- Line numbers in Graphify output refer to the extracted `app.js`, not `index.html`.
- Communities come from graph clustering, not design intent. Treat them as candidates for discussion.
- Static analysis does not show data-shape coupling (the `DB.*` entity shapes), which the handoff §2 notes has no formal schema.

## Regenerating

Extract the inline script to a scratch folder, then run `graphify update <folder>` with `GRAPHIFY_BACKEND=none` and the network disabled. Do not run `graphify install` or `graphify hook install` against this repo without a separate decision, because they add hooks that change how the assistant reads files.

This file contains function and variable names only (all already public in `index.html`). No data.

---

### Raw graphify report  (2026-12-10)

## Corpus Check
- 1 files · ~106,770 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 728 nodes · 2890 edges · 32 communities
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 15 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- toast
- saveQte
- rDash
- handleAIAction
- initApp
- uid
- app.js
- today
- G
- liHistModel
- qteCustomerDocHtml
- rfqNormalizeAIFileResult
- san
- rRefData
- rfqApplyFileProposal
- rfqReleasePendingDoc
- saveInvApprove
- rfqSendDocToAI
- invHasDG
- renderPOPaymentsTab
- prevInv
- sendAIMsg
- qmkDone
- renderSupPriceHistory
- qteOpenCustDialog
- shpPersistTradeDocsChange
- rCfg
- checkAuth
- updateAIChips
- openDataCleanupScan
- migrateShToSupabase
- renderOrdActions

## God Nodes (most connected - your core abstractions)
1. `G()` - 309 edges
2. `toast()` - 140 edges
3. `sv()` - 104 edges
4. `san()` - 84 edges
5. `ensureSbAuth()` - 49 edges
6. `uid()` - 37 edges
7. `rDash()` - 34 edges
8. `saveQte()` - 32 edges
9. `calcQte()` - 30 edges
10. `initApp()` - 30 edges

## Surprising Connections (you probably didn't know these)
- `showV()` --indirect_call--> `rCfg()`  [INFERRED]
  app.js → app.js  _Bridges community 4 → community 26_
- `showV()` --indirect_call--> `rCon()`  [INFERRED]
  app.js → app.js  _Bridges community 4 → community 0_
- `showV()` --indirect_call--> `rDash()`  [INFERRED]
  app.js → app.js  _Bridges community 4 → community 2_
- `vClrAll()` --indirect_call--> `vClr()`  [INFERRED]
  app.js → app.js  _Bridges community 14 → community 3_
- `audit()` --calls--> `ld()`  [EXTRACTED]
  app.js → app.js  _Bridges community 13 → community 5_

## Import Cycles
- None detected.

## Communities (32 total, 0 thin omitted)

### Community 0 - "toast"
Cohesion: 0.06
Nodes (110): addCustomPort(), addWebhookRule(), advMergeBuyers(), applyBuyerToInvForm(), approveLIPending(), autoPos(), backfillInvoicePOs(), conStatusClass() (+102 more)

### Community 1 - "saveQte"
Cohesion: 0.07
Nodes (75): addQteLine(), calcFeasibility(), calcQte(), cQte(), cQteLine(), editQte(), fn(), liHistMilli() (+67 more)

### Community 2 - "rDash"
Cohesion: 0.07
Nodes (52): _aiExecTool(), aiShipmentInvoices(), aiSupName(), calcVATReturn(), cInv(), deletePayment(), delShp(), exportAgingCSV() (+44 more)

### Community 3 - "handleAIAction"
Cohesion: 0.06
Nodes (53): addILI(), addPLI(), aiOrdLineRule(), calcInv(), calcLICBM(), calcPO(), doPick(), editInv() (+45 more)

### Community 4 - "initApp"
Cohesion: 0.07
Nodes (49): backfillConIds(), backfillOrderRequests(), backfillRefNums(), assign(), backfillShLinkedInvs(), buildInvLines(), bulkUpload(), checkOnboarding() (+41 more)

### Community 5 - "uid"
Cohesion: 0.10
Nodes (50): audit(), autoCreateShipmentFromInvoice(), canTransitionStatus(), closeM(), closeQteDlg(), getSupPhone(), getTR(), invLinesChanged() (+42 more)

### Community 6 - "app.js"
Cohesion: 0.06
Nodes (38): _aiHistory, aiMatchRefs(), aiRefTokens(), cCNL, cIL, confirmDataCleanup(), cPL, cQL (+30 more)

### Community 7 - "today"
Cohesion: 0.09
Nodes (39): acctExpApplyFormatState(), acctExpEntity(), acctExpEntityChanged(), acctExpFormatChanged(), acctExportSets(), acctExpRefreshWarnings(), acctExpSelectedFmt(), acctExpSetFmt() (+31 more)

### Community 8 - "G"
Cohesion: 0.06
Nodes (37): advMergePreview(), copyFwdReq(), dataCleanupBackupAckChg(), dataCleanupBackupCancel(), dataCleanupBackupProceed(), dismissOnboarding(), G(), impAll() (+29 more)

### Community 9 - "liHistModel"
Cohesion: 0.13
Nodes (24): fmtN(), gsn(), liHistBand(), liHistBase(), liHistCsv(), liHistIsOrder(), liHistMargin(), liHistMarginHtml() (+16 more)

### Community 10 - "qteCustomerDocHtml"
Cohesion: 0.16
Nodes (22): buildInvDocHtml(), buildPdfFooter(), buildPdfHeader(), fmtBankHtml(), fmtDate(), getCoBrand(), invCustomerNo(), prevCN() (+14 more)

### Community 11 - "rfqNormalizeAIFileResult"
Cohesion: 0.14
Nodes (18): aiNoteHttpFail(), aiParseCatch(), aiStripJsonFence(), conCheckEnquiry(), conCheckEnquirySemantic(), ordCheckLineGaps(), ordCheckLineGapsSemantic(), ordLineGaps() (+10 more)

### Community 12 - "san"
Cohesion: 0.14
Nodes (15): openAgingReport(), renderAgingReport(), renderConActivity(), renderHSSearch(), renderQteLineHistory(), renderSupActivity(), rfqOpenEmailParse(), rptCurWarnBox() (+7 more)

### Community 13 - "rRefData"
Cohesion: 0.20
Nodes (14): addCustomPaymentTerm(), addCustomUOM(), getAllPorts(), getCustomPorts(), getPaymentTerms(), getPorts(), getUOM(), ld() (+6 more)

### Community 14 - "rfqApplyFileProposal"
Cohesion: 0.24
Nodes (12): editCon(), editRfqResponse(), openCon(), openRfqResponse(), populateConSupDrop(), rfqApplyEmailParse(), rfqApplyFileProposal(), rfqFillRfqFormFields() (+4 more)

### Community 15 - "rfqReleasePendingDoc"
Cohesion: 0.20
Nodes (10): aiFileCheck(), aiFileSniff(), parseImportCSV(), rfqCloseFileImport(), rfqOpenFileImport(), rfqReleasePendingDoc(), rfqRunDocImport(), rfqRunFileImport() (+2 more)

### Community 16 - "saveInvApprove"
Cohesion: 0.20
Nodes (10): fireWebhookRules(), invApprovalActionVisible(), invProgressActionVisible(), openInvApprove(), openInvProgress(), populateInvProgressQte(), resolveBuyerForWebhook(), saveInvApprove() (+2 more)

### Community 17 - "rfqSendDocToAI"
Cohesion: 0.31
Nodes (9): aiFileToContentBlock(), aiParseUnavailableText(), rfqBuildLineContexts(), rfqDiffRowsHtml(), rfqRenderFileImportResults(), rfqRunEmailParse(), rfqSendDocToAI(), rfqSendFileToAI() (+1 more)

### Community 18 - "invHasDG"
Cohesion: 0.32
Nodes (8): backfillShLinkedInvIds(), editShp(), invHasDG(), openLoadCalc(), recomputeShpDgLiveState(), renderShpSourceDriftWarn(), runLoadCalc(), shpCurrentLinkedInvoicesHaveDG()

### Community 19 - "renderPOPaymentsTab"
Cohesion: 0.32
Nodes (8): fromGBPLocked(), getPOEffectiveDep(), getPOEffectiveDepInfo(), getPOPayments(), getPOTotalPaid(), getPOTotalPaidNative(), openPOPayments(), renderPOPaymentsTab()

### Community 20 - "prevInv"
Cohesion: 0.25
Nodes (8): ifBuyerName(), prevInv(), prevInvDoc(), prevInvId(), prevPO(), prevPODoc(), prevPOId(), printDoc()

### Community 21 - "sendAIMsg"
Cohesion: 0.29
Nodes (7): aiDefangMarkers(), _aiMsgEl(), aiRenderActionButton(), aiShapeToolResult(), aiShapeToolResultRaw(), parseAIAction(), sendAIMsg()

### Community 22 - "qmkDone"
Cohesion: 0.29
Nodes (7): qmkBelow(), qmkCancel(), qmkDone(), qmkPass(), qmkValue(), qteMarkupValueCheck(), qteReasonCheck()

### Community 23 - "renderSupPriceHistory"
Cohesion: 0.33
Nodes (6): editSup(), getProductPriceHistory(), getSupplierPriceHistory(), renderSupPriceHistory(), setSupPhone(), supPriceStaleness()

### Community 24 - "qteOpenCustDialog"
Cohesion: 0.33
Nodes (6): qteCustFromList(), qteCustFromModal(), qteCustHeaderText(), qteOpenCustDialog(), qteUnsavedContinue(), qteUnsavedSave()

### Community 25 - "shpPersistTradeDocsChange"
Cohesion: 0.33
Nodes (6): renderShpDocsPanel(), shpAddTradeDoc(), shpAddTradeDocFromForm(), shpEditTradeDoc(), shpPersistTradeDocsChange(), shpRemoveTradeDoc()

### Community 26 - "rCfg"
Cohesion: 0.40
Nodes (5): advMergePopulate(), populateWebhookTriggerSelect(), qteFillRates(), rCfg(), renderFxStatus()

### Community 27 - "checkAuth"
Cohesion: 0.40
Nodes (5): checkAuth(), resetSessionTimer(), resetSessionTimerDebounced(), simpleHash(), startSessionTimer()

### Community 28 - "updateAIChips"
Cohesion: 0.50
Nodes (4): clearAIChat(), openAIChat(), toggleAIMode(), updateAIChips()

### Community 29 - "openDataCleanupScan"
Cohesion: 0.50
Nodes (4): isPhantomRecord(), openDataCleanupScan(), renderDataCleanupPreview(), scanForPhantomRecords()

### Community 30 - "migrateShToSupabase"
Cohesion: 0.67
Nodes (3): findDuplicateShRefs(), migrateShToSupabase(), showShDupConflictModal()

### Community 31 - "renderOrdActions"
Cohesion: 0.67
Nodes (3): ordAddAction(), ordToggleAction(), renderOrdActions()

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `G()` connect `G` to `toast`, `saveQte`, `rDash`, `handleAIAction`, `initApp`, `uid`, `app.js`, `today`, `liHistModel`, `qteCustomerDocHtml`, `rfqNormalizeAIFileResult`, `san`, `rRefData`, `rfqApplyFileProposal`, `rfqReleasePendingDoc`, `saveInvApprove`, `rfqSendDocToAI`, `invHasDG`, `renderPOPaymentsTab`, `prevInv`, `sendAIMsg`, `qmkDone`, `renderSupPriceHistory`, `qteOpenCustDialog`, `shpPersistTradeDocsChange`, `rCfg`, `updateAIChips`, `openDataCleanupScan`, `migrateShToSupabase`, `renderOrdActions`?**
  _High betweenness centrality (0.085) - this node is a cross-community bridge._
- **Should `toast` be split into smaller, more focused modules?**
  _Cohesion score 0.060050041701417846 - nodes in this community are weakly interconnected._
- **Why does `toast()` connect `toast` to `saveQte`, `rDash`, `handleAIAction`, `initApp`, `uid`, `app.js`, `today`, `G`, `liHistModel`, `qteCustomerDocHtml`, `rfqApplyFileProposal`, `rfqReleasePendingDoc`, `saveInvApprove`, `rfqSendDocToAI`, `invHasDG`, `sendAIMsg`, `qteOpenCustDialog`, `shpPersistTradeDocsChange`, `checkAuth`, `migrateShToSupabase`?**
  _High betweenness centrality (0.014) - this node is a cross-community bridge._
- **Should `saveQte` be split into smaller, more focused modules?**
  _Cohesion score 0.07243243243243243 - nodes in this community are weakly interconnected._
- **Why does `sv()` connect `toast` to `saveQte`, `rDash`, `initApp`, `uid`, `app.js`, `G`, `rRefData`, `saveInvApprove`, `shpPersistTradeDocsChange`, `migrateShToSupabase`?**
  _High betweenness centrality (0.007) - this node is a cross-community bridge._
- **Should `rDash` be split into smaller, more focused modules?**
  _Cohesion score 0.06708595387840671 - nodes in this community are weakly interconnected._
- **Should `handleAIAction` be split into smaller, more focused modules?**
  _Cohesion score 0.062409288824383166 - nodes in this community are weakly interconnected._