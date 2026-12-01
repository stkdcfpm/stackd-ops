# SPEC-AI-GAP-013: AI-assisted RFQ response update from an uploaded supplier quote PDF or image

**Status:** v1 — DRAFT. Implements `docs/REQ-AI-GAP-013-v7.md` (requirements-gate PASS, second confirmatory round on v7). Run `node scripts/check-req-citations.js docs/SPEC-AI-GAP-013-v1.md` before submission.
**Version target:** v2.9.112. **Files touched:** `index.html`, `tests/run.js`, docs. **Schema impact:** none (no `K`/`DB` key, no Supabase column, no Sheets mapping, nothing persisted that is new). **One deliberate behaviour change to shipped code:** `saveRfqResponse()` refuses a blank/non-option currency (C12).
**Baseline:** the working tree at v2.9.111 (1368/1368). Citations are measured against that tree (the REQ's own citations are ~58 lines stale; this SPEC supersedes them).

## 1. Change list

| ID | What | Where (v2.9.111 line anchors) |
|---|---|---|
| C1 | `aiFileCheck(file)` — sync type/size/extension decision | new, before `rfqOpenFileImport` (`index.html:3925`) |
| C2 | `aiFileSniff(file)` — async first-bytes signature check | new, with C1 |
| C3 | `aiFileToContentBlock(file, kind, mediaType)` — async, the only content-block builder | new, with C1 |
| C4 | State + `rfqReleasePendingDoc()` and its wiring on the six exits | state vars beside `index.html:3437`; `closeM` (`index.html:5761`); `rOrdLines` (`index.html:3921` write point) |
| C5 | `rfqRunFileImport()` routes non-CSV to the doc path (CSV branch untouched) | `index.html:3958` |
| C6 | Checkpoint `rfqShowDocCheckpoint()` + `rfqDocAckChanged()` + `rfqSendDocToAI()` | new, after `rfqShowFileImportConfirm` (`index.html:3980`) |
| C7 | `rfqBuildLineContexts(ord, supId)` — extracted from `rfqSendFileToAI` (`index.html:4008-4015`), shared | `index.html:3999` |
| C8 | `rfqNormalizeAIFileResult(parsed, lineContexts, opts)` extracted from `rfqParseUpdateFromFile` (`index.html:4055-4071`); R1–R4, D8(3)/(8) under `opts.strictDoc` | `index.html:4029` |
| C9 | `RFQ_DOC_IMPORT_PROMPT` + `rfqParseUpdateFromDoc(block, lineContexts)` | new, after `rfqParseUpdateFromFile` |
| C10 | `rfqRenderFileImportResults()` — proposal record, provenance line, `item`, `documentNote` banner, derived badge + checkbox, warnings, hint/new-response button | `index.html:4077` |
| C11 | `rfqApplyFileProposal()` derivation guard; new `rfqOpenPrefilledFromProposal()` | `index.html:4140` |
| C12 | `saveRfqResponse()` currency backstop; `vClr('rfq-cur')` in `openRfqResponse()`/`editRfqResponse()`; `vOk('rfq-cur')` on success | `index.html:4251`, `index.html:4275`, `index.html:4306` |
| C13 | Input `accept`, label, `rfqRunFileImport` messages | `index.html:3940`, `index.html:3969` |
| C14 | Tests, harness changes, mutations | `tests/run.js` |
| C15 | Documentation and housekeeping | §10 |

## 2. Limits, with sources (REQ-013e)

Sources fetched 2026-11-30 by the web-fetch agent from the Anthropic docs (pages: PDF support, Vision, Models overview, API errors — paths believed to be `platform.claude.com/docs/en/build-with-claude/pdf-support`, `.../vision`, `.../about-claude/models/overview`, `.../api/errors`; **re-fetch and record the exact URLs and dates at build time**). Where the agent's report was a summary rather than a verbatim quote this is marked (S); S-items must be re-read verbatim before they are quoted in user-facing text.

| Fact | Value | Basis |
|---|---|---|
| Messages request size | 128 MB; over → HTTP 413 `request_too_large` | errors page |
| PDF | base64 `document` block; max 100 pages for models with <1M context (Haiku 4.5: 200K); each page processed as text + image | PDF page |
| PDF placement | "place PDFs before text" is guidance, not a requirement; this SPEC follows it (block first) | PDF page (S) |
| Image | JPEG/PNG/GIF/WebP; **10 MB base64 per image**; 8000×8000 px max; ≤100 images/request for 200K-context models; long edge >~1,568 px is downscaled by the API (S) | Vision page |
| Model | `claude-haiku-4-5-20251001`: 200K context, **64K** max output (S) | models page |
| `stop_reason: "max_tokens"` | documented; the exact wording is from a summary (S) | API reference |

**Client caps (constants `AI_FILE_MAX_PDF = 20 * 1024 * 1024`, `AI_FILE_MAX_IMAGE = 7 * 1024 * 1024`, bytes of the raw file):** base64 inflates ×4/3, so a 7 MB image is ≈ 9.33 MB base64 < the 10 MB per-image limit; a 20 MB PDF is ≈ 26.7 MB base64 « 128 MB. A file exactly at the cap is accepted, one byte over rejected naming the cap in MB; zero bytes rejected as empty (AC-6). **The 100-page limit cannot be checked client-side** (no PDF library, REQ-D2): an over-long PDF surfaces as an API 400 → `null` → the existing fail-soft message. The 8000×8000 px limit is likewise unchecked client-side (it would need to decode the image; the API's 400 fails soft). Both are disclosed in the user guide.

**Output budget: `max_tokens: 16384`.** Evidence, stated honestly: the pilot ran at 8,192 and a 21-page quotation exhausted it once `printedFigure` and indentation were added (REQ-D10(b)); the pilot kit has been deleted, so **16,384 was not re-measured** and is a doubling chosen under the documented 64K ceiling, with compact (unindented) JSON demanded by the prompt. A 21-page quote is out of scope by operator ruling and fails soft with the "too long for one pass" message; the budget is therefore not claimed to cover it. A non-streaming request at 16,384 stays under the level at which the Anthropic SDK demands streaming (S: ~21,333 tokens); this app calls `fetch` directly and has no such check — verify at the build-time real-browser run that a real request at this size is not rejected.

**Temperature 0.2:** the pilot ran Haiku 4.5 with it (the pilot script records `tempUsed`); the live CSV path already sends it on the same model.

## 3. Detailed changes

### C1 — `aiFileCheck(file)` (pure, synchronous)
Returns `{ok:true, kind:'pdf'|'image', mediaType, ext}` or `{ok:false, reason}`. Order: (1) `file.size === 0` → "That file is empty."; (2) extension = text after the **last** `.` of `file.name`, lower-cased (`a.pdf.jpg` → `jpg`); (3) `heic`/`heif` → "HEIC/HEIF photos are not supported — export as JPEG or take a screenshot."; `xlsx`/`xls` → "Excel files are not supported — use Save As CSV."; any ext not in the map → "Unsupported file type. Accepted: PDF, PNG, JPG/JPEG, WebP (or CSV)."; (4) map `pdf→application/pdf`, `png→image/png`, `jpg|jpeg→image/jpeg`, `webp→image/webp` — **`file.type` never supplies the media type**; (5) `file.type` tie-break to *reject only*: non-empty, not `application/octet-stream`, and its class (`application/pdf` vs `image/*`) contradicts the extension's class → "File type does not match its extension."; (6) size cap by kind (§2) → "That file is larger than N MB." Blank and `application/octet-stream` types pass.

### C2 — `aiFileSniff(file)` (async)
Reads `file.slice(0, 12)` with `FileReader.readAsArrayBuffer` (the harness mocks this, §6 H3). Returns `true`/`false`. Signatures: PDF `25 50 44 46 2D` (`%PDF-`); PNG `89 50 4E 47`; JPEG `FF D8 FF`; WebP bytes 0–3 `52 49 46 46` and 8–11 `57 45 42 50`. The signature must match the **extension's** kind. Mismatch → "That file does not look like a real PDF/image (wrong format inside)." (catches a HEIC renamed `.jpg`). A read error resolves `false` with the same message.

### C3 — `aiFileToContentBlock(file, kind, mediaType)` (async, the only block builder)
`FileReader.readAsDataURL` → strip everything up to and including the first `,` (so `data:…;base64,` is removed; no newlines remain in a data URL) → `{ok:true, block}` with `{type:'document', source:{type:'base64', media_type:'application/pdf', data}}` for `pdf` or `{type:'image', source:{type:'base64', media_type, data}}` for images. A read error → `{ok:false, reason}`. No other function constructs these blocks (a test enumerates call sites by source scan, as the existing `cQteLine(` caller test does).

### C4 — state and release
```js
var cRfqFileImportPendingDoc = null;   // {file, supId, kind, mediaType, objectUrl|null, runToken}
var cRfqFileImportRunSeq = 0;          // monotonically increasing per-run token source
function rfqReleasePendingDoc() {      // idempotent; the single release point
  var p = cRfqFileImportPendingDoc;
  cRfqFileImportPendingDoc = null;
  cRfqFileImportRunSeq++;              // invalidates any in-flight sniff/read continuation
  if (p && p.objectUrl) { try { URL.revokeObjectURL(p.objectUrl); } catch (e) {} }
}
```
Bumping the sequence on **every** release is what makes stale continuations inert (AC-5c). Wiring, one call each:
1. `rfqSendDocToAI` — releases **synchronously before** any `await` (clears pending, revokes the URL, bumps the token). **Deliberate clarification of REQ-013c exit 1:** the REQ says the URL is revoked "after the request is built"; the preview disappears the instant the panel becomes "Parsing…", so revoking at the synchronous clear is safe, simpler, and keeps exactly-one-fetch on a double click.
2. `rfqCloseFileImport()` — at the top (before its `ordId` check): `rfqReleasePendingDoc()`.
3. `rfqOpenFileImport()` — first statement.
4. `rOrdLines()` — immediately before `el.innerHTML = …` (the guard `if (!ord)` early return also releases, because a null order means the panel is gone).
5. `closeM(id)` — `if (id === 'ov-ord') rfqReleasePendingDoc();` beside the existing `'ov-inv'` special-case. `closeM` today is one line (`index.html:5761`); keep it one statement per branch.
6. Stale continuations (`rfqRunFileImport`'s sniff continuation, `rfqSendDocToAI`'s post-await, `rfqShowDocCheckpoint`'s guard) compare `runToken !== cRfqFileImportRunSeq` / `G('ord-fileimport-'+ordId) !== panel` and return without touching state — they do **not** call release (it was already called by whoever invalidated them).

### C5 — `rfqRunFileImport()` routing
Immediately after the "Select a file first" guard:
```js
if (/\.csv$/i.test(file.name)) { /* existing code, byte-for-byte unchanged */ }
else { rfqRunDocImport(ordId, supId, file, panel); return; }
```
(the existing `if (!/\.csv$/i.test(...)) toast('Only .csv…')` line is **replaced** by the routing; `.xlsx` is now rejected by `aiFileCheck` with its Excel message, which the shipped AC-4 test (`quote.xlsx`, asserts `readAsText` never called) still satisfies). `rfqRunDocImport(ordId, supId, file, panel)`: `var chk = aiFileCheck(file); if(!chk.ok){toast(chk.reason);return;}` → `rfqReleasePendingDoc(); var token = cRfqFileImportRunSeq;` → `aiFileSniff(file).then(function(ok){ if (token !== cRfqFileImportRunSeq || G('ord-fileimport-'+ordId) !== panel) return; if(!ok){toast(...);return;} rfqShowDocCheckpoint(ordId, supId, file, chk, token); })`. Parse is the only trigger; no change handler on the file input.

### C6 — checkpoint and send
`rfqShowDocCheckpoint(ordId, supId, file, chk, token)`: re-checks token and panel; creates `objectUrl = URL.createObjectURL(file)` **for images only** (`null` for PDFs); sets `cRfqFileImportPendingDoc = {file, supId, kind, mediaType, objectUrl, runToken: token}`; renders:
- images: `<img src="blob:…" alt="Preview of the file to be sent" style="max-width:100%;max-height:260px">` (CSP `img-src … blob:` already permits; **no CSP change**); PDFs: **no preview**, with the guidance line "Review the PDF in your own viewer, or upload a cropped screenshot of the quote pages (screenshots can be previewed here)." **No "open in new tab" link** is offered (REQ-D4: only if proven; it is not).
- file name (`san()`), size in KB/MB.
- the **disclosure list**, five fixed items, text as constants `AI_DOC_DISCLOSURE` (each asserted by substring in AC-7): (i) "The entire file is sent, including content this preview does not show." (ii) "Image files include EXIF/GPS metadata." (iii) "PDFs include any hidden text layer, annotations, embedded attachments and document metadata." (iv) "The file is sent to the Anthropic API." (v) "Screenshots may show other people's names, phone numbers and messages." — images show all five; PDFs show all five (items (ii) is harmless text for a PDF but the REQ requires the full list; kept identical for simplicity and asserted for both kinds).
- **PDF only:** checkbox `id="rfq-doc-ack-<ordId>"` unticked, label exactly "I have reviewed this file outside the app and am happy for all of it to be sent.", `onchange="rfqDocAckChanged('<ordId>')"`; Send rendered `disabled`. **Image:** no checkbox (REQ-D4 requires it for PDFs; images are previewed) — Send enabled. *(Open question for spec-gate: whether images should also require it; the REQ is literal that only PDFs do.)*
- Send `onclick="rfqSendDocToAI('<ordId>')"`, Cancel `rfqCloseFileImport('<ordId>')`.

`rfqDocAckChanged(ordId)` — the checkbox change handler: reads `G('rfq-doc-ack-'+ordId).checked` and sets `G('rfq-doc-send-'+ordId).disabled = !checked`.

`rfqSendDocToAI(ordId)`:
1. `ord`, `panel`, `pending = cRfqFileImportPendingDoc` — missing any → return (and a missing `ord`/`panel` calls `rfqReleasePendingDoc()`).
2. `pending.runToken !== cRfqFileImportRunSeq` → return.
3. **PDF acknowledgement re-checked by the function itself** (a disabled button is not the only gate): `if (pending.kind==='pdf' && !(G('rfq-doc-ack-'+ordId)||{}).checked) return;`
4. capture `file, supId, kind, mediaType` into locals; **`rfqReleasePendingDoc()` now, synchronously** (C4-1).
5. `panel.innerHTML = '<div style="color:var(--m);">Reading file…</div>'`; `var token2 = cRfqFileImportRunSeq;`
6. `aiFileToContentBlock(file, kind, mediaType).then(...)`: stale check (`token2 !== cRfqFileImportRunSeq` is **not** used — release bumped it deliberately — so the post-await guard is `G('ord-fileimport-'+ordId) !== panel` only, plus a local `sendToken = ++cRfqFileImportRunSeq` taken in step 5 and compared after the read, so a Cancel/re-open during the read invalidates it). `!res.ok` → toast, panel "AI parse unavailable." + Close. Else `rfqParseUpdateFromDoc(res.block, rfqBuildLineContexts(ord, supId))`.
7. result handling: `null` → existing "AI parse unavailable." markup; `{error:'max_tokens'}` → "The document is too long for one pass — upload fewer pages." markup (same Close button); else `rfqRenderFileImportResults(ordId, supId, result, ord)` (which reads `result.source === 'doc'`).

### C7 — `rfqBuildLineContexts(ord, supId)`
The body of `rfqSendFileToAI`'s `lineContexts` map (`index.html:4008-4015`) moved verbatim; `rfqSendFileToAI` calls it. Pure refactor; the 012 group is the guard.

### C8 — `rfqNormalizeAIFileResult(parsed, lineContexts, opts)`
Returns `{matches, unmatched}` or `null` (non-object, non-array `matches`/`unmatched`). **Characterization tests (T-C) are written and run green against the UNREFACTORED code first** (whitelist, non-object/array `fields`, wrongly-typed values, unknown `lineId`, `unmatched` passthrough), then the extraction is made, then mutation-tested (AC-8b).

**Shared (both paths, behaviour identical to v2.9.111):** `lineId` verification against `lineContexts`; hallucinated `lineId` → `unmatched`; `fields` must be a non-array object; the `allowed` whitelist `['cost','currency','moq','leadTime','paymentTerms','notes']`. CSV path: hallucinated-`lineId` pushes `{row, reason}` as today; stamps nothing else.

**`opts.strictDoc === true` only (doc path)** — in this order per match:
1. **Lift** display-only keys `unitBasis`, `costBasis`, `derivation`, `printedFigure` out of `m.fields` onto a local `display` object **before** the `allowed` filter, so the diff renderer never sees them (REQ-013d placement).
2. **Free-text fields (R4)**: `moq`, `leadTime`, `paymentTerms`, `notes`, and `display.unitBasis`, `display.derivation`: must be `typeof 'string'`, trimmed; empty after trim → absent; else cut at the cap (below) — a non-string is dropped with a `dropReasons` entry. **Caps (chars):** `moq` 60, `leadTime` 80, `paymentTerms` 300, `notes` 1500, `unitBasis` 40, `derivation` 200, `printedFigure` 40, `item` 200, `reason` 200, `documentNote` 600. "Over-long → dropped" for the display-only fields (REQ-D8(6)); "over-long → capped" for the four persisted free-text fields and for `item`/`reason`/`documentNote` (REQ-R4/013d say capped). Each cap hit adds a `dropReasons` message.
3. **R1** currency: `typeof !== 'string'` → absent. Else `t = trim().toUpperCase()`; table `{CNY:'RMB', '人民币':'RMB'}`; valid iff `t` ∈ `['USD','GBP','RMB','BBD']` after the table. `¥`, `$`, `€`, `EUR`, empty → invalid.
4. **R2** cost: survives iff `typeof cost === 'number' && isFinite(cost) && cost > 0` **and** a valid R1 currency exists. A numeric string → dropped (message "cost must be a number"). Cost dropped ⇒ currency handling: **edit path** (`lineContexts[idx].currentValues` present) → currency dropped too, and the display-only fields lifted in step 1 are **discarded with the cost** (REQ advisory 8); **new-response path** → a valid R1 currency is kept as `hintCurrency` (never as `fields.currency`) and the display fields are likewise discarded. Cost survives → `fields.cost`, `fields.currency`.
5. **D8(3)/(8)** — only if `fields.cost` survived: `basis = (display.costBasis === 'stated') ? 'stated' : 'derived'` (`costBasis` is dropped as non-string/other → `derived`); then if `basis === 'stated'`: `rfqPrintedFigureMatches(display.printedFigure, cost)` false → `basis = 'derived'` and `overrideReason = 'labelled stated, but the printed figure was ' + printed + ' and the proposed cost is ' + cost` (the printed figure is `san()`'d at render; `printedFigure` non-string → no override message, just `derived`). The check can only downgrade. A `derived` cost without a `derivation` string keeps `derivation` absent (renderer prints "basis not explained", AC-18c). Not pre-ticked.
6. **R4 heuristic warnings** over the four persisted free-text fields: push `'appears to contain contact or bank details — review before Apply'` once per run per match if any pattern hits (§C8-patterns).
7. **Empty rule:** `fields` (excluding `hintCurrency` and display keys) empty → the match moves to `unmatched` with reason `'no usable values extracted'` and `item` from the match (or "unidentified item"); **a hint currency alone, or display-only fields alone, never makes a panel**.
8. Hallucinated `lineId` on the doc path → `unmatched.push({item: capped(m.item) || 'unidentified item', reason: 'Could not verify this match against a real line item.'})`. Model-supplied `unmatched[]` entries are normalized to `{item, reason}` strings (capped; non-string → dropped; an entry with neither → dropped).
9. Result also carries `documentNote` (capped string, else absent) and each match carries `{lineId, fields, hintCurrency?, unitBasis?, costBasis?, derivation?, printedFigure?, overrideReason?, dropReasons[], warnings[]}`.

**C8-patterns (R4 heuristic, fixed here per REQ-R4):** case-insensitive unless stated.
- email: `/[^\s@]+@[^\s@]+\.[a-z]{2,}/i`
- phone: `/(?:\+|00)\d[\d\s().-]{7,}\d/` or `/\b\d{3}[\s.-]\d{3,4}[\s.-]\d{4}\b/`
- long digit run: `/\d{12,}/` (contiguous only, so `MOQ 500000`, `10,000,000`, `10000 20000 30000` do not hit)
- IBAN: `/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,4})?\b/` (case-**sensitive**)
- SWIFT/BIC **only when the label is present**: `/\b(?:SWIFT|BIC)\b[^A-Za-z0-9]{0,4}[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/` — never a bare 8–11-letter uppercase word (`SHANGHAI` must not hit)
- chat/bank labels with a value: `/\b(?:iban|swift|bic|account\s*(?:no|number|#)|wechat(?:\s*id)?|whatsapp|skype|telegram)\b[^\n]{0,20}[:：]\s*\S+/i`

Negative fixtures (AC-11d): `FOB Qingdao, 30% T/T deposit, 45 days, MOQ 10000 pcs`, `MOQ 500000`, `SHANGHAI`. Over-flagging is the safe direction; patterns are heuristics, not guarantees (REQ §8).

### `rfqPrintedFigureMatches(printed, cost)` — the full grammar (resolves REQ §10h(1))
Pure; returns `true` only when the printed figure parses **unambiguously** and equals `cost` exactly.
1. `typeof printed !== 'string'` → `false`. `cost` must be a finite number > 0 (R2 already ran; defence only).
2. `s = printed.trim()`. Strip **one** currency marker from the start or end, optional whitespace between: symbols `US$ $ £ € ¥` or codes `USD GBP EUR RMB CNY` (case-insensitive for codes). More than one marker, or a marker in the middle → `false`.
3. The remainder `r` must match `/^\d[\d.,]*$/` (starts with a digit; no spaces, letters, parentheses, ranges, slashes) → else `false` (this is the "exactly one numeric token" rule: `10-12`, `12.50/pc`, `12.50 (net)`, `12.50 or 13.00` all fail here).
4. Classify by separators in `r`:
   - **none** → integer, scale 0.
   - **both `,` and `.`**: the **last** separator is the decimal separator `D`, the other is the thousands separator `T`. Require `r` to match `^\d{1,3}(T\d{3})+D\d+$` (thousands groups before the decimal part, decimal digits any length ≥1) — else `false` (rejects `1,25,000.00`).
   - **one type, appearing more than once** → thousands only; require `^\d{1,3}(S\d{3}){2,}$`, no decimal part — else `false` (`1,250,000`, `1.250.000` pass; `1.2.3` fails).
   - **one type, exactly once**: `r = a S b`. If `b` has **exactly 3 digits** and `a` has 1–3 digits **not starting with `0`** → **ambiguous → `false`** (`2.750`, `2,750`). Otherwise `S` is the decimal separator: value `a.b` (`12,50` → 12.50; `0.045`; `1234,567` — leading group >3 digits — is a decimal 1234.567; `0,5` is 0.5).
5. Equality is on **decimal strings, never floats**: printed → `{int, frac}` (int with leading zeros stripped, `''→'0'`; frac as written). Cost → `rfqNumToDecimal(cost)`: `s = String(cost)`; if it contains `e`, expand exactly (`1e-7 → 0.0000001`, `1.5e21 → 1500000000000000000000`) by shifting the digit string; return `{int, frac}`. Equal iff `int` equal **and** `frac` equal after stripping trailing zeros from both; **and** `cost`'s fraction digit count ≤ printed fraction digit count (redundant given the previous clause, kept because the REQ states it and the test table asserts it). No tolerance.
6. **Fixture table** (T-P, each row `printed, cost → matches`): `"12.50",12.5→T`; `"12.50",12.504→F`; `"$12.50",12.5→T`; `"US$12.50",12.5→T`; `"12.50 USD",12.5→T`; `"1,250.00",1250→T`; `"1.250,00",1250→T`; `"1,250,000",1250000→T`; `"1.250.000",1250000→T`; `"12,50",12.5→T`; `"0.045",0.045→T`; `"0.0045",0.0045→T`; `"2.750",2.75→F`; `"2,750",2750→F`; `"2,750.00",2750→T`; `"1234,567",1234.567→T`; `"1,25,000.00",125000→F`; `"10-12",10→F`; `"12.50/pc",12.5→F`; `"12.50 or 13.00",12.5→F`; `"(12.50)",12.5→F`; `"",5→F`; `null,5→F`; `12.5,12.5→F` (JSON number); `["12.5"],12.5→F`; `"5.0",2.5→F` (the pilot's mislabel); `"300",300→T` (the known limit, AC-19d); `1e-7` cost vs `"0.0000001"→T`.

### C9 — `RFQ_DOC_IMPORT_PROMPT` and `rfqParseUpdateFromDoc(block, lineContexts)`
Built from the pilot's final prompt, adapted to the app's schema. Text (no apostrophes, single-quoted JS string, per this repo's rule):
> You read one supplier quote document (a PDF or an image) and a list of this Order Request's own line items. Match each priced item in the document to at most one line item using its description and spec; never guess — an item you cannot confidently match to exactly one line goes in unmatched with a brief reason. For each matched line extract only values the document states: cost, currency, unitBasis, costBasis, derivation, printedFigure, moq, leadTime, paymentTerms, notes. RULES: cost is a per-unit price as a JSON number. costBasis is stated only when the document prints that per-unit price in a unit-price position, the unit being readable from the number itself, its column header or the quantity column; if you calculated it (for example line total divided by quantity) it is derived and derivation shows the arithmetic from the document figures. Never present a calculated value as stated. printedFigure is the figure exactly as printed in the document that the cost was taken from (for a derived cost, the figure the calculation started from), as a string, else null. unitBasis is the unit the cost applies to (piece, carton, set, roll, metre, container), exactly as the document gives it. Never convert a printed price to another unit. When a line prints more than one per-unit price, use the one whose unit matches that line orderVolumeUnit; if none matches use the primary printed unit and say so in unitBasis. If no per-unit price is stated or derivable, omit cost and describe what you saw in notes. Never use a grand total as a unit cost. currency is the document stated currency code (USD, GBP, RMB, BBD); omit it if the document does not state one. moq only from explicit minimum-order wording; an ordered or quoted quantity is not an MOQ. Put Incoterm, validity and tier prices in notes. If printed totals do not reconcile with the line figures, quote the stated total in notes. Do not include personal names, phone numbers, emails, WeChat or WhatsApp IDs, addresses or bank details anywhere. If the document is not a supplier quote return matches as an empty array and explain in documentNote. Respond with ONLY compact JSON (no indentation, no prose, no markdown fences) of the exact shape {"matches":[{"lineId":"<id>","item":"<short description>","fields":{...}}],"unmatched":[{"item":"<short description>","reason":"<brief reason>"}],"documentNote":"<optional>"}.

Function: `AI.key`-gated (`null`, no fetch); one `fetch` to the same URL and headers as `rfqParseUpdateFromFile`; body `{model:'claude-haiku-4-5-20251001', max_tokens:16384, temperature:0.2, system:RFQ_DOC_IMPORT_PROMPT, messages:[{role:'user', content:[block, {type:'text', text: JSON.stringify({lines: lineContexts})}]}]}` (**block first**). Order of checks: `!resp.ok` → `null`; `data = await resp.json()`; **`if (data.stop_reason === 'max_tokens') return {error:'max_tokens'};` before any `JSON.parse`**; join text blocks; `JSON.parse(text.trim())` (throws → `null`); non-object/array → `null`; non-array `matches`/`unmatched` → `null`; `rfqNormalizeAIFileResult(parsed, lineContexts, {strictDoc:true})`; wrapped in one `try/catch` returning `null`. **No retry, no JSON repair** (REQ-D10(a),(c)); exactly one `fetch` per call. Never throws. The result is stamped `source:'doc'`.

### C10 — renderer changes
`rfqRenderFileImportResults(ordId, supId, result, ord)`:
- Proposal record: `cRfqFileImportProposals[m.lineId] = {supId, fields, source: result.source || 'csv', dropReasons: m.dropReasons||[], warnings: m.warnings||[], hintCurrency, unitBasis, costBasis, derivation, printedFigure, overrideReason, derivationChecked:false}` — only `supId`/`fields` are read by Apply's mechanics; the CSV path passes `source:'csv'` and none of the others (so CSV panels render exactly as before). A **new object replaces any older proposal for the line**, so `derivationChecked` starts `false` after a re-run (AC-18h) and survives unrelated re-renders because every panel redraws from the map.
- `documentNote` banner above all panels whenever `result.documentNote` is set (independent of `panelsHtml`, AC-12b); the fallback "No confident matches found in this file." still shows only when `panelsHtml` is empty.
- Doc panels: line "Read from image/PDF — verify against the source" (CSV panels: none, AC-14b); `unitBasis` beside the cost; for a derived cost: badge "derived — verify", the `derivation` (`san()`; else "basis not explained"), the printed figure labelled **"figure used"** (derived) or **"printed price"** (stated), the `overrideReason`, and the checkbox `id="rfq-deriv-<lid>"` (`checked` from `derivationChecked`, `onchange="rfqSetDerivationChecked('<ordId>','<lid>',this.checked)"`), with Apply `disabled` unless checked; `dropReasons` as small muted lines; `warnings` as a gold warning line.
- New-response doc proposal with **no** `fields.cost` but ≥1 non-currency field: **no Apply**; button "Open pre-filled form" → `rfqOpenPrefilledFromProposal`. New-response with cost: Apply as today. Edit path with cost dropped: panel note "no price extracted — existing price unchanged".
- Unmatched: `u.item !== undefined ? san(u.item) : san(JSON.stringify(u.row))` (so the CSV rendering is unchanged); `reason` as before.
- `rfqSetDerivationChecked(ordId, lineId, checked)`: `if (ordId !== cRfqFileImportOrdId) return;` sets `proposal.derivationChecked = !!checked` and `G('rfq-fileimport-apply-'+lineId).disabled = !checked`. This is **the** named checkbox change handler (REQ §10h(2)); D8(3)/(8) are listed with R1–R4 under `strictDoc` in C8.

### C11 — Apply guard and pre-filled form
In `rfqApplyFileProposal()` after `var proposal = …; if (!proposal) return;` and **before** `cRfqFileImportApplyInFlight = true`:
`if (proposal.source === 'doc' && proposal.costBasis === 'derived' && !proposal.derivationChecked) return;` — `costBasis` is stored on the record only when a cost survived; a proposal with `source` absent or `'csv'` is never gated (AC-8/AC-14 and every directly-built `{supId, fields}` in the 012 tests). A failed Apply leaves `derivationChecked` true (REQ-013d).

`rfqOpenPrefilledFromProposal(ordId, lineId)`:
1. `ordId !== cRfqFileImportOrdId` → return. `proposal` missing → return; `proposal.source !== 'doc'` → return.
2. `cRfqFileImportApplyInFlight` → `toast('Finish the open response first.')`, return. `G('ov-rfq').classList.contains('on')` → same toast, return.
3. Re-check: a response from `proposal.supId` now exists on that line → `toast('A response from this supplier now exists — re-run the import.')`, **delete the proposal and remove its panel**, return (`saveRfqResponse()` has no duplicate-supplier check).
4. `openRfqResponse(lineId)`; `G('rfq-sup').value = proposal.supId`; `rfqFillRfqFormFields(proposal.fields)`; `G('rfq-cur').value = proposal.hintCurrency || ''` (blank option → the C12 backstop forces a choice); if blank, set the helper line `rfq-cur-hint` (new `<div id="rfq-cur-hint">` under the select in the `ov-rfq` markup) to "Currency not stated in the document — choose one", else clear it; `openRfqResponse()`/`editRfqResponse()` clear the helper line.
5. **Hand-off:** delete the proposal and remove its panel. If `proposal.warnings.length`: `toast('Review the pre-filled text — appears to contain contact or bank details.')`. Never auto-saves.

### C12 — `saveRfqResponse()` backstop
After the existing cost check and before `vOk(...)`: `var curVal = G('rfq-cur').value; if (['USD','GBP','RMB','BBD'].indexOf(curVal) === -1) { vErr('rfq-cur','Select a currency'); return; }`; then `vOk('rfq-sup'); vOk('rfq-cost'); vOk('rfq-cur');`. `openRfqResponse()` and `editRfqResponse()` add `vClr('rfq-cur')` next to `vClr('rfq-sup'); vClr('rfq-cost');` (`index.html:4271`, `index.html:4302`). **The cost rule (`< 0` only) is unchanged.** This is the one deliberate shared-code change; AC-8's single stated CSV consequence (a CSV proposal with `currency:'usd'`/`EUR` now fails Apply visibly, recoverably) is covered by a dedicated test (T-17).

### C13 — input and messages
`accept=".csv,.pdf,.png,.jpg,.jpeg,.webp"`; label "Quote File (CSV, PDF or image)". No other CSV copy changes.

## 4. Data flow and GDPR
File → `FileReader` (browser memory) → base64 `document`/`image` block → **Anthropic API** (the new third-party flow, per REQ §8; only after the operator's explicit Send, behind `AI.key`) → JSON → proposal map (memory only) → operator Apply → existing `saveRfqResponse()` → `DB.ord` (+ Cloud Data when migrated). Nothing about the file (bytes, base64, name, object URL) is written to `localStorage`, `DB` or any key (AC-15; test scans `mockStorage` and `DB`). Persisted free-text fields `moq`/`leadTime`/`paymentTerms`/`notes` are the residual personal-data path (R4 mitigation, REQ §8-2). **API retention/processing posture for the chosen model: NOT VERIFIED in this SPEC** — must be stated from Anthropic's current commercial-terms page before the operator relies on it; until then the user guide says only "sent to the Anthropic API" (no claim about retention). `SEC-GAP-003` inherited unchanged.

## 5. FPM-domain notes
As REQ §8. This SPEC's contribution: exact printed-figure grammar (§C8), the derivation gate located before the in-flight freeze, the currency never inherited on the doc path, and the disclosed residuals — a misread number with a valid currency passes every guard; derived-ness is not stored after Apply; the checkbox leaves no audit trail.

## 6. Test plan (`tests/run.js`)

**Harness changes (H1–H6; REQ §5, §10h(3)):**
- **H1** `mockFetch`/`_mockAnthropic` (`:70-100`) gain a configurable `stop_reason` (default `'end_turn'`), a **call counter** (`_anthropicCalls`) and a way to throw / return non-200; the old tests keep working unchanged (defaults reproduce today's response).
- **H2** a VM-context `JSON.parse` spy (installed on the sandbox's own `JSON`, since the mock's parse is outer-realm) for AC-21c "not reached".
- **H3** `FileReader` mock grows `readAsDataURL` (returns `data:<type>;base64,<b64>`) and `readAsArrayBuffer` (returns the first bytes of a fixture buffer); `Blob.slice`/`file.slice` mock; `URL.createObjectURL`/`revokeObjectURL` stubs with counters installed in a shared fixture `docFx()` that also restores them.
- **H4** `docFx(kind, opts)` builds a fake `File` (`name`, `size`, `type`, bytes) with real signatures (`%PDF-1.4`, PNG, JPEG, WebP `RIFF....WEBP`), resets `cRfqFileImportPendingDoc`, `cRfqFileImportProposals`, `cRfqFileImportOrdId`, `cRfqFileImportApplyInFlight`, `cRfqFileImportRunSeq`, `cRfqEditId`, and every mock element the tests set (`rfq-doc-ack-*`, `rfq-doc-send-*`, `rfq-cur` → `'USD'` — the real default).
- **H5** fix the leak (REQ §5/B1): the ORD-006-group test that never sets `rfq-cur` (`tests/run.js` ~13021-13034 in the REQ's numbering; locate by its name) sets `mockEl('rfq-cur').value = 'USD'` explicitly; **edited, not in the 012 group**.
- **H6** all new async tests are `testAsync` and sit **after the last existing `testAsync`** (the established ordering rule); sync tests that only exercise pure helpers (T-P, T-R, T-N) may sit mid-file.

**Tests** (names state "doc path" wherever the AC's Given does not — REQ advisory 7):
| ID | Covers | Assertions |
|---|---|---|
| T-C | AC-8b | Characterization of the shared normalizer **on unrefactored code first** (committed as a separate green step): `allowed` whitelist, non-object/array `fields`, wrongly typed values, unknown `lineId` → `unmatched`, `unmatched` passthrough |
| T-P | AC-19c/g/h/i/j/k/l | the §C8 fixture table, row by row (including the "known limit" row) |
| T-R1..R4 | AC-10a/a2/b/b2/f, AC-11b/c/d | doc-path currency vocabulary/synonyms, cost strictness, currency dropped on edit path, hint kept on new path, emptied match → `unmatched`, hint-only → `unmatched`, free-text typing/caps/warnings, the three negative fixtures |
| T-D | AC-18, 18b, 18c, 18f, 19, 19b, 19e | doc-path effective basis: missing/misspelt → `derived`; `stated` + mismatching printed → `derived` with `overrideReason`; `derived` never upgraded; derived without `derivation` → "basis not explained"; non-string / over-long / HTML display fields |
| T-S | AC-1, 2, 3, 21, 21b, 21c | `rfqParseUpdateFromDoc`: no key → `null`, zero fetch; block-first order and block shapes; `data` has no prefix/newline; unparseable shapes → `null` with exactly one fetch; `fetch` throws / non-200 → `null`; `max_tokens` → `{error}` before `JSON.parse` |
| T-T | AC-4, 5, 5b, 5c, 6 | `aiFileCheck`/`aiFileSniff`/`rfqRunDocImport`: rejection messages and that no `FileReader` read of contents or fetch happens; HEIC renamed `.jpg`; `.JPG`, blank and octet-stream types; `a.pdf.jpg`; contradicting type; cap boundary ±1 byte; zero byte; double Parse / Cancel during sniff → no state resumed |
| T-K | AC-7, 7b | checkpoint: no fetch and no base64 built before Send; image `<img>`; PDF five disclosure substrings, unticked exact-text checkbox, Send disabled until ticked; the Send function itself refuses an unticked PDF; each of the six exits calls revoke once where a URL existed and clears state; Send double-click → exactly one fetch |
| T-A | AC-10c, 10d, 10d2, 10d3, 10d4, 10e, 11, 14, 14b, 15, 18d, 18g, 18h, 18i, 19f | Apply with extracted currency; Open-pre-filled (supplier, hint/blank currency, proposal removed, guards + toasts incl. warnings-on-open, hand-off); direct call blocked by in-flight; direct `rfqApplyFileProposal` blocked by the derivation guard (**in-flight never set**); checkbox survives other-panel re-render, resets on replacement; the saved response has none of the display-only keys; CSV panel unchanged; `source:'csv'` stamped; persisted-storage scan |
| T-U | AC-12, 12b, 12c, 13, 13b | `documentNote` banner (incl. with older pending panels), `item`+`reason` rendering, fail-soft and "too long for one pass" messages |
| T-V | AC-17, 17b, 8 | `saveRfqResponse` currency refusal (blank/non-option), `vClr` on open/edit, `vOk` on success (unit asserts `style.borderBottomColor`/`background` reset; span removal is the Playwright item), the dedicated CSV `currency:'usd'` test; the **entire 012 group passes unmodified** |
| T-N | structure | block builder has one definition and one call site per path (source scan); `rfqRunFileImport`'s `.csv` branch byte-identical (hash of the branch text) |

**Mutation tests** (each reverted in a scratch copy; the predicted test must fail; restore): M1 block order swapped (T-S) · M2 R2 reverted (T-R) · M3 signature check removed (T-T) · M4 synchronous Send-clear removed (T-K double-click) · M5 click-time guard removed (T-A) · M6 currency backstop removed (T-V) · M7 `vClr('rfq-cur')` on open removed (T-V) · M8 proposal-removal-on-open removed (T-A) · M9 `rOrdLines` release removed (T-K) · M10 `closeM('ov-ord')` release removed (T-K) · M11 `vOk('rfq-cur')` removed (T-V) · M12 hint-only → `unmatched` removed (T-R) · M13 D8(3) default flipped so missing `costBasis` = `stated` (T-D) · M14 derivation-checkbox gate removed from the render (T-A) · M15 `derivationChecked` guard in `rfqApplyFileProposal` removed (T-A) · M16 exact-decimal comparison replaced by `Math.abs(a-b) < 0.01` (T-P) · M17 ambiguous-separator rule removed (T-P) · M18 `stop_reason` check moved after `JSON.parse` (T-S) · M19 PDF acknowledgement re-check in `rfqSendDocToAI` removed (T-K) · M20 `.csv` branch altered (T-N) · M21 display-only keys not lifted before the `allowed` filter (T-D/T-A diff rows) · M22 R4 type guard removed (T-R) · M23 printed-figure marker rules (`10-12` accepted) (T-P) · M24 cost-dropped discards display fields removed (T-R).

**Real-browser checks (Playwright, scratch copy with `#auth-gate` removed; never guess the password) — mandatory build-gate items:** (a) blank `rfq-cur` after assigning a non-matching value to the real `<select>` yields `selectedIndex -1`/`value ''`, the helper line shows, and a save is refused with the red error; the error clears on re-open (AC-10d2, AC-17b span removal); (b) image checkpoint shows a working `blob:` preview under the real CSP and a PDF shows no preview; (c) a ≥1 MB PNG and a text-layer PDF are read to base64 and the request body is well-formed (network intercepted — **no real API call, no real quote**; use synthetic generated files); (d) screenshots saved to the scratchpad. Accuracy of the model on real quotes is **not** a unit-test question and is not re-measured here.

## 7. Evidence and caveats carried (REQ §10f/§10h(6))
Model choice rests on a **pilot**: 10 distinct real quotes (4 tuned-on, 6 held-out from 5 suppliers; text-layer PDFs only for the held-out set; no scanned quote, no genuine chat screenshot, no tiered-price quote), against an **operator-unverified answer key** (the REQ-D7 step "check the key against originals" was not done); line matching was not measured; the output budget was not re-measured after the last prompt change. The ≥10 target is met by count only. Pilot files and the pilot API key were deleted by the operator. Nothing in this SPEC claims the REQ-D7 bar was met.
**REQ-§10h(4) decision (non-empty `unitBasis` on a `stated` cost):** **not enforced.** A document whose unit sits only in a column header would be over-flagged as `derived`, and the badge would then be ignored (the over-flagging risk the REQ already notes); `unitBasis` is shown when present.
**REQ-§10h(9):** earlier commits on this branch carried real unit prices; per REQ §10g-B6 revisit before any PR is raised.

## 8. Risks and rollback
Rollback is a revert; no data migration. Risks: (1) C12 changes shared `saveRfqResponse()` — a legacy response with a non-option currency now prompts instead of re-saving blank (disclosed); the email-parse path shows only the in-form error on a refused save (REQ §10c-7). (2) The Haiku output budget is unmeasured at 16,384. (3) The `rOrdLines` release means any line add/delete drops a pending file and the operator re-selects it (stated semantics, REQ exit 4). (4) An API 400 for a >100-page PDF or >8000 px image fails soft with a generic message, not a specific one.

## 9. Open questions for spec-gate
(a) Whether PDF-only acknowledgement is right or images should require it too (§C6). (b) Whether revoking the object URL at Send (before the request is built) is an acceptable reading of REQ exit 1. (c) Whether the five-item disclosure should be tailored per kind or stay identical (§C6).

## 10. C15 — documentation and housekeeping (standing checklist)
`AI_SYSTEM_PROMPT` (Import Supplier Quote File accepts PDF/PNG/JPG/WebP; HEIC/GIF/Excel unsupported; PDFs have no inline preview and need an acknowledgement; derived-cost badge and checkbox; always verify prices; "Open pre-filled form"; currency now required at save; no apostrophes in single-quoted strings); `docs/user-guide.md` (the import section: formats, limits incl. the unchecked 100-page/8000 px limits, checkpoint, derived-cost badge, "figure used" vs "printed price", currency rule, what is sent to Anthropic); in-app changelog v2.9.112; the three version strings; `docs/version-history.md`; `CLAUDE.md` (version, test count, a paragraph, sprint row); `STACKD_CONTEXT.md` backlog; `docs/known-gaps.md` (amend `AI-GAP-012`; log REQ §7 gaps (a)–(o)); `docs/requirements-tracker.md`; the Notion mirror (aggregate wording only). `docs/candidates-ai-document-input.md` unchanged. No PR unless the operator asks.

## 11. Self-review (author — NOT independent)
Verified against the live file: `rfqOpenFileImport` `index.html:3925` (accept `index.html:3940`), `rfqCloseFileImport` `index.html:3948`, `rfqRunFileImport` `index.html:3958` (csv check `index.html:3969`), `rfqShowFileImportConfirm` `index.html:3980`, `rfqSendFileToAI` `index.html:3999` (context build `index.html:4008`), `RFQ_FILE_IMPORT_PROMPT` `index.html:4028`, `rfqParseUpdateFromFile` `index.html:4029` (`allowed` `index.html:4055`), `rfqRenderFileImportResults` `index.html:4077`, `rfqApplyFileProposal` `index.html:4140`, `rfqFillRfqFormFields` `index.html:4119`, `openRfqResponse` `index.html:4251` (`rfq-cur` `index.html:4262`, `vClr` `index.html:4271`), `editRfqResponse` `index.html:4275`, `saveRfqResponse` `index.html:4306` (cost check `index.html:4314`), `closeM` `index.html:5761`, `rfqDiffRowsHtml` `index.html:4467`. **Not verified:** the exact `ov-rfq` markup location for the new helper line (found at build); the mock-DOM behaviour of `disabled` toggling on `rfq-doc-send-*`; that the existing 012 test mocks are compatible with H1's defaults (the build-time run is the check); the API facts marked (S) in §2.
