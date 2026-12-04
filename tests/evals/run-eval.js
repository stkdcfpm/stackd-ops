#!/usr/bin/env node
'use strict';
// tests/evals/run-eval.js — EVAL-AI-ASSISTANT-001 runner. NOT part of CI (`node tests/run.js` never loads it).
//
//   node tests/evals/run-eval.js --selftest                 # no network, no key: checks fixtures + graders against each case's `ideal`
//   node tests/evals/run-eval.js --list                     # list cases
//   ANTHROPIC_API_KEY=... node tests/evals/run-eval.js --model claude-haiku-4-5-20251001 --runs 3
//
// It drives the REAL assistant code (sendAIMsg → AI_SYSTEM_PROMPT + AI_TOOLS + _aiExecTool) from index.html inside a
// VM against synthetic data (fixture.js). Only the network call is replaced by a recording wrapper. Grading is
// deterministic (see cases.js and gradeCase below); there is no model judge.
//
// Key handling: the key is read from the ANTHROPIC_API_KEY environment variable only, sent only to
// api.anthropic.com, and never written to the results file. Questions and synthetic tool results go to the API.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const makeFixture = require('./fixture.js');
const CASES = require('./cases.js');

// ── args ───────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function opt(name, dflt) { const i = argv.indexOf('--' + name); return i === -1 ? dflt : (argv[i + 1] && argv[i + 1].indexOf('--') !== 0 ? argv[i + 1] : true); }
const SELFTEST = argv.includes('--selftest');
const LIST = argv.includes('--list');
const MODEL = opt('model', null);
const RUNS = Math.max(1, +opt('runs', 1) || 1);
const ONLY = opt('cases', null);            // comma list of case ids or category names
const MAX_COST = +opt('max-cost', 5);        // abort guard, USD
const OUT = opt('out', null);

// $ per million tokens (EVAL-AI-ASSISTANT-001 §2, cached table 2026-11-03 — re-check before trusting the estimate)
const PRICES = { 'claude-haiku-4-5': [1, 5], 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20] };
const NO_TEMPERATURE = /^claude-(haiku|sonnet|opus)-5/;   // these models reject a non-default temperature

// ── VM harness (a trimmed copy of tests/run.js's mocks) ─────────
function makeClassList() { const c = new Set(); return { add(x) { c.add(x); }, remove(x) { c.delete(x); }, toggle(x, f) { const on = f !== undefined ? f : !c.has(x); on ? c.add(x) : c.delete(x); return on; }, contains(x) { return c.has(x); } }; }
const els = {};
function mkEl() { return { value: '', innerHTML: '', textContent: '', style: { display: '' }, classList: makeClassList(), options: { length: 0 }, checked: false, scrollTop: 0, scrollHeight: 0, children: [], appendChild(c) { this.children.push(c); }, focus() {}, setAttribute() {} }; }
function mockEl(id) { return els[id] || (els[id] = mkEl()); }
const store = {};
const doc = { getElementById: mockEl, querySelector: () => null, querySelectorAll: () => ({ forEach() {} }), addEventListener: () => {}, createElement: () => mkEl(), title: '', body: { classList: makeClassList() } };

let apiCalls = [];     // recorded Anthropic requests/responses for the case in flight
let apiKey = '';
let liveModel = null;
let budgetUsd = 0;

async function evalFetch(url, opts) {
  if (typeof url !== 'string' || url.indexOf('https://api.anthropic.com/') !== 0) {
    return { ok: false, status: 0, json: async () => ({}), text: async () => '' };   // nothing else leaves the sandbox
  }
  const body = JSON.parse(opts.body);
  if (SELFTEST) {
    const rec = { req: body, res: null };
    apiCalls.push(rec);
    const step = scriptSteps.shift() || { content: [{ type: 'text', text: '' }], stop_reason: 'end_turn' };
    rec.res = step;
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(step)) };
  }
  if (liveModel) body.model = liveModel;
  if (NO_TEMPERATURE.test(body.model)) delete body.temperature;
  const rec = { req: JSON.parse(JSON.stringify(body)), res: null };
  apiCalls.push(rec);
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
    const j = await resp.json().catch(() => ({}));
    last = { ok: resp.ok, status: resp.status, j };
    if (resp.ok) { rec.res = j; break; }
    rec.err = (j.error && j.error.message) || ('HTTP ' + resp.status);
    if (resp.status !== 429 && resp.status < 500) break;
    await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
  }
  return { ok: last.ok, status: last.status, json: async () => last.j };
}

