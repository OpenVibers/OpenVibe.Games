// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'

/**
 * The Scripts sheet saves the whole list it read. A change that lands while the sheet is open — here a version put
 * back takes a script out after the sheet read the list — must survive that save: the write carries the revision the
 * sheet read (If-Match), the server refuses it, and nothing is overwritten. A save that goes through answers the
 * revision of the list it stored, so saving again in the same sheet is checked against that one and still saves.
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
const script = (id: string, source = 'function onPlayerJoin(e) {}') => ({
  format: 'games-quickjs@1',
  id,
  version: '1.0.0',
  entry: `${id}.js`,
  source,
  hooks: ['onPlayerJoin'],
  capabilities: [],
})

/** What the server stores, and its revision as the ETag: a hash of the list as stored, the way the server answers it. */
let stored: ReturnType<typeof script>[] = [script('hello')]
const revision = () =>
  createHash('sha256').update(JSON.stringify(stored)).digest('hex').slice(0, 24)
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  )

/** jsdom has no <dialog> methods yet: the Scripts sheet opens and closes through these two. */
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

/** The sheet's own status line (the last one in the dialog; the first says whether scripts run here). */
const sheetStatus = (): string =>
  [...(document.querySelector('dialog')?.querySelectorAll('p.status') ?? [])]
    .map((p) => p.textContent ?? '')
    .pop() ?? ''

/** The page, signed in, with the Scripts sheet of `WORLD` open. `afterRead` lands a change once the sheet has read. */
async function openSheet(afterRead?: () => void): Promise<void> {
  let read = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://openvibe.games')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/worlds/mine')
        return json({ worlds: [WORLD], team: [], max: 5, staff: false })
      if (url.pathname === '/api/worlds') return json({ worlds: [], more: false })
      if (url.pathname === '/api/assets') return json({ assets: [], more: false })
      if (url.pathname === `/api/worlds/${WORLD.id}/scripts`) {
        if (method === 'GET') {
          const answer = await json({ scripts: stored, limits: { mods: 4 }, running: false }, 200, {
            etag: `"${revision()}"`,
          })
          if (!read) {
            read = true
            afterRead?.()
          }
          return answer
        }
        // A save that carries the revision it read is refused once the list has moved; one that carries none
        // replaces the list, as the server does.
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
        // The revision of the list this save stored, as the server answers it.
        return json({ scripts: stored, running: false }, 200, { etag: `"${revision()}"` })
      }
      return json({ error: 'not_found' }, 404)
    }),
  )
  localStorage.setItem('ovg_sso', 'token')
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
  stubDialog()
  vi.resetModules()
  await import('./worlds.js')
  await settle()
  buttonSaying('Scripts')?.click()
  await settle()
}

describe('saving the Scripts sheet', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
    const proto = dialogProto()
    delete proto.showModal
    delete proto.close
  })

  test('a version put back while the sheet is open keeps the script it took out', async () => {
    stored = [script('hello')]
    // The sheet reads the list, and then a version put back takes the script out before the sheet saves.
    await openSheet(() => {
      stored = []
    })
    buttonSaying('Save scripts', document.querySelector('dialog') ?? document)?.click()
    await settle()

    // The save is refused, so the script the version put back took out is still out, and the sheet says so.
    expect(stored).toEqual([])
    expect(sheetStatus()).toContain('Nothing was overwritten')
  })

  test('a second save in the same sheet still saves', async () => {
    stored = [script('hello')]
    await openSheet()
    const dialog = document.querySelector('dialog') ?? document
    buttonSaying('Save scripts', dialog)?.click()
    await settle()
    expect(stored.map((s) => s.source)).toEqual(['function onPlayerJoin(e) {}'])
    expect(sheetStatus()).toContain('Saved.')

    // The sheet keeps the revision its own save stored, so the next save is checked against that one and goes through.
    const code = dialog.querySelector('textarea.code') as HTMLTextAreaElement
    code.value = 'function onPlayerJoin(e) { game.log(e) }'
    buttonSaying('Save scripts', dialog)?.click()
    await settle()
    expect(stored.map((s) => s.source)).toEqual(['function onPlayerJoin(e) { game.log(e) }'])
    expect(sheetStatus()).toContain('Saved.')
  })
})
