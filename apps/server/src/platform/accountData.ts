/**
 * Account export and deletion → Games (roadmap WS-B task 7, ADR-033; Contracts 0.71.0). Both arrive at POST
 * /internal/events (./revocationEvents.ts) and are applied once per export or deletion (account_data_events, kept by
 * this adapter beside the outbox; the table is in the persistence migration); the delivery is answered after Network
 * took the part or the confirmation, so a failure is redelivered without erasing twice.
 *
 *   network.account.export_requested  Games' part (POST /internal/account-exports/:id/parts, service token):
 *                                     characters.json (without the account key) and structures.json, the
 *                                     game progress files, surf-runs.json (the person's surf runs and ghosts), and
 *                                     creator-worlds.json: the person's worlds with their kept published versions,
 *                                     maps included within the part's size budget (creatorWorldsFile).
 *   network.account.deleted           the person's game sessions are closed first (each close saves its character),
 *                                     then store.identity.eraseSubjects removes their characters, adoption rows,
 *                                     game progress and surf runs (so their name leaves the surf boards);
 *                                     their structures stay in the world without an owner. Games then confirms
 *                                     with counts.
 */
import { sql, type Db } from 'openvibe-sdk/db'
import type { Logger } from '@openvibe/shared'
import { WORLD_VERSIONS_KEPT, type IdentityRepository } from '@openvibe/persistence'

export const ACCOUNT_TOPICS = [
  'network.account.export_requested',
  'network.account.deleted',
] as const
const SUBJECT_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/
const EXPORT_RE = /^exp_[0-9A-HJKMNP-TV-Z]{26}$/
const DELETION_RE = /^del_[0-9A-HJKMNP-TV-Z]{26}$/

export interface AccountEvent {
  event_id?: string
  event_type?: string
  source?: string
  payload?: { export_id?: string; deletion_id?: string; subject?: unknown; aliases?: unknown }
}
export type Send = (path: string, body: unknown) => Promise<{ ok: boolean; status: number }>

/** Network takes at most 20 MB per part (network.account-export-part@1); Games keeps a margin under it. */
export const EXPORT_PART_BYTES = 19 * 1024 * 1024

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '')

/**
 * creator-worlds.json within `budget` bytes: every world's row and every kept version's row always; the maps (each up
 * to 2 MB) while they fit, the worlds' current maps first, then their versions newest first, one per world in turn.
 * A map that does not fit is `null` with `map_left_out: true`. `truncated` says the file is incomplete: a map left
 * out, or a world with earlier versions the store no longer keeps (`versions_not_kept`; it keeps the last
 * WORLD_VERSIONS_KEPT).
 */
export function creatorWorldsFile(
  worlds: Record<string, unknown>[],
  budget: number,
): { content: Record<string, unknown>[]; truncated: boolean; leftOut: number; notKept: number } {
  const rows = worlds.map((w) => ({
    ...w,
    map: null as unknown,
    versions: (Array.isArray(w.versions) ? (w.versions as Record<string, unknown>[]) : []).map(
      (v) => ({ ...v, map: null as unknown }),
    ),
  }))
  let used = bytes(rows)
  let leftOut = 0
  const fill = (target: { map: unknown; map_left_out?: boolean }, map: unknown): void => {
    const size = bytes(map) - bytes(null)
    if (used + size <= budget) {
      target.map = map
      used += size
    } else {
      target.map_left_out = true
      used += bytes({ map_left_out: true })
      leftOut++
    }
  }
  rows.forEach((row, i) => fill(row, worlds[i]?.map ?? null))
  for (let depth = 0; rows.some((r) => depth < r.versions.length); depth++)
    rows.forEach((row, i) => {
      const version = row.versions[depth]
      const kept = (worlds[i]?.versions as Record<string, unknown>[] | undefined)?.[depth]
      if (version && kept) fill(version, kept.map ?? null)
    })
  const notKept = worlds.reduce((n, w) => n + Number(w.versions_not_kept ?? 0), 0)
  return { content: rows, truncated: leftOut > 0 || notKept > 0, leftOut, notKept }
}

interface Record_ {
  id: string
  outcome: unknown
  sent_at: string | null
  applied_at: string
}