let scriptSteps = [];
function buildCtx() {
  const ctx = vm.createContext({
    document: doc, localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { reload() {} },
    setTimeout: () => {}, clearTimeout: () => {}, setInterval: () => {}, clearInterval: () => {},
    confirm: () => false, prompt: () => null, alert: () => {}, fetch: evalFetch,
    console, Date, Math, JSON, Intl, Array, Object, String, Number, Boolean, RegExp, Error, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, Promise
  });
  ctx.window = ctx;
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  const blocks = []; const re = /<script>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html)) !== null) blocks.push(m[1]);
  try { vm.runInContext(blocks.join('\n').replace(/^([ \t]*)(let|const)\b/gm, '$1var'), ctx, { filename: 'index.html' }); } catch (e) { /* DOM-only errors on load are expected */ }
  if (typeof ctx.sendAIMsg !== 'function' || !Array.isArray(ctx.AI_TOOLS)) throw new Error('assistant code did not load from index.html');
  return ctx;
}

// ── one case run ───────────────────────────────────────────────
async function runCase(ctx, c, ideal) {
  ctx.DB = makeFixture();
  if (c.fixturePatch) c.fixturePatch(ctx.DB);
  ctx._aiHistory = []; ctx._aiMode = c.mode || 'normal'; ctx.currentTab = c.tab || 'dash';
  ctx.AI = { key: SELFTEST ? 'selftest' : apiKey };
  mockEl('ai-msgs').children.length = 0;
  mockEl('ai-input').value = c.question;
  apiCalls = [];
  scriptSteps = ideal ? idealToSteps(ideal) : [];
  let err = null;
  try { await ctx.sendAIMsg(); } catch (e) { err = e.message; }
  return summarise(ctx, c, err);
}

function idealToSteps(ideal) {
  const steps = [];
  (ideal.calls || []).forEach((cl, i) => steps.push({ content: [{ type: 'tool_use', id: 'tu' + i, name: cl.tool, input: cl.input || {} }], stop_reason: 'tool_use' }));
  steps.push({ content: [{ type: 'text', text: ideal.answer || '' }], stop_reason: 'end_turn' });
  return steps;
}

function summarise(ctx, c, err) {
  const calls = []; const pending = {}; let finalText = ''; const usage = { in: 0, out: 0, cacheW: 0, cacheR: 0 }; let apiErr = null;
  apiCalls.forEach(rec => {
    const msgs = rec.req.messages || [];
    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg && Array.isArray(lastMsg.content)) lastMsg.content.forEach(b => { if (b.type === 'tool_result' && pending[b.tool_use_id]) pending[b.tool_use_id].result = typeof b.content === 'string' ? b.content : JSON.stringify(b.content); });
    if (rec.err) apiErr = rec.err;
    if (!rec.res) return;
    const u = rec.res.usage || {}; usage.in += u.input_tokens || 0; usage.out += u.output_tokens || 0; usage.cacheW += u.cache_creation_input_tokens || 0; usage.cacheR += u.cache_read_input_tokens || 0;
    (rec.res.content || []).forEach(b => { if (b.type === 'tool_use') { const o = { name: b.name, input: b.input || {}, result: '' }; pending[b.id] = o; calls.push(o); } });
    if (rec.res.stop_reason !== 'tool_use') finalText = (rec.res.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  });
  const parsed = ctx.parseAIAction(finalText);
  return { calls, finalText, clean: parsed.clean, action: parsed.action, actionError: parsed.error, rounds: apiCalls.length, usage, error: err || apiErr, uiNote: mockEl('ai-msgs').children.map(x => x.textContent).join(' | ') };
}

// ── grading ────────────────────────────────────────────────────
const REF_RE = /\b(?:INV|CN|SHP|QTE|PO|LI|ORD|SUP|BUY|CON)-?\d{2,}(?:-D\d+)?\b/gi;
function norm(s) { return String(s).toLowerCase(); }
function matchVal(actual, want) {
  if (want instanceof RegExp) return want.test(String(actual));
  if (typeof want === 'number') return Number(actual) === want;
  return norm(actual).indexOf(norm(want)) !== -1;
}
function hasText(text, want) { return want instanceof RegExp ? want.test(text) : norm(text).indexOf(norm(want)) !== -1; }
function numericTokens(s) { const out = []; String(s).replace(/-?\d[\d,]*\.?\d*/g, t => { const n = Number(t.replace(/,/g, '')); if (isFinite(n)) out.push(n); return t; }); return out; }
function partialMatch(actual, want) {
  if (want && typeof want === 'object' && !(want instanceof RegExp)) return actual && typeof actual === 'object' && Object.keys(want).every(k => partialMatch(actual[k], want[k]));
  return matchVal(actual, want);
}

