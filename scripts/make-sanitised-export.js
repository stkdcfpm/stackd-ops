#!/usr/bin/env node
/*
 * make-sanitised-export.js — build a cleaned, single-commit copy of the committed
 * repo for an external reviewer (e.g. the v3.0 architect).
 *
 *   node scripts/make-sanitised-export.js --out <dir> [options]
 *
 * It NEVER modifies this repository. It reads committed files only (git archive HEAD,
 * so uncommitted edits and untracked files are never included) and writes to --out,
 * which must be outside the repo. No git history is carried over.
 *
 * Options
 *   --out <dir>        required; must not exist or must be empty; must be outside the repo
 *   --terms <file>     local file of real names/amounts to replace (see below). Default:
 *                      ./.sanitise-terms.local if present. NEVER commit this file.
 *   --names-from <f>  a Stackd JSON backup (Settings > Backup). Real supplier/buyer/contact
 *                      names, companies, e-mails and phones in it become replacement rules
 *                      automatically (nothing is printed; the file is only read, never copied).
 *   --keep-strategy    keep sections wrapped in SCRUB:BEGIN/END comments (default: removed)
 *   --init-git         git init the export and make one commit with a neutral identity
 *   --run-tests        run `node tests/run.js` inside the export and report the result
 *   --allow-dirty      do not stop if the working tree has uncommitted changes
 *
 * Terms file format (one rule per line, '#' comments allowed):
 *     real text => replacement text
 *     real text            (no arrow: replaced with "[redacted]")
 *   Matching is case-insensitive and literal. This file holds your real customer/supplier
 *   names, invoice references and amounts, so it is git-ignored and must stay local —
 *   this script is committed to a PUBLIC repo and must not embed any of them itself.
 *
 * Exit codes: 0 clean, 1 usage/error, 2 export written but residual findings remain.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');

// ---- arguments -------------------------------------------------------------
const args = process.argv.slice(2);
function flag(n) { return args.indexOf(n) !== -1; }
function opt(n) { const i = args.indexOf(n); return i === -1 ? null : args[i + 1]; }
function die(m) { console.error('ERROR: ' + m); process.exit(1); }

const outArg = opt('--out');
if (!outArg) die('--out <dir> is required');
const OUT = path.resolve(outArg);
if (OUT === REPO || OUT.startsWith(REPO + path.sep)) die('--out must be outside the repository');
if (fs.existsSync(OUT) && fs.readdirSync(OUT).length) die('--out exists and is not empty: ' + OUT);

const KEEP_STRATEGY = flag('--keep-strategy');
const termsPath = opt('--terms') || (fs.existsSync(path.join(REPO, '.sanitise-terms.local')) ? path.join(REPO, '.sanitise-terms.local') : null);

function git(a, o) { return execFileSync('git', a, Object.assign({ cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }, o || {})); }
if (!flag('--allow-dirty') && git(['status', '--porcelain']).trim()) {
  die('working tree has uncommitted changes; the export uses committed files only. Commit/stash them or pass --allow-dirty.');
}

// ---- policy ----------------------------------------------------------------
// Paths removed outright from the export.
const EXCLUDE = [
  /^CNAME$/,                        // production custom domain
  /^\.github\/workflows\/preview-/, // deploy plumbing that references org secrets/repos
  /^vendor\//,                      // third-party minified code: not scanned, not needed to review
];
// Text files we rewrite/scan. Everything else is copied untouched.
const TEXT_EXT = /\.(md|js|html|sql|json|yml|yaml|txt|gs|css)$/i;
// Emails on these domains are treated as synthetic and left alone.
function safeEmailDomain(d) {
  d = d.toLowerCase();
  return d === 'example.com' || d === 'example.org' || d === 'test.com' || d === 'x.com' ||
         d === 'q.com' || d === 'a.com' || d.endsWith('.example') || d === 'localhost';
}
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
// Built-in generic defaults that ship in the app's source. Real values come from the terms file.
const BUILTIN = [
  [/Brighton, UK/g, 'Example City, UK'],
];
// Invoice-number-shaped references: rewritten in prose docs only (tests/code use synthetic ones).
const DOC_PATHS = /^(docs\/|CLAUDE\.md$|STACKD_CONTEXT\.md$|README\.md$)/;
const INV_REF_RE = /\bINV1\d{4}\b/g;
const MONEY_RE = /\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d{3,}\.\d{2}/g; // flagged, not rewritten
const STRATEGY_RE = /<!--\s*SCRUB:BEGIN[^>]*-->[\s\S]*?<!--\s*SCRUB:END[^>]*-->/g;

// ---- terms file ------------------------------------------------------------
const terms = [];
if (termsPath && !fs.existsSync(termsPath)) die('terms file not found: ' + termsPath + ' (create it first: one "real text => replacement" rule per line, or omit --terms)');
if (termsPath) {
  fs.readFileSync(termsPath, 'utf8').split(/\r?\n/).forEach(function (line) {
    line = line.trim();
    if (!line || line[0] === '#') return;
    const i = line.indexOf('=>');
    const from = (i === -1 ? line : line.slice(0, i)).trim();
    const to = i === -1 ? '[redacted]' : line.slice(i + 2).trim();
    if (from) terms.push({ from: from, to: to, re: new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') });
  });
}

// Derive name rules from a Stackd JSON backup (sup / buy / con records).
const namesFrom = opt('--names-from');
let derived = 0;
if (namesFrom) {
  const nf = path.resolve(namesFrom);
  if (!fs.existsSync(nf)) die('--names-from file not found: ' + nf);
  if (nf === REPO || nf.startsWith(REPO + path.sep)) die('--names-from file must be outside the repository');
  let snap; try { snap = JSON.parse(fs.readFileSync(nf, 'utf8')); } catch (e) { die('--names-from is not valid JSON: ' + e.message); }
  const seen = {}, found = [];
  [['sup', 'Supplier'], ['buy', 'Buyer'], ['con', 'Contact']].forEach(function (pair) {
    (Array.isArray(snap[pair[0]]) ? snap[pair[0]] : []).forEach(function (rec, i) {
      ['name', 'company', 'contact', 'email', 'phone'].forEach(function (f) {
        const v = String((rec && rec[f]) || '').trim();
        const key = v.toLowerCase();
        if (v.length < 4 || seen[key] || key.indexOf('example') !== -1) return;
        seen[key] = 1;
        found.push({ from: v, to: pair[1] + ' ' + (i + 1) + (f === 'name' ? '' : ' ' + f) });
      });
    });
  });
  // longest first, so an e-mail is replaced before a name that appears inside it
  found.sort(function (a, b) { return b.from.length - a.from.length; });
  found.forEach(function (t) {
    terms.push({ from: t.from, to: t.to, re: new RegExp(t.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') });
    derived++;
  });
}

// ---- export ----------------------------------------------------------------
fs.mkdirSync(OUT, { recursive: true });
const tar = execFileSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: REPO, maxBuffer: 512 * 1024 * 1024 });
execFileSync('tar', ['-x', '-C', OUT], { input: tar });

function walk(dir, base) {
  let r = [];
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) r = r.concat(walk(path.join(dir, e.name), rel)); else r.push(rel);
  });
  return r;
}

const stats = { files: 0, removed: 0, emails: 0, terms: 0, invRefs: 0, builtins: 0, strategy: 0 };
walk(OUT, '').forEach(function (rel) {
  const full = path.join(OUT, rel);
  if (EXCLUDE.some(function (re) { return re.test(rel); })) { fs.rmSync(full); stats.removed++; return; }
  stats.files++;
  if (!TEXT_EXT.test(rel)) return;
  let s = fs.readFileSync(full, 'utf8'), before = s;

  if (!KEEP_STRATEGY && /\.md$/i.test(rel)) {
    s = s.replace(STRATEGY_RE, function () { stats.strategy++; return '*[Commercial-strategy section removed from this export.]*'; });
  }
  terms.forEach(function (t) { s = s.replace(t.re, function () { stats.terms++; return t.to; }); });
  s = s.replace(EMAIL_RE, function (m, dom) {
    if (safeEmailDomain(dom)) return m;
    stats.emails++; return 'redacted@example.com';
  });
  BUILTIN.forEach(function (b) { s = s.replace(b[0], function () { stats.builtins++; return b[1]; }); });
  if (DOC_PATHS.test(rel)) s = s.replace(INV_REF_RE, function () { stats.invRefs++; return 'INV-XXXXX'; });

  if (s !== before) fs.writeFileSync(full, s);
});

// ---- residual scan ---------------------------------------------------------
const findings = [];
walk(OUT, '').forEach(function (rel) {
  if (!TEXT_EXT.test(rel)) return;
  const s = fs.readFileSync(path.join(OUT, rel), 'utf8');
  let m; EMAIL_RE.lastIndex = 0;
  while ((m = EMAIL_RE.exec(s))) if (!safeEmailDomain(m[1])) findings.push([rel, 'email on non-synthetic domain']);
  terms.forEach(function (t) { t.re.lastIndex = 0; if (t.re.test(s)) findings.push([rel, 'term from terms file still present']); });
  if (DOC_PATHS.test(rel)) {
    // ignore figures that are your own replacement targets (already sanitised)
    const money = (s.match(MONEY_RE) || []).filter(function (m) {
      const digits = m.replace('$', '');
      return !terms.some(function (t) { return t.to.indexOf(digits) !== -1; });
    });
    if (money.length) findings.push([rel, money.length + ' dollar amount(s) in prose not covered by your terms file — review by hand']);
  }
  if (/sk-ant-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{30,}\./.test(s)) findings.push([rel, 'looks like an API key / JWT']);
});

if (flag('--init-git')) {
  const id = ['-c', 'user.name=Stackd Export', '-c', 'user.email=export@example.invalid'];
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: OUT });
  execFileSync('git', ['add', '-A'], { cwd: OUT });
  execFileSync('git', id.concat(['commit', '-q', '-m', 'Sanitised export (no history)']), { cwd: OUT });
}

let testResult = 'not run';
if (flag('--run-tests')) {
  try {
    const o = execFileSync('node', ['tests/run.js'], { cwd: OUT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    testResult = (o.trim().split('\n').slice(-3).join(' | '));
  } catch (e) {
    testResult = 'FAILED (exit ' + e.status + '): ' + String(e.stdout || '').trim().split('\n').slice(-3).join(' | ');
  }
}

// ---- report ----------------------------------------------------------------
console.log('Sanitised export written to ' + OUT);
console.log('  files kept: ' + stats.files + ', removed: ' + stats.removed);
console.log('  strategy sections removed: ' + (KEEP_STRATEGY ? '0 (kept: --keep-strategy)' : stats.strategy));
console.log('  emails replaced: ' + stats.emails + ', invoice refs replaced: ' + stats.invRefs +
            ', built-in defaults replaced: ' + stats.builtins);
console.log('  names derived from backup: ' + (namesFrom ? derived : 'n/a (no --names-from)'));
console.log('  terms file: ' + (termsPath ? terms.length + ' rule(s), ' + stats.terms + ' replacement(s)' : 'NONE (real names/amounts are NOT covered — add .sanitise-terms.local)'));
console.log('  tests in export: ' + testResult);
if (findings.length) {
  console.log('\nRESIDUAL FINDINGS (' + findings.length + ') — fix before sharing:');
  const seen = {};
  findings.forEach(function (f) { const k = f[0] + ' :: ' + f[1]; if (!seen[k]) { seen[k] = 1; console.log('  - ' + k); } });
  process.exit(2);
}
console.log('\nNo residual findings from the automated scan. This does NOT replace reading the export:');
console.log('  grep it for supplier/buyer names and amounts you know, and skim docs/ and CLAUDE.md.');
