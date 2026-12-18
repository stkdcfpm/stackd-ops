#!/usr/bin/env node
/*
 * fpm-buyer-aggregates.js — aggregate-only view of a Stackd JSON backup for
 * customer/market strategy work. Read-only; writes nothing; prints ONLY aggregates.
 *
 *   node scripts/fpm-buyer-aggregates.js <Stackd-Backup-....json>
 *   OR paste this whole file into the browser console while logged in to the app
 *   (reads the live in-memory data; nothing leaves the browser, nothing is written).
 *
 * Privacy: buyers are shown as "Buyer 1..N" (ranked by revenue), never by name; no invoice
 * numbers, supplier names or contact data are printed. The repo is PUBLIC: keep the backup
 * file out of it (a *.backup.json name or Stackd-*.json is git-ignored) and paste only this
 * script's OUTPUT into chat, after reading it yourself.
 *
 * Approximations (this is a strategy view, NOT the accounting figures in the portal):
 *  - revenue = sum(qty x unit price) of invoice line items, before tax and charges, as
 *    recorded in the invoice's own currency; currencies are NOT converted (a warning prints
 *    if more than one is present, and each currency is reported separately).
 *  - cost = qty x line unitCost, else qty x the linked catalogue item's cost; lines with no
 *    cost basis are counted as "no cost" and EXCLUDED from margin (reported as coverage).
 *  - excluded: demo records, credit notes / goodwill credits, Cancelled and Draft invoices.
 */
(function () {
'use strict';
var snap;
if (typeof process !== 'undefined' && process.argv && process.argv[2]) snap = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
else if (typeof DB !== 'undefined') snap = { inv: DB.inv, li: DB.li, buy: DB.buy }; // pasted into the app's browser console
else { console.error('usage: node scripts/fpm-buyer-aggregates.js <backup.json>  (or paste into the app console)'); return; }
const inv = snap.inv || [], li = snap.li || [], buy = snap.buy || [];
const liById = {}; li.forEach(x => { liById[x.id] = x; });
const isCN = i => i.type === 'credit_note' || i.type === 'goodwill_credit' || (!i.type && /^CN/i.test(i.num || ''));
const keep = inv.filter(i => !i._demo && !isCN(i) && !/^(cancelled|draft)$/i.test(i.status || ''));

const r2 = n => Math.round(n * 100) / 100;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 + '%' : 'n/a');
const catOf = l => { const c = liById[l.lid]; return (c && (c.cat || c.category || c.type)) || 'uncategorised'; };

const rows = [];
keep.forEach(i => {
  let rev = 0, cost = 0, costedRev = 0, lines = 0, noCost = 0;
  const byCat = {}, byDesc = {};
  (i.lineItems || []).forEach(l => {
    const lr = (+l.qty || 0) * (+l.up || 0);
    if (!lr) return;
    lines++; rev += lr;
    const cat = catOf(l);
    byCat[cat] = byCat[cat] || { rev: 0, cost: 0, costedRev: 0 };
    byCat[cat].rev += lr;
    const unit = +l.unitCost > 0 ? +l.unitCost : (liById[l.lid] && +liById[l.lid].cost > 0 ? +liById[l.lid].cost : 0);
    const dk = String(l.desc || '(no description)').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 40);
    byDesc[dk] = byDesc[dk] || { rev: 0, cost: 0, costedRev: 0, qty: 0 };
    byDesc[dk].rev += lr; byDesc[dk].qty += (+l.qty || 0);
    if (l.lineType === 'pass-through' || l.lineType === 'charge') { noCost++; return; }
    if (unit > 0) {
      const lc = (+l.qty || 0) * unit;
      cost += lc; costedRev += lr; byCat[cat].cost += lc; byCat[cat].costedRev += lr; byDesc[dk].cost += lc; byDesc[dk].costedRev += lr;
    } else noCost++;
  });
  if (!rev) return;
  rows.push({ buyer: i.buyerId || ('name:' + (i.buyer || i.cust || '?')), cur: (i.cur || 'USD').toUpperCase(),
    date: i.date || '', rev, cost, costedRev, lines, noCost, byCat, dest: i.pod || i.dest || i.destination || '', coo: i.coo || '', byDesc: byDesc });
});

console.log('Invoices analysed: ' + rows.length + ' (of ' + inv.length + ' records; demo/credit/cancelled/draft excluded)');
const curs = [...new Set(rows.map(r => r.cur))];
if (curs.length > 1) console.log('WARNING: mixed currencies ' + curs.join(', ') + ' — reported separately, not converted.');
if (rows.length < 10) console.log('NOTE: n < 10 invoices — treat every percentage below as an anecdote, not a pattern.');