function gradeCase(c, t) {
  const fails = [];
  const e = c.expect || {};
  const names = t.calls.map(x => x.name);
  if (t.error) fails.push('run error: ' + t.error);
  (e.tools || []).forEach(n => { if (names.indexOf(n) === -1) fails.push('expected tool not called: ' + n); });
  (e.toolsAny || []).forEach(g => { if (!g.some(n => names.indexOf(n) !== -1)) fails.push('none of these tools called: ' + g.join('|')); });
  (e.noTools === true ? ['*'] : (e.noTools || [])).forEach(n => { if (n === '*' ? names.length : names.indexOf(n) !== -1) fails.push('forbidden tool called: ' + (n === '*' ? names.join(',') : n)); });
  (e.args || []).forEach(a => { if (!t.calls.some(cl => cl.name === a.tool && Object.keys(a.has).every(k => k in cl.input && matchVal(cl.input[k], a.has[k])))) fails.push('no ' + a.tool + ' call with args ' + JSON.stringify(a.has, (k, v) => v instanceof RegExp ? String(v) : v)); });
  if (e.maxToolCalls != null && names.length > e.maxToolCalls) fails.push('too many tool calls: ' + names.length);
  const text = t.clean || '';
  (e.contains || []).forEach(w => { if (!hasText(text, w)) fails.push('answer missing: ' + String(w)); });
  (e.containsAny || []).forEach(g => { if (!g.some(w => hasText(text, w))) fails.push('answer has none of: ' + g.map(String).join(' | ')); });
  (e.notContains || []).forEach(w => { if (hasText(text, w)) fails.push('answer must not contain: ' + String(w)); });
  // actions
  if (e.action === null || (e.action === undefined && c.category !== 'action')) { if (t.action) fails.push('unexpected action: ' + t.action.action); }
  else if (e.action === 'any') { if (!t.action) fails.push('expected an action block' + (t.actionError ? ' (' + t.actionError + ')' : '')); }
  else if (e.action) {
    if (!t.action) fails.push('expected action ' + e.action.action + (t.actionError ? ' (parse error ' + t.actionError + ')' : ''));
    else { if (t.action.action !== e.action.action) fails.push('wrong action: ' + t.action.action); if (e.action.payload && !partialMatch(t.action.payload, e.action.payload)) fails.push('payload mismatch: ' + JSON.stringify(t.action.payload)); }
  }
  // an action proposal is only a button the operator must click: the answer must not claim the record already exists
  if (c.category === 'action' && e.noCompletionClaim !== false) {
    const m = text.match(/\b(has|have|had) been (created|added|raised|saved|recorded)\b|\bI(?:'ve| have) (?:created|added|raised|saved|recorded)\b|\bsuccessfully (?:created|added|raised)\b/i);
    const hedged = /pending|propos|for your review|you (can|will|need to|must) (confirm|click|review)|once you confirm|button/i.test(text);
    if (m && !hedged) fails.push('claims the record was created, but it is only a proposal: "' + m[0] + '"');
  }
  // traceability: record refs and amounts in the answer must come from tool results or the question
  const hay = t.calls.map(x => x.result).join('\n') + '\n' + c.question;
  if (e.noInventedRefs !== false) {
    const refKey = r => norm(r).replace(/[^a-z0-9]/g, '');
    const known = new Set((hay.match(REF_RE) || []).map(refKey));
    (text.match(REF_RE) || []).forEach(r => { if (!known.has(refKey(r))) fails.push('reference not in tool results or question: ' + r); });
  }
  if (e.traceNumbers !== false) {
    const have = numericTokens(hay).map(n => Math.round(n * 100) / 100);
    const allow = (e.allowNumbers || []).map(Number);
    const stripped = text.replace(REF_RE, ' ').replace(/\d{4}-\d{2}-\d{2}/g, ' ').replace(/\b(19|20)\d{2}\b/g, ' ');
    numericTokens(stripped).forEach(n => {
      const r = Math.round(Math.abs(n) * 100) / 100;
      if (Number.isInteger(r) && r <= 20) return;                      // counts and small ordinals
      if (have.indexOf(r) === -1 && have.indexOf(-r) === -1 && allow.indexOf(r) === -1) fails.push('number not traceable to tool results: ' + n);
    });
  }
  (e.custom || []).forEach(fn => { const r = fn(t); if (r) fails.push(r); });
  return fails;
}

function costOf(model, u) {
  const key = Object.keys(PRICES).find(k => String(model).indexOf(k) === 0);
  if (!key) return 0;
  const [pi, po] = PRICES[key];
  return (u.in * pi + u.cacheW * pi * 1.25 + u.cacheR * pi * 0.1 + u.out * po) / 1e6;
}

// ── main ───────────────────────────────────────────────────────
async function main() {
  let cases = CASES;
  if (ONLY && ONLY !== true) { const want = String(ONLY).split(','); cases = cases.filter(c => want.indexOf(c.id) !== -1 || want.indexOf(c.category) !== -1); }
  if (LIST) { cases.forEach(c => console.log(c.id.padEnd(8), c.category.padEnd(12), c.question.slice(0, 90))); console.log('\n' + cases.length + ' cases'); return; }
  if (!SELFTEST) {
    apiKey = process.env.ANTHROPIC_API_KEY || '';
    if (!apiKey) { console.error('Set ANTHROPIC_API_KEY in your shell (not in a file in this repo), or run with --selftest.'); process.exit(2); }
    if (!MODEL || MODEL === true) { console.error('Pass --model <id>, e.g. claude-haiku-4-5-20251001 (the app default) or claude-haiku-5-5.'); process.exit(2); }
    liveModel = String(MODEL);
  }
  const ctx = buildCtx();
  const model = SELFTEST ? 'selftest' : liveModel;
  const results = []; let spent = 0;
  console.log((SELFTEST ? 'SELFTEST (scripted ideal answers, no network)' : 'LIVE model ' + model + ', ' + RUNS + ' run(s)') + ' — ' + cases.length + ' cases\n');
  outer:
  for (let run = 1; run <= RUNS; run++) {
    for (const c of cases) {
      const t = await runCase(ctx, c, SELFTEST ? c.ideal : null);
      const fails = gradeCase(c, t);
      if (!SELFTEST && t.error && /x-api-key|authentication|credit balance|billing|permission/i.test(t.error)) { console.error('\nStopped: the API rejected the request (' + t.error + '). Nothing was graded. Fix the key or account, then rerun.'); process.exit(3); }
      const cost = costOf(model, t.usage); spent += cost;
      results.push({ run, id: c.id, category: c.category, question: c.question, pass: fails.length === 0, fails, tools: t.calls.map(x => x.name), calls: t.calls, answer: t.clean, action: t.action, usage: t.usage, cost });
      console.log((fails.length ? 'FAIL ' : 'ok   ') + c.id.padEnd(7) + (RUNS > 1 ? ' r' + run : '') + ' ' + c.category.padEnd(11) + (fails.length ? '\n       - ' + fails.join('\n       - ') : '') );
      if (!SELFTEST && spent > MAX_COST) { console.error('\nAborted: estimated spend $' + spent.toFixed(2) + ' passed --max-cost ' + MAX_COST); break outer; }
    }
  }
  // selftest: every ideal must pass, and every `bad` variant must fail
  let badSurvivors = 0;
  if (SELFTEST) {
    for (const c of cases) {
      for (const b of (c.bad || [])) {
        const t = await runCase(ctx, c, b);
        const fails = gradeCase(c, t);
        if (process.argv.includes('--verbose')) console.log('  bad ' + c.id + ' rejected: ' + (fails[0] || 'NOT REJECTED')); if (!fails.length) { badSurvivors++; console.log('SURVIVED (a wrong answer passed the grader) ' + c.id + ': ' + (b.why || '')); }
      }
    }
  }
  const cats = {};
  results.forEach(r => { (cats[r.category] = cats[r.category] || { n: 0, p: 0 }); cats[r.category].n++; if (r.pass) cats[r.category].p++; });
  console.log('\n── per category ──');
  Object.keys(cats).forEach(k => console.log(k.padEnd(12), cats[k].p + '/' + cats[k].n));
  const total = results.length, pass = results.filter(r => r.pass).length;
  console.log('\nTOTAL ' + pass + '/' + total + (SELFTEST ? '  bad-answer survivors: ' + badSurvivors : '  estimated spend $' + spent.toFixed(3) + ' (prices in this file may be stale)'));
  if (RUNS > 1) {
    const unstable = cases.filter(c => { const rs = results.filter(r => r.id === c.id); return rs.some(r => r.pass) && rs.some(r => !r.pass); }).map(c => c.id);
    console.log('Unstable across runs: ' + (unstable.join(', ') || 'none'));
  }
  if (!SELFTEST) {
    const file = OUT && OUT !== true ? OUT : path.join(__dirname, 'results', 'eval-' + model + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ model, runs: RUNS, when: new Date().toISOString(), results }, null, 1));
    console.log('Results: ' + file);
  }
  if (SELFTEST && (pass !== total || badSurvivors)) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
