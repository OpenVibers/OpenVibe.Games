/**
 * The dock's Versions tab, in a creator world only (/editor?world=<id>): the world's kept published versions, newest
 * first, and for its owner a "Put back" on each older one. Reads GET /api/worlds/:id/versions and the caller's role
 * from GET /api/worlds/:id/team; puts one back with POST /api/worlds/:id/versions/:n/restore (owner only, the server
 * checks). The put back sends the revision of the map the editor has loaded as If-Match, so a stale editor gets 409
 * instead of replacing newer work. After a put back the editor loads the restored map through `onRestored`, so it never
 * holds a stale copy.
 */

export interface WorldVersion {
  version: number
  title: string
  published_at: string
  /** What players get now. */
  live: boolean
  /** The scripts that ran with it; null (or absent) for a version kept before scripts were recorded. */
  scripts?: { id: string; version: string }[] | null
}

export interface VersionsPanelOptions {
  worldId: string
  token: () => string
  /** Unsaved edits would be lost when the restored map loads, so a put back waits for them. */
  isDirty: () => boolean
  /** The revision of the map the editor has loaded (its ETag): the server refuses a put back over any other. */
  revision: () => string
  /** The server has the restored map: load it into the editor. */
  onRestored: (version: number) => Promise<void> | void
  setMessage: (m: string) => void
  fetch?: typeof fetch
  confirm?: (question: string) => boolean
}

/**
 * What the list shows: `loading` until the server has answered, `failed` when it could not (neither is "no versions"),
 * `ready` once a list is confirmed (an empty one means the world has none).
 */
export type VersionsState = 'loading' | 'ready' | 'failed'

export class VersionsPanel {
  private versions: WorldVersion[] = []
  private owner = false
  private state: VersionsState = 'loading'
  private status = ''
  private busy = false
  /** Each load's number: only the newest load's answer is shown, so a slower, older one never overwrites it. */
  private loadSeq = 0

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: VersionsPanelOptions,
  ) {
    this.render()
  }

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = this.opts.token()
    const resp = await (this.opts.fetch ?? fetch)(path, {
      ...init,
      cache: 'no-store',
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    })
    const body = (await resp.json().catch(() => ({}))) as { error?: string; detail?: string }
    if (!resp.ok) throw new Error(body.detail ?? body.error ?? `HTTP ${resp.status}`)
    return body as T
  }

  private get base(): string {
    return `/api/worlds/${encodeURIComponent(this.opts.worldId)}`
  }

  /** Reads the list and whether the caller owns the world (a team editor sees the list only). */
  async load(): Promise<void> {
    const seq = ++this.loadSeq
    // Until this load answers, an earlier list may be outdated: show neither it nor its Put back buttons.
    this.state = 'loading'
    this.status = ''
    this.render()
    let versions: WorldVersion[] | null = null
    let owner = false
    try {
      const [list, team] = await Promise.all([
        this.api<{ versions?: unknown }>(`${this.base}/versions`),
        this.api<{ role?: string }>(`${this.base}/team`).catch(() => ({ role: undefined })),
      ])
      if (Array.isArray(list.versions)) versions = list.versions as WorldVersion[]
      owner = team.role === 'owner'
    } catch {
      versions = null
    }
    // A newer load started meanwhile: its answer is the one to show.
    if (seq !== this.loadSeq) return
    if (versions) {
      this.versions = versions
      this.owner = owner
      this.state = 'ready'
    } else {
      this.versions = []
      this.owner = false
      this.state = 'failed'
    }
    this.render()
  }

  async restore(version: number): Promise<void> {
    if (this.busy) return
    if (this.opts.isDirty()) {
      this.status = 'Save or undo your changes first, then put a version back.'
      this.render()
      return
    }
    const ask = this.opts.confirm ?? ((q: string) => window.confirm(q))
    if (!ask(`Put version ${version} back? Players get it at once.`)) return
    this.busy = true
    this.render()
    try {
      const revision = this.opts.revision()
      await this.api(`${this.base}/versions/${version}/restore`, {
        method: 'POST',
        headers: revision ? { 'if-match': revision } : {},
      })
      await this.opts.onRestored(version)
      this.opts.setMessage(`↩ version ${version} is back`)
      await this.load()
      this.status = `Version ${version} is back, as the newest version.`
    } catch (err) {
      this.status = `That did not work: ${err instanceof Error ? err.message : 'try again'}.`
    } finally {
      this.busy = false
      this.render()
    }
  }

  private render(): void {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) => {
      const node = document.createElement(tag)
      if (cls) node.className = cls
      if (text !== undefined) node.textContent = text
      return node
    }
    const hint =
      this.state === 'loading'
        ? 'Loading versions…'
        : this.state === 'failed'
          ? 'Versions are unavailable right now. Open this tab again to retry.'
          : this.versions.length
            ? this.owner
              ? 'Each publish keeps a version. Put an older one back if a change went wrong.'
              : "Only the world's owner can put a version back."
            : 'No versions yet. Publish your world from /worlds to keep one.'
    const list = el('ul', 'versions-list')
    for (const v of this.state === 'ready' ? this.versions : []) {
      const row = el('li', 'versions-row')
      row.dataset['version'] = String(v.version)
      const what = el('span', 'versions-what')
      const when = new Date(v.published_at)
      what.append(
        el('b', '', `Version ${v.version}`),
        el(
          'small',
          '',
          ` · ${Number.isNaN(when.getTime()) ? '' : when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
        ),
      )
      if (v.live) what.append(el('span', 'versions-live', 'Live'))
      // Putting a version back puts its scripts back too, so the row says which ones it had.
      if (Array.isArray(v.scripts))
        what.append(
          el(
            'small',
            'versions-scripts',
            v.scripts.length
              ? `Scripts: ${v.scripts.map((s) => `${s.id} ${s.version}`).join(', ')}`
              : 'No scripts',
          ),
        )
      row.append(what)
      // The newest version is the map already there; putting it back would change nothing.
      if (this.owner && v.version !== this.versions[0]?.version) {
        const back = el('button', 'mini versions-back', 'Put back')
        back.type = 'button'
        back.disabled = this.busy
        back.setAttribute('aria-label', `Put version ${v.version} back`)
        back.addEventListener('click', () => void this.restore(v.version))
        row.append(back)
      }
      list.append(row)
    }
    const status = el('p', 'versions-status', this.status)
    status.setAttribute('role', 'status')
    this.root.dataset['state'] = this.state
    this.root.replaceChildren(el('p', 'versions-hint', hint), list, status)
  }
}
