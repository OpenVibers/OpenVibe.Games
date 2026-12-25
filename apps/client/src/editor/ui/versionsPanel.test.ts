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

/**
 * A fake server: the versions list, the caller's role, and the restore that makes the put back version the newest.
 * Like the real route it needs If-Match with the map's current revision (428 without, 409 for a stale one).
 */
function server(role: 'owner' | 'editor', start: WorldVersion[], restore = 200) {
  let versions = start
  let revision = 'rev-a'
  const calls: { url: string; method: string; auth: string; ifMatch?: string }[] = []
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const headers = (init.headers ?? {}) as Record<string, string>
    calls.push({
      url,
      method: init.method ?? 'GET',
      auth: headers['authorization'] ?? '',
      ...(headers['if-match'] !== undefined ? { ifMatch: headers['if-match'] } : {}),
    })
    if (url === `/api/worlds/${WORLD}/versions`) return json(200, { versions })
    if (url === `/api/worlds/${WORLD}/team`) return json(200, { role })
    const m = /\/versions\/(\d+)\/restore$/.exec(url)
    if (m && init.method === 'POST') {
      if (restore !== 200) return json(restore, { error: 'version_not_found' })
      if (!headers['if-match']) return json(428, { error: 'revision_required', revision })
      if (headers['if-match'] !== revision) return json(409, { error: 'stale_revision', revision })
      revision = `rev-${next(versions)}`
      const n = next(versions)
      versions = [v(n, true), ...versions.map((x) => ({ ...x, live: false }))]
      return json(200, { id: WORLD, version: n })
    }
    return json(404, { error: 'not_found' })
  }) as unknown as typeof globalThis.fetch
  return { fetch, calls }
}
const next = (versions: WorldVersion[]) => (versions[0]?.version ?? 0) + 1

function panel(over: Partial<VersionsPanelOptions> & { fetch: typeof fetch }) {
  const opts: VersionsPanelOptions = {
    worldId: WORLD,
    token: () => 'tok',
    isDirty: () => false,
    revision: () => 'rev-a',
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

  it("names each version's scripts, and says nothing for one kept before scripts were recorded", async () => {
    const api = server('owner', [
      {
        ...v(3, true),
        scripts: [
          { id: 'greet', version: '1.0.0' },
          { id: 'race', version: '2.1.0' },
        ],
      },
      { ...v(2), scripts: [] },
      { ...v(1), scripts: null },
    ])
    const { panel: p } = panel({ fetch: api.fetch })
    await p.load()
    const said = rows().map((r) => r.querySelector('.versions-scripts')?.textContent ?? null)
    expect(said).toEqual(['Scripts: greet 1.0.0, race 2.1.0', 'No scripts', null])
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

  it('cold-loading-failure-and-empty: loading and a failed list never read as "no versions"', async () => {
    const hint = () => root.querySelector('.versions-hint')?.textContent ?? ''
    // Cold, before any answer: loading, not empty.
    const answers: ((r: Response) => void)[] = []
    const pending = vi.fn(
      () => new Promise<Response>((resolve) => answers.push(resolve)),
    ) as unknown as typeof globalThis.fetch
    const cold = panel({ fetch: pending })
    expect(hint()).toBe('Loading versions…')
    expect(root.textContent).not.toContain('No versions yet')
    const loading = cold.panel.load()
    expect(hint()).toBe('Loading versions…')
    expect(root.dataset['state']).toBe('loading')
    for (const answer of answers) answer(new Response('{}', { status: 503 }))
    await loading

    // The list failed: unavailable, not empty, and no rows or buttons.
    const down = vi.fn(
      async () => new Response('{}', { status: 503 }),
    ) as unknown as typeof globalThis.fetch
    const failed = panel({ fetch: down })
    await failed.panel.load()
    expect(root.dataset['state']).toBe('failed')
    expect(hint()).toBe('Versions are unavailable right now. Open this tab again to retry.')
    expect(root.textContent).not.toContain('No versions yet')

    // A list that loaded, then a reload that fails: the old rows and Put back go away.
    let up = true
    const api = server('owner', [v(2, true), v(1)])
    const flaky = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      up ? api.fetch(input, init) : new Response('{}', { status: 503 }),
    ) as unknown as typeof globalThis.fetch
    const again = panel({ fetch: flaky })
    await again.panel.load()
    expect(rows()).toHaveLength(2)
    up = false
    await again.panel.load()
    expect(rows()).toHaveLength(0)
    expect(root.querySelectorAll('.versions-back')).toHaveLength(0)
    expect(hint()).toBe('Versions are unavailable right now. Open this tab again to retry.')

    // An answer without a list is not a confirmed empty list either.
    const odd = vi.fn(
      async () => new Response('{}', { status: 200 }),
    ) as unknown as typeof globalThis.fetch
    await panel({ fetch: odd }).panel.load()
    expect(root.dataset['state']).toBe('failed')

    // Only a confirmed empty list says there are none.
    await panel({ fetch: server('owner', []).fetch }).panel.load()
    expect(root.dataset['state']).toBe('ready')
    expect(hint()).toBe('No versions yet. Publish your world from /worlds to keep one.')
  })

  it('overlapping-list-newest-wins: an older load that answers last does not replace the newer list', async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    const waiting: ((r: Response) => void)[] = []
    const fetch = vi.fn((input: RequestInfo | URL) =>
      String(input).endsWith('/team')
        ? Promise.resolve(json({ role: 'owner' }))
        : new Promise<Response>((resolve) => waiting.push(resolve)),
    ) as unknown as typeof globalThis.fetch
    const { panel: p } = panel({ fetch })
    const older = p.load()
    const newer = p.load()
    expect(waiting).toHaveLength(2)
    // The newer load answers first with the list after a put back (3 is live)…
    waiting[1]!(json({ versions: [v(3, true), v(2), v(1)] }))
    await newer
    // …then the older one answers with the list from before it (2 was live).
    waiting[0]!(json({ versions: [v(2, true), v(1)] }))
    await older
    expect(rows().map((r) => r.dataset['version'])).toEqual(['3', '2', '1'])
    expect(root.querySelectorAll('.versions-live')).toHaveLength(1)
    expect(root.querySelector('.versions-row[data-version="3"] .versions-live')?.textContent).toBe(
      'Live',
    )
    expect(backButton(3)).toBeNull()
    expect(backButton(2)?.textContent).toBe('Put back')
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
      ifMatch: 'rev-a',
    })
    expect(opts.onRestored).toHaveBeenCalledWith(1)
    expect(opts.setMessage).toHaveBeenCalledWith('↩ version 1 is back')
    expect(rows().map((r) => r.dataset['version'])).toEqual(['3', '2', '1'])
    expect(root.querySelector('.versions-status')?.textContent).toBe(
      'Version 1 is back, as the newest version.',
    )
    expect(backButton(1)?.disabled).toBe(false)
  })

  it('sends the loaded revision, so a stale editor is refused and loads nothing', async () => {
    const api = server('owner', [v(2, true), v(1)])
    const { panel: p, opts } = panel({ fetch: api.fetch, revision: () => 'rev-old' })
    await p.load()
    await p.restore(1)
    expect(api.calls.find((c) => c.method === 'POST')?.ifMatch).toBe('rev-old')
    expect(opts.onRestored).not.toHaveBeenCalled()
    expect(rows().map((r) => r.dataset['version'])).toEqual(['2', '1'])
    expect(root.querySelector('.versions-status')?.textContent).toBe(
      'That did not work: stale_revision.',
    )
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
