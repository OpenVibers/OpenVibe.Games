// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'

/**
 * Adding a shared script to a world reads that world's scripts and writes the list back. A change that lands in
 * between must survive it: here a version put back takes a script out after the page read the list. The write carries
 * the revision it read, the server refuses it, and the page reads the new list and adds to that one — so the script
 * just undone stays undone.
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
  published_at: null,
  updated_at: '2026-12-01T00:00:00.000Z',
  play_url: '/play?world=wmine000001',
  status: 'draft',
  edit_url: '/editor?world=wmine000001',
}
const script = (id: string) => ({
  format: 'games-quickjs@1',
  id,
  version: '1.0.0',
  entry: `${id}.js`,
  source: 'function onPlayerJoin(e) {}',
  hooks: ['onPlayerJoin'],
  capabilities: [],
})
const ASSET = {
  id: 'a1',
  kind: 'script',
  title: 'Welcome',
  summary: '',
  owner: 'lee',
  uses: 0,
  contents: { hooks: ['onPlayerJoin'] },
  from_world: null,
  created_at: '2026-12-01T00:00:00.000Z',
}

/** What the server stores, and its revision as the ETag (the real one hashes the stored list). */
let stored: ReturnType<typeof script>[] = [script('hello')]
const revision = () => JSON.stringify(stored)
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  )

/** jsdom has no <dialog> methods yet: the world picker opens and answers through these two. */
interface DialogMethods {
  showModal?: () => void
  close?: () => void
}
const dialogProto = (): HTMLElement & DialogMethods =>
  Object.getPrototypeOf(document.createElement('dialog')) as HTMLElement & DialogMethods
function stubDialog(): void {
  const proto = dialogProto()
  proto.showModal = function (this: HTMLElement) {
    this.setAttribute('open', '')
  }
  proto.close = function (this: HTMLElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const buttonSaying = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === text)

describe('adding a shared script to a world', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
    const proto = dialogProto()
    delete proto.showModal
    delete proto.close
  })

  test('a version put back while it is adding keeps the script it took out', async () => {
    stored = [script('hello')]
    let putBack = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'https://openvibe.games')
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/worlds/mine')
          return json({ worlds: [WORLD], team: [], max: 5, staff: false })
        if (url.pathname === '/api/worlds') return json({ worlds: [], more: false })
        if (url.pathname === '/api/assets') return json({ assets: [ASSET], more: false })
        if (url.pathname === `/api/worlds/${WORLD.id}/scripts`) {
          if (method === 'GET') {
            // The page reads the list as it is now; the version put back lands before it writes.
            const read = await json({ scripts: stored, limits: { mods: 4 }, running: false }, 200, {
              etag: `"${revision()}"`,
            })
            if (!putBack) {
              putBack = true
              stored = []
            }
            return read
          }
          // A save that carries the revision it read is refused once the list has moved.
          const sent = new Headers(init?.headers).get('if-match')
          const body = JSON.parse(String(init?.body)) as { scripts: ReturnType<typeof script>[] }
          if (sent && sent.replace(/"/g, '') !== revision())
            return json(
              {
                error: 'stale_scripts',
                detail:
                  "The world's scripts changed while you were working on them. Nothing was overwritten: read them again and save.",
              },
              409,
            )
          stored = body.scripts
          return json({ scripts: stored, running: false })
        }
        if (url.pathname === `/api/assets/${ASSET.id}/use` && method === 'POST')
          return json({ body: script('welcome') })
        return json({ error: 'not_found' }, 404)
      }),
    )
    localStorage.setItem('ovg_sso', 'token')
    document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
    stubDialog()
    vi.resetModules()
    await import('./worlds.js')
    await settle()

    buttonSaying('Add to a world')?.click()
    await settle()
    buttonSaying('Add here', document.querySelector('dialog') ?? document)?.click()
    await settle()

    // The script the version put back took out is still out, and the shared one joined the list that is there now.
    expect(stored.map((s) => s.id)).toEqual(['welcome'])
    expect(document.getElementById('assets-status')?.textContent).toContain(
      'Added “Welcome” to Moon as the script “welcome”.',
    )
  })
})
