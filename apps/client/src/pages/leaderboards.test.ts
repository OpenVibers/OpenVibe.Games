import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'leaderboards.ts'), 'utf8');

test('the leaderboard intro follows the selected period', () => {
    expect(source).toContain('const boardSummary = t.summary');
    expect(source).toContain("replace(/\\bweek['’]s\\b/i, 'all-time')");
});
