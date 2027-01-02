// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'

/**
 * A script the sandbox turned off shows on its world's card in /worlds, for its owner, with a button that puts back
 * the version before it. The restore carries the revision the card was drawn with, is sent once however often the
 * button is pressed, and the card is drawn again from the server afterwards. A list that could not be read is said so.
 */
const here = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(here, '../../worlds.html'), 'utf8')

const WORLD = {
  id: 'wmine000001',
  title: 'Moon',
  summary: '',
  owner: 'kim',
  plays: 0,
  online: 0,
  published_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
  play_url: '/play?world=wmine000001',
  status: 'published',
  revision: 'rev-seen',
  edit_url: '/editor?world=wmine000001',
}
const STOP = {
  script: 'counter',
  version: '1.0.0',
  reason: 'cpu',
  stopped_at: '2026-12-31T10:00:00.000Z',
  restore_version: 2,
  scripts_revision: 'scripts-seen',
}

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  )
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const buttonSaying = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === text)

let stops: Record<string, unknown[]> | null = {}
let restores: { path: string; ifMatch: string | null; ifScriptsMatch: string | null }[] = []
/** Holds the restore's answer until the test lets it go, so a second press lands while the first is in flight. */
let release: () => void = () => {}

async function openPage(): Promise<void> {
  vi.stubGlobal('confirm', () => true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://openvibe.games')
      if (url.pathname === '/api/worlds/mine')
        return json({ worlds: [WORLD], team: [], max: 5, staff: false, stopped_scripts: stops })
      if (url.pathname === '/api/worlds') return json({ worlds: [], more: false })
      if (url.pathname === '/api/assets') return json({ assets: [], more: false })
      if (
        url.pathname === `/api/worlds/${WORLD.id}/versions/2/restore` &&
        init?.method === 'POST'
      ) {
        const headers = new Headers(init.headers)
        restores.push({
          path: url.pathname,
          ifMatch: headers.get('if-match'),
          ifScriptsMatch: headers.get('if-scripts-match'),
        })
        await new Promise<void>((resolve) => (release = resolve))
        stops = {}
        return json({ ...WORLD, revision: 'rev-after' })
      }
      return json({ error: 'not_found' }, 404)
    }),
  )
  localStorage.setItem('ovg_sso', 'token')
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
  vi.resetModules()
  await import('./worlds.js')
  await settle()
}

describe('a script turned off, on /worlds', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
    restores = []
  })

  test('shows on the card and puts back the version before it, once', async () => {
    stops = { [WORLD.id]: [STOP] }
    await openPage()
    const notice = document.querySelector('#mine .card .stopped')
    expect(notice?.textContent).toContain(
      'Script “counter” 1.0.0 was turned off: it ran too long on a tick.',
    )
    const put = buttonSaying('Put back version 2')
    expect(put).toBeDefined()

    put?.click()
    put?.click()
    await settle()
    release()
    await settle()
    // Sent once, with the map and scripts revisions the card was drawn with (scripts saved since are refused); the
    // card is drawn again from the server without it.
    expect(restores).toEqual([
      {
        path: `/api/worlds/${WORLD.id}/versions/2/restore`,
        ifMatch: 'rev-seen',
        ifScriptsMatch: 'scripts-seen',
      },
    ])
    expect(document.querySelector('#mine .card .stopped')).toBeNull()
    expect(document.getElementById('mine-status')?.textContent).toBe('Version 2 of “Moon” is back.')
  })

  test('with no kept version to put back, says to fix it instead', async () => {
    stops = { [WORLD.id]: [{ ...STOP, reason: 'memory', restore_version: null }] }
    await openPage()
    expect(document.querySelector('#mine .card .stopped')?.textContent).toContain(
      'it used too much memory.Fix it in Scripts and save, or remove it.',
    )
    expect([...document.querySelectorAll('#mine .card .stopped button')]).toEqual([])
  })

  test('a list that could not be read is not shown as none', async () => {
    stops = null
    await openPage()
    expect(document.querySelector('#mine .card .stopped')).toBeNull()
    expect(document.getElementById('mine-status')?.textContent).toContain(
      'Could not check for scripts that were turned off just now.',
    )
  })
})
