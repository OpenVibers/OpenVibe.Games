/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'leaderboards.ts'), 'utf8');
const page = readFileSync(join(here, '../../leaderboards.html'), 'utf8');

test('the leaderboard intro follows the selected period', () => {
    expect(source).toContain('const boardSummary = t.summary');
    expect(source).toContain("replace(/\\bweek['’]s\\b/i, 'all-time')");
});

const TITLES = {
    titles: [
        { id: 'salvage-rush', name: 'Salvage Rush', boards: [{ id: 'best', name: 'Best round', kind: 'best' }] },
        { id: 'vibe-heroes', name: 'Vibe Heroes', boards: [{ id: 'stage', name: 'Furthest stage', kind: 'best' }] },
    ],
};
const SEASON = { id: 'winter-2027', first: '2027-01-04', last: '2027-03-28', titles: ['salvage-rush', 'scraplandia'] };

/** Opens the page with its real markup and script; `season` is what /api/v1/play/season answers. */
async function open(season: typeof SEASON | null, search = '?game=salvage-rush') {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url);
        const body = url === '/api/v1/play/titles'
            ? TITLES
            : url === '/api/v1/play/season'
                ? { season }
                : { page: 1, pages: 1, total: 1, entries: [{ rank: 1, name: url.includes('season=in') ? 'Ash' : 'Kim', score: 7, signed_in: true }] };
        return new Response(JSON.stringify(body), { status: 200 });
    });
    history.replaceState(null, '', `/leaderboards${search}`);
    document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(page)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');
    vi.resetModules();
    await import('./leaderboards.js');
    await vi.waitFor(() => expect(document.querySelector('#entries tr')).not.toBeNull());
    return asked;
}

const seasonTabs = () => document.getElementById('season-tabs') as HTMLElement;
const button = (side: string) => seasonTabs().querySelector<HTMLButtonElement>(`button[data-season="${side}"]`)!;

afterEach(() => vi.unstubAllGlobals());

test('without a season the season filter stays hidden and boards are read as before', async () => {
    const asked = await open(null);
    expect(seasonTabs().hidden).toBe(true);
    expect(asked.filter((u) => u.includes('/boards/'))).toEqual(['/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1']);
});

test('with a season the page reads only that season, or only the scores outside it', async () => {
    const asked = await open(SEASON);
    expect(seasonTabs().hidden).toBe(false);
    expect(button('').getAttribute('aria-pressed')).toBe('true');

    button('in').click();
    await vi.waitFor(() => expect(document.querySelector('#entries .name')?.textContent).toBe('Ash'));
    expect(asked.at(-1)).toBe('/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1&season=in');
    expect(location.search).toBe('?game=salvage-rush&board=best&season=in');
    expect(button('in').getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('lede')!.textContent).toContain('Only scores from the season winter-2027, 4 Jan 2027 to 28 Mar 2027.');

    button('out').click();
    await vi.waitFor(() => expect(asked.at(-1)).toContain('&season=out'));
    expect(document.getElementById('lede')!.textContent).toContain('outside the season winter-2027');

    // A game the season does not cover has no filter, and its board is read without one.
    (document.querySelectorAll<HTMLButtonElement>('#game-tabs button')[1]!).click();
    await vi.waitFor(() => expect(asked.at(-1)).toBe('/api/v1/play/titles/vibe-heroes/boards/stage?period=all&page=1'));
    expect(seasonTabs().hidden).toBe(true);
    expect(location.search).toBe('?game=vibe-heroes&board=stage');
});

test('a link to the season board opens it', async () => {
    const asked = await open(SEASON, '?game=salvage-rush&season=out');
    expect(asked.filter((u) => u.includes('/boards/'))).toEqual(['/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1&season=out']);
    expect(button('out').getAttribute('aria-pressed')).toBe('true');
});
