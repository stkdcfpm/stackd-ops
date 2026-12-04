'use strict';
// Prints the answers for failed cases from the newest results file (or the file given as argv[2]).
// Usage: node tests/evals/show-failures.js [results.json] [caseId,caseId]
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, 'results');
const file = process.argv[2] && process.argv[2].endsWith('.json') ? process.argv[2] : path.join(dir, fs.readdirSync(dir).sort().pop());
const only = (process.argv[3] || (process.argv[2] && !process.argv[2].endsWith('.json') ? process.argv[2] : '')).split(',').filter(Boolean);
const r = JSON.parse(fs.readFileSync(file, 'utf8'));
r.results.filter(x => !x.pass && (!only.length || only.indexOf(x.id) !== -1)).forEach(x => {
  console.log('\n=== ' + x.id + ' run ' + x.run + ' | tools: ' + x.tools.join(',') + '\nWHY: ' + x.fails.join(' ; ') + '\n' + x.answer + (x.action ? '\nACTION: ' + JSON.stringify(x.action) : ''));
});