export function createAccountData(opts: {
  db: Db
  identity: IdentityRepository
  send: Send
  /** Close the subjects' game sessions and resolve once their characters were saved (so the erasure comes after). */
  closeSessions: (subjects: string[]) => Promise<void>
  log: Logger
}): { apply(event: AccountEvent): Promise<string> } {
  const get = (id: string): Promise<Record_ | null> =>
    opts.db.maybe<Record_>(
      sql`SELECT id, outcome, sent_at, applied_at FROM account_data_events WHERE id = ${id}`,
    )
  const markSent = (id: string): Promise<number> =>
    opts.db.exec(sql`UPDATE account_data_events SET sent_at = now() WHERE id = ${id}`)

  async function apply(event: AccountEvent): Promise<string> {
    if (!event || !ACCOUNT_TOPICS.includes(event.event_type as (typeof ACCOUNT_TOPICS)[number]))
      return 'ignored:type'
    if (event.source !== 'network') return 'ignored:source'
    const p = event.payload ?? {}
    const subject = String(p.subject ?? '')
    if (!SUBJECT_RE.test(subject)) return 'ignored:payload'
    if (event.event_type === 'network.account.export_requested') {
      const id = String(p.export_id ?? '')
      if (!EXPORT_RE.test(id)) return 'ignored:payload'
      if ((await get(id))?.sent_at) return 'unchanged'
      const data = await opts.identity.exportSubject(subject)
      const files = [
        { name: 'characters.json', content: data.characters },
        ...(data.structures.length ? [{ name: 'structures.json', content: data.structures }] : []),
        ...(data.gameResults.length
          ? [{ name: 'game-results.json', content: data.gameResults }]
          : []),
        ...(data.gameBestScores.length
          ? [{ name: 'game-best-scores.json', content: data.gameBestScores }]
          : []),
        ...(data.gameAchievements.length
          ? [{ name: 'game-achievements.json', content: data.gameAchievements }]
          : []),
        ...(data.gameHauls.length ? [{ name: 'game-hauls.json', content: data.gameHauls }] : []),
        ...(data.surfRuns.length ? [{ name: 'surf-runs.json', content: data.surfRuns }] : []),
        ...(data.casualSaves.length
          ? [{ name: 'casual-saves.json', content: data.casualSaves }]
          : []),
        ...(data.casualLedger.length
          ? [{ name: 'casual-ledger.json', content: data.casualLedger }]
          : []),
      ]
      const truncated: string[] = []
      const notes: string[] = []
      if (data.creatorWorlds.length) {
        const worlds = creatorWorldsFile(
          data.creatorWorlds,
          EXPORT_PART_BYTES - bytes({ subject, files }) - 4096,
        )
        files.push({ name: 'creator-worlds.json', content: worlds.content })
        if (worlds.truncated) truncated.push('creator-worlds.json')
        if (worlds.notKept)
          notes.push(
            `Creator worlds keep their last ${WORLD_VERSIONS_KEPT} published versions; ${worlds.notKept} earlier ones are no longer stored.`,
          )
        if (worlds.leftOut)
          notes.push(
            `${worlds.leftOut} world maps did not fit the export's size limit and are marked map_left_out.`,
          )
      }
      const part = {
        subject,
        files,
        ...(truncated.length ? { truncated, note: notes.join(' ').slice(0, 500) } : {}),
      }
      const res = await opts.send(`/internal/account-exports/${id}/parts`, part)
      const outcome = res.ok
        ? 'exported'
        : res.status === 409 || res.status === 404
          ? 'closed'
          : null
      if (!outcome) throw new Error(`export part refused: ${res.status}`)
      await opts.db.exec(sql`
        INSERT INTO account_data_events (id, kind, subject, outcome, sent_at)
        VALUES (${id}, 'export', ${subject}, ${sql.json({ result: outcome, characters: data.characters.length })}, now())
        ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, subject = excluded.subject,
          outcome = excluded.outcome, sent_at = excluded.sent_at
      `)
      return outcome
    }
    const id = String(p.deletion_id ?? '')
    if (!DELETION_RE.test(id)) return 'ignored:payload'
    let rec = await get(id)
    let result = 'confirmed'
    if (!rec) {
      const aliases = Array.isArray(p.aliases)
        ? p.aliases.map(String).filter((s) => SUBJECT_RE.test(s))
        : []
      const subjects = [subject, ...aliases]
      await opts.closeSessions(subjects)
      const erased = await opts.identity.eraseSubjects(subjects)
      await opts.db.exec(sql`
        INSERT INTO account_data_events (id, kind, subject, outcome)
        VALUES (${id}, 'deletion', ${subject}, ${sql.json({ erased })})
        ON CONFLICT (id) DO NOTHING
      `)
      opts.log.info('account deleted: game data erased', { ...erased })
      rec = await get(id)
      result = 'erased'
    }
    if (!rec) throw new Error('deletion record disappeared')
    if (rec.sent_at) return 'unchanged'
    const o = (rec.outcome ?? {}) as { erased?: Record<string, number> }
    const erased = Object.fromEntries(
      Object.entries(o.erased ?? {}).filter(([k]) => k !== 'structures_unowned'),
    )
    const retained = { structures_unowned: o.erased?.structures_unowned ?? 0 }
    const res = await opts.send(`/internal/account-deletions/${id}/confirmations`, {
      subject,
      completed_at: rec.applied_at,
      erased,
      retained,
    })
    if (!res.ok && res.status !== 404) throw new Error(`confirmation refused: ${res.status}`)
    await markSent(id)
    return result
  }

  return { apply }
}

/** Network calls with the games principal's token (audience openvibe.network). */
export function networkSender(opts: {
  networkUrl: string
  tokens: { getToken(ctx?: { audience?: string; scope?: string }): Promise<string> }
  fetchImpl?: typeof fetch
}): Send {
  const f = opts.fetchImpl ?? fetch
  return async (path, body) => {
    const token = await opts.tokens.getToken({ audience: 'openvibe.network' })
    const r = await f(`${opts.networkUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    return { ok: r.ok, status: r.status }
  }
}
