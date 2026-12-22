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

/** A board read's answer; a season board names its season, as the server's does. */
function boardAnswer(url: string, season: { id: string; first: string; last: string } = SEASON) {
    const scoped = /[?&]season=(in|out)/.test(url);
    return {
        page: 1,
        pages: 1,
        total: 1,
        entries: [{ rank: 1, name: url.includes('season=in') ? 'Ash' : 'Kim', score: 7, signed_in: true }],
        ...(scoped ? { season: season.id, first: season.first, last: season.last } : {}),
    };
}

/**
 * Opens the page with its real markup and script; `season` is what /api/v1/play/season answers. `respond` can answer
 * a request itself (a Response, or a promise that never settles); `ready` is what to wait for.
 */
async function open(
    season: typeof SEASON | null,
    search = '?game=salvage-rush',
    respond?: (url: string) => Response | Promise<Response> | undefined,
    ready: () => void = () => expect(document.querySelector('#entries tr')).not.toBeNull(),
) {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url);
        const own = respond?.(url);
        if (own) return own;
        const body = url === '/api/v1/play/titles'
            ? TITLES
            : url === '/api/v1/play/season'
                ? { season }
                : boardAnswer(url);
        return new Response(JSON.stringify(body), { status: 200 });
    });
    history.replaceState(null, '', `/leaderboards${search}`);
    document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(page)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');
    vi.resetModules();
    await import('./leaderboards.js');
    await vi.waitFor(ready);
    return asked;
}

const never = () => new Promise<Response>(() => {});
const lede = () => document.getElementById('lede')!.textContent ?? '';
const statusText = () => document.getElementById('status')!.textContent ?? '';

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
    await vi.waitFor(() => expect(seasonTabs().hidden).toBe(false));
    expect(button('').getAttribute('aria-pressed')).toBe('true');

    button('in').click();
    await vi.waitFor(() => expect(document.querySelector('#entries .name')?.textContent).toBe('Ash'));
    expect(asked.at(-1)).toBe('/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1&season=in');
    expect(location.search).toBe('?game=salvage-rush&board=best&season=in');
    expect(button('in').getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('lede')!.textContent).toContain('Only scores from the season winter-2027, 4 Jan 2027 to 28 Mar 2027.');

    button('out').click();
    await vi.waitFor(() => expect(asked.at(-1)).toContain('&season=out'));
    await vi.waitFor(() => expect(lede()).toContain('outside the season winter-2027'));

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

test('stalled-season-keeps-base-board: slow season details never hold up a board', async () => {
    // The season details never arrive; the all-scores board is drawn without them, with its own status.
    const asked = await open(SEASON, '?game=salvage-rush', (url) => (url === '/api/v1/play/season' ? never() : undefined));
    expect(asked.filter((u) => u.includes('/boards/'))).toEqual(['/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1']);
    expect(document.querySelector('#entries .name')?.textContent).toBe('Kim');
    expect(statusText()).toBe('');
    expect(seasonTabs().hidden).toBe(true);
    expect(seasonTabs().getAttribute('aria-busy')).toBe('true');
    expect(lede()).not.toContain('season');

    // A season link is read at once too, and named from the board's own answer.
    await open(SEASON, '?game=salvage-rush&season=in', (url) => (url === '/api/v1/play/season' ? never() : undefined));
    expect(document.querySelector('#entries .name')?.textContent).toBe('Ash');
    expect(button('in').getAttribute('aria-pressed')).toBe('true');
    expect(lede()).toContain('Only scores from the season winter-2027, 4 Jan 2027 to 28 Mar 2027.');
});

test('failed-season-deep-link: a season link keeps its scope when the season cannot be read', async () => {
    // The season details and the season board are both down for a moment.
    const down = (url: string) =>
        url === '/api/v1/play/season' || url.includes('season=')
            ? new Response('{"error":"unavailable"}', { status: 503 })
            : undefined;
    const asked = await open(SEASON, '?game=salvage-rush&season=in', down, () =>
        expect(statusText()).toBe('The season board is unavailable right now. Try again in a minute.'));
    expect(asked.filter((u) => u.includes('/boards/'))).toEqual([
        '/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1&season=in',
    ]);
    expect(document.querySelector('#entries tr')).toBeNull();
    expect(location.search).toBe('?game=salvage-rush&board=best&season=in');
    expect(seasonTabs().hidden).toBe(false);
    expect(button('in').getAttribute('aria-pressed')).toBe('true');
    expect(lede()).toContain("Only this season's scores.");

    // Only the details are down: the season board is still the one shown, under its own name.
    await open(SEASON, '?game=salvage-rush&season=in', (url) =>
        url === '/api/v1/play/season' ? new Response('', { status: 503 }) : undefined);
    expect(document.querySelector('#entries .name')?.textContent).toBe('Ash');
    expect(location.search).toBe('?game=salvage-rush&board=best&season=in');
    expect(lede()).toContain('Only scores from the season winter-2027');
});

test('rollover-label-matches-board: the label names the season the board was counted for', async () => {
    // The page read the season details just before the season changed; the board answers for the new season.
    const AUTUMN = { id: 'autumn-2026', first: '2026-09-28', last: '2027-01-03', titles: ['salvage-rush', 'scraplandia'] };
    const winterBoard = (url: string) =>
        url.includes('/boards/') ? new Response(JSON.stringify(boardAnswer(url, SEASON)), { status: 200 }) : undefined;
    await open(AUTUMN, '?game=salvage-rush&season=in', winterBoard, () =>
        expect(lede()).toContain('Only scores from the season winter-2027, 4 Jan 2027 to 28 Mar 2027.'));
    expect(lede()).not.toContain('autumn');

    await open(AUTUMN, '?game=salvage-rush', winterBoard);
    await vi.waitFor(() => expect(seasonTabs().hidden).toBe(false));
    button('out').click();
    await vi.waitFor(() => expect(lede()).toContain('Only scores from outside the season winter-2027 (4 Jan 2027 to 28 Mar 2027).'));
    expect(lede()).not.toContain('autumn');
});
