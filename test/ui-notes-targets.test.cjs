'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'apps/client/src/pages/leaderboards.ts'), 'utf8');
assert.match(src, /const boardSummary = t\.summary/);
assert.match(src, /replace\(\/\\bweek\['’\]s\\b\/i, 'all-time'\)/);
console.log('games ui-notes-targets: pass');