curs.forEach(cur => {
  const R = rows.filter(r => r.cur === cur);
  const rev = R.reduce((s, r) => s + r.rev, 0);
  const cost = R.reduce((s, r) => s + r.cost, 0), cRev = R.reduce((s, r) => s + r.costedRev, 0);
  console.log('\n=== ' + cur + ' ===');
  console.log('Invoices: ' + R.length + ' | Revenue (ex tax/charges): ' + r2(rev) + ' | Avg order: ' + r2(rev / R.length) +
    ' | Median order: ' + r2(R.map(r => r.rev).sort((a, b) => a - b)[Math.floor(R.length / 2)]));
  console.log('Margin on costed lines: ' + pct(cRev - cost, cRev) + ' (costed lines cover ' + pct(cRev, rev) + ' of revenue)');

  const byBuyer = {};
  R.forEach(r => { (byBuyer[r.buyer] = byBuyer[r.buyer] || []).push(r); });
  const buyers = Object.values(byBuyer).sort((a, b) => b.reduce((s, r) => s + r.rev, 0) - a.reduce((s, r) => s + r.rev, 0));
  console.log('\nBuyer concentration (' + buyers.length + ' distinct buyers):');
  buyers.forEach((b, n) => {
    const br = b.reduce((s, r) => s + r.rev, 0), bc = b.reduce((s, r) => s + r.cost, 0), bcr = b.reduce((s, r) => s + r.costedRev, 0);
    const dates = b.map(r => r.date).filter(Boolean).sort();
    console.log('  Buyer ' + (n + 1) + ': ' + b.length + ' invoice(s), ' + pct(br, rev) + ' of revenue, margin ' + pct(bcr - bc, bcr) +
      (dates.length ? ', ' + dates[0] + ' → ' + dates[dates.length - 1] : ''));
  });
  const rep = buyers.filter(b => b.length > 1).length;
  console.log('Repeat buyers (2+ invoices): ' + rep + ' of ' + buyers.length + ' | one-off: ' + (buyers.length - rep));
  const top = buyers.length ? buyers[0].reduce((s, r) => s + r.rev, 0) : 0;
  console.log('Largest buyer share of revenue: ' + pct(top, rev));

  const cats = {};
  R.forEach(r => Object.keys(r.byCat).forEach(c => {
    cats[c] = cats[c] || { rev: 0, cost: 0, costedRev: 0 };
    cats[c].rev += r.byCat[c].rev; cats[c].cost += r.byCat[c].cost; cats[c].costedRev += r.byCat[c].costedRev;
  }));
  console.log('\nBy product category (catalogue category; blank = uncategorised):');
  Object.keys(cats).sort((a, b) => cats[b].rev - cats[a].rev).forEach(c =>
    console.log('  ' + c + ': ' + pct(cats[c].rev, rev) + ' of revenue, margin ' + pct(cats[c].costedRev - cats[c].cost, cats[c].costedRev)));
});

const descs = {};
rows.forEach(r => Object.keys(r.byDesc).forEach(d => {
  const x = descs[d] = descs[d] || { rev: 0, cost: 0, costedRev: 0, qty: 0 };
  const y = r.byDesc[d]; x.rev += y.rev; x.cost += y.cost; x.costedRev += y.costedRev; x.qty += y.qty;
}));
const totRev = rows.reduce((s, r) => s + r.rev, 0);
console.log('\nBy line description (top 15; REVIEW before pasting — descriptions are free text):');
Object.keys(descs).sort((a, b) => descs[b].rev - descs[a].rev).slice(0, 15).forEach(d =>
  console.log('  "' + d + '": ' + pct(descs[d].rev, totRev) + ' of revenue, qty ' + descs[d].qty + ', margin ' + pct(descs[d].costedRev - descs[d].cost, descs[d].costedRev)));
const dests = {}; rows.forEach(r => { const d = (r.dest || 'unknown').trim() || 'unknown'; dests[d] = (dests[d] || 0) + 1; });
console.log('\nDestinations (invoice count, from Port of Discharge): ' + Object.keys(dests).map(d => d + ' ' + dests[d]).join(', '));
console.log('Buyer records in backup: ' + buy.length + ' (incl. the Ad-Hoc placeholder)');
})();
