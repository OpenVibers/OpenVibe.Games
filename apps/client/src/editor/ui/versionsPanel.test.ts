// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildShell } from './editorShell.js'
import { VersionsPanel, type VersionsPanelOptions, type WorldVersion } from './versionsPanel.js'

const WORLD = 'wabc123def0'

let root: HTMLElement
beforeEach(() => {
  document.body.innerHTML = ''
  root = document.createElement('div')
  document.body.append(root)
})

const v = (version: number, live = false): WorldVersion => ({
  version,
  title: 'Scrap hill',
  published_at: `2026-12-2${version}T10:00:00.000Z`,
  live,
})

/** A fake server: the versions list, the caller's role, and the restore that makes the put back version the newest. */
function server(role: 'owner' | 'editor', start: WorldVersion[], restore = 200) {
  let versions = start
  const calls: { url: string; method: string; auth: string }[] = []
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const headers = (init.headers ?? {}) as Record<string, string>
    calls.push({ url, method: init.method ?? 'GET', auth: headers['authorization'] ?? '' })
    if (url === `/api/worlds/${WORLD}/versions`) return json(200, { versions })
    if (url === `/api/worlds/${WORLD}/team`) return json(200, { role })
    const m = /\/versions\/(\d+)\/restore$/.exec(url)
    if (m && init.method === 'POST') {
      if (restore !== 200) return json(restore, { error: 'version_not_found' })
      const next = (versions[0]?.version ?? 0) + 1
      versions = [v(next, true), ...versions.map((x) => ({ ...x, live: false }))]
      return json(200, { id: WORLD, version: next })
    }
    return json(404, { error: 'not_found' })
  }) as unknown as typeof globalThis.fetch
  return { fetch, calls }
}

function panel(over: Partial<VersionsPanelOptions> & { fetch: typeof fetch }) {
  const opts: VersionsPanelOptions = {
    worldId: WORLD,
    token: () => 'tok',
    isDirty: () => false,
    onRestored: vi.fn(),
    setMessage: vi.fn(),
    confirm: () => true,
    ...over,
  }
  return { panel: new VersionsPanel(root, opts), opts }
}

const rows = () => [...root.querySelectorAll<HTMLElement>('.versions-row')]
const backButton = (n: number) =>
  root.querySelector<HTMLButtonElement>(`.versions-row[data-version="${n}"] .versions-back`)

describe('VersionsPanel', () => {
  it('lists the versions newest first; the owner can put back any but the newest', async () => {
    const api = server('owner', [v(3, true), v(2), v(1)])
    const { panel: p } = panel({ fetch: api.fetch })
    await p.load()
    expect(rows().map((r) => r.dataset['version'])).toEqual(['3', '2', '1'])
    expect(rows()[0]!.querySelector('.versions-live')?.textContent).toBe('Live')
    expect(backButton(3)).toBeNull()
    expect(backButton(2)?.textContent).toBe('Put back')
    expect(backButton(1)?.getAttribute('aria-label')).toBe('Put version 1 back')
    expect(api.calls.every((c) => c.auth === 'Bearer tok')).toBe(true)
  })

  it('a team editor sees the list but no put back, and is told why', async () => {
    const api = server('editor', [v(2, true), v(1)])
    const { panel: p } = panel({ fetch: api.fetch })
    await p.load()
    expect(rows()).toHaveLength(2)
    expect(root.querySelectorAll('.versions-back')).toHaveLength(0)
    expect(root.textContent).toContain("Only the world's owner can put a version back.")
  })

  it('says how to get a first version when there is none', async () => {
    const { panel: p } = panel({ fetch: server('owner', []).fetch })
    await p.load()
    expect(rows()).toHaveLength(0)
    expect(root.textContent).toContain('No versions yet. Publish your world from /worlds')
  })

  it('puts a version back, loads it into the editor and shows it as the newest', async () => {
    const api = server('owner', [v(2, true), v(1)])
    const { panel: p, opts } = panel({ fetch: api.fetch })
    await p.load()
    await p.restore(1)
    const post = api.calls.find((c) => c.method === 'POST')
    expect(post).toEqual({
      url: `/api/worlds/${WORLD}/versions/1/restore`,
      method: 'POST',
      auth: 'Bearer tok',
    })
    expect(opts.onRestored).toHaveBeenCalledWith(1)
    expect(opts.setMessage).toHaveBeenCalledWith('↩ version 1 is back')
    expect(rows().map((r) => r.dataset['version'])).toEqual(['3', '2', '1'])
    expect(root.querySelector('.versions-status')?.textContent).toBe(
      'Version 1 is back, as the newest version.',
    )
    expect(backButton(1)?.disabled).toBe(false)
  })

  it('never throws away unsaved edits: a dirty editor is asked to save first', async () => {
    const api = server('owner', [v(2, true), v(1)])
    const ask = vi.fn(() => true)
    const { panel: p, opts } = panel({ fetch: api.fetch, isDirty: () => true, confirm: ask })
    await p.load()
    await p.restore(1)
    expect(ask).not.toHaveBeenCalled()
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false)
    expect(opts.onRestored).not.toHaveBeenCalled()
    expect(root.textContent).toContain('Save or undo your changes first')
  })

  it('does nothing when the owner says no, and reports a refused put back', async () => {
    const api = server('owner', [v(2, true), v(1)], 404)
    const no = panel({ fetch: api.fetch, confirm: () => false })
    await no.panel.load()
    await no.panel.restore(1)
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false)

    const yes = panel({ fetch: api.fetch })
    await yes.panel.load()
    await yes.panel.restore(1)
    expect(yes.opts.onRestored).not.toHaveBeenCalled()
    expect(root.querySelector('.versions-status')?.textContent).toBe(
      'That did not work: version_not_found.',
    )
  })
})

describe('the dock', () => {
  it('has a Versions tab in a creator world only', () => {
    const canvas = document.createElement('canvas')
    const place = buildShell(document.createElement('div'), canvas)
    expect(place.dockPanels['versions']).toBeUndefined()
    const world = buildShell(document.createElement('div'), canvas, ['paint'], true)
    expect(world.dockPanels['versions']?.id).toBe('dock-versions')
    expect(world.dockTabs.querySelector('#dock-tab-versions')?.textContent).toBe('Versions')
  })
})
