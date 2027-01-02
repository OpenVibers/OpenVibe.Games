import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  CREATOR_MAP_LIMITS,
  CREATOR_SCRIPT_LIMITS,
  CREATOR_WORLD_ID,
  creatorMapIssues,
  creatorScriptsOf,
  spawnOnGround,
  starterCreatorMap,
  parseMapFile,
  type MapFileV2,
} from '@openvibe/content'
import {
  scriptsRevision,
  type CreatorWorld,
  type CreatorWorldStatus,
  type CreatorWorldStore,
  type CreatorWorldView,
  type LiveMapCheck,
} from '@openvibe/persistence'
import type { Logger } from '@openvibe/shared'
import type { Db, Tx } from 'openvibe-sdk/db'
import type { EventInput } from 'openvibe-sdk/events'
import {
  actorFor,
  moderationEvent,
  worldPublishedEvent,
  type EventSink,
} from '../platform/gameEvents.js'
import { canonicalJson } from '../game/surfReceipt.js'
import type { GamesActorLimits } from '../net/actorLimits.js'
import type { SharedIndexNow } from '../net/indexnow.js'
import type { NetworkUser } from '../net/networkAuth.js'
import type { WorldSearchIndex } from './searchIndex.js'
import type { WorldSharing } from './sharing.js'
import { everyonesWorlds, worldViewRef, type WorldAudiences } from './views.js'

/**
 * /api/worlds: creator worlds (migration 0010). Anyone reads the published list and plays a published world; a
 * signed-in person (a Network account, not a guest) makes up to `perPerson` worlds, edits their maps in /editor and
 * publishes them; staff hide a world. Every write is counted per person (games.world.write, games.map.save).
 *
 *   GET    /api/worlds[?page=]        published worlds, newest first
 *   GET    /api/worlds/mine           the caller's worlds, and their scripts the sandbox turned off (stopped_scripts)
 *   POST   /api/worlds                { title, summary? } → a new draft with an empty map
 *   GET    /api/worlds/:id            one world (published, or the caller's, or staff)
 *   GET    /api/worlds/:id/map        its map document, ETag = revision
 *   PUT    /api/worlds/:id/map        the owner saves (If-Match: revision); a running world reloads at once; a
 *                                        published world's new map whose players would start in the water is refused
 *   PATCH  /api/worlds/:id            { title?, summary?, status?, view? } owner: draft|published, 3d|top; staff: hidden|published
 *   GET    /api/worlds/:id/versions   its kept published versions, newest first (whoever may see the world)
 *   POST   /api/worlds/:id/versions/:n/restore   the owner puts version n's map and scripts back (If-Match: revision,
 *                                        required); a running world reloads the map at once, or restarts when the
 *                                        scripts changed; unkept draft work is never overwritten, nor is a published
 *                                        world put back to a map whose players would start in the water
 *   DELETE /api/worlds/:id            the owner or games staff
 */

/** The running worlds, as the routes see them (main.ts runs the changes in the router's admission chain). */
export interface WorldHostView {
  online(): Map<string, number>
  applyMap(id: string, map: MapFileV2): void
  changed(world: CreatorWorld | null, id: string): Promise<void>
  /**
   * Stops the world (its last save lands) and removes it with its place's rows; `within` runs in the transaction
   * that removes it (a staff deletion's moderation event).
   */
  remove(id: string, within?: (t: Tx) => Promise<void>): Promise<void>
  /** The world's scripts changed: a running world says so and stops, and the next join runs the new ones. */
  scriptsChanged(id: string): Promise<void>
}

export interface WorldRouteOptions {
  store: CreatorWorldStore
  host: WorldHostView
  /** The Network account behind a bearer token (networkAuth.resolveNetworkUser), or null. */
  resolveUser: (token: string) => Promise<NetworkUser | null>
  limits: GamesActorLimits
  address: (req: IncomingMessage) => string
  log: Logger
  perPerson: number
  /**
   * Events through Games' outbox, each in the transaction of the change it describes: games.world.published on a
   * world's first publication, games.moderation.action when staff hide, restore or delete someone else's world.
   */
  events?: { db: Db; sink: EventSink; siteUrl: string }
  /** Published worlds in OpenVibe.Search (searchIndex.ts), synced in the same transaction as the events. */
  search?: WorldSearchIndex
  /** The public site and its boot-time IndexNow client, shared with the key-file route. */
  indexNow?: { siteUrl: string; client: Pick<SharedIndexNow, 'enabled' | 'pingSoon'> }
  /** The share.v1 row next to each world (worlds/sharing.ts): a draft's Specific-people list, and the one check. */
  sharing?: WorldSharing
  /**
   * The stored share audiences (worlds/views.ts createWorldAudiences), read even when sharing is off: a world's views ref
   * needs its audience to be Everyone, and a published world narrowed to Only me or Specific people is read (its map,
   * its versions, a remix of it) only by those a draft admits. Left out, `sharing`'s read; with neither (no share rows
   * at all), no world carries a ref and a published world is anyone's.
   */
  audiences?: Pick<WorldAudiences, 'publicIds' | 'audienceOf'>
  /** Whether worlds' scripts run here (GAMES_CREATOR_SCRIPTS); they are kept either way. */
  scriptsRun?: boolean
  now?: () => number
}

const PAGE_SIZE = 24
/** A world's editors besides its owner; an invite link works this long (owner, 2026-10-27: "make teams"). */
const TEAM_MAX = 8
const INVITE_MS = 7 * 24 * 60 * 60 * 1000
const inviteHash = (token: string): string => createHash('sha256').update(token).digest('hex')
const META_BYTES = 16 * 1024
/** A map goes live in a published world only when its players start on ground (the check publishing makes). */
const startsOnGround: LiveMapCheck = (map) => {
  const parsed = parseMapFile(map)
  return parsed.ok && spawnOnGround(parsed.map)
}
const TITLE_MAX = 60
const SUMMARY_MAX = 280

type Problem = {
  status: number
  error: string
  detail?: string
  issues?: string[]
  revision?: string
}

export class RouteError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.error)
  }
}

export const fail = (
  status: number,
  error: string,
  extra: Omit<Problem, 'status' | 'error'> = {},
): never => {
  throw new RouteError({ status, error, ...extra })
}

/** Plain text of at most `max` characters: trimmed, control characters out, inner runs of space kept to one. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const visible = Array.from(value, (ch) => {
    const code = ch.charCodeAt(0)
    return code < 32 || code === 127 ? ' ' : ch
  }).join('')
  const text = visible.replace(/\s+/g, ' ').trim()
  return text.length > max ? null : text
}

export function isStaff(user: NetworkUser | null): boolean {
  return user?.rank === 'owner' || user?.rank === 'admin' || user?.rank === 'moderator'
}

export function isGamesStaff(user: NetworkUser | null): boolean {
  return user?.rank === 'owner' || user?.rank === 'admin'
}

/** `everyone`: the world's share audience is Everyone now (views.ts everyonesWorlds), the gate on its views ref. */
function publicView(world: CreatorWorld, online: number, everyone: boolean) {
  return {
    id: world.id,
    title: world.title,
    summary: world.summary,
    owner: world.ownerName,
    plays: world.plays,
    online,
    published_at: world.publishedAt === null ? null : new Date(world.publishedAt).toISOString(),
    updated_at: new Date(world.updatedAt).toISOString(),
    play_url: `/play?world=${world.id}`,
    // A remix credits the world it copied (as it was then); remixes counts how often others copied this one.
    remixed_from: world.remixedFrom
      ? {
          id: world.remixedFrom.id,
          title: world.remixedFrom.title,
          owner: world.remixedFrom.owner,
          url: `/worlds/${world.remixedFrom.id}`,
          // The source's published version that was copied (migration 0025); null when unknown.
          version: world.remixedFrom.version,
        }
      : null,
    remixes: world.remixes,
    // '3d' (first person) or 'top' (straight down on the player, a 2D view; migration 0017).
    view: world.view,
    // The published version players get (migration 0024); 0 before the first publication.
    version: world.version,
    // Its name in OpenVibe.Media's views (views.ts); null while it is not everyone's (a draft, taken down, or narrowed
    // on its Share sheet while still published), and then it shows none.
    views_ref: worldViewRef(world, everyone ? 'public' : null),
  }
}

function ownerView(world: CreatorWorld, online: number, everyone: boolean) {
  return {
    ...publicView(world, online, everyone),
    status: world.status,
    revision: world.revision,
    created_at: new Date(world.createdAt).toISOString(),
    edit_url: `/editor?world=${world.id}`,
  }
}

/** An If-Match header as a bare revision: Cloudflare hands the browser a weak `W/"…"` form of the ETag. */
export function parseIfMatch(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header
  const value = String(raw ?? '')
    .trim()
    .replace(/^W\//, '')
    .replace(/"/g, '')
  return value || null
}

export function readBody(
  req: IncomingMessage,
  max: number,
): Promise<{ text: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) {
        over = true
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8'), bytes: size }))
    req.on('close', () => {
      if (over) reject(new RouteError({ status: 413, error: 'too_large' }))
    })
    req.on('error', reject)
  })
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return fail(400, 'invalid_json')
  }
}

export function createWorldRoutes(opts: WorldRouteOptions) {
  const now = opts.now ?? Date.now
  const online = (id: string): number => opts.host.online().get(id) ?? 0
  /** Whether this world is everyone's now: published and its share audience Everyone (views.ts). */
  const audiences = opts.audiences ?? opts.sharing ?? null
  const everyoneOf = async (world: CreatorWorld): Promise<boolean> =>
    (await everyonesWorlds([world], audiences)).has(world.id)
  /** A published world anyone may read: its audience Everyone or Anyone with the link (no share rows: published is). */
  const openToAnyone = async (world: CreatorWorld): Promise<boolean> => {
    if (!audiences) return true
    const audience = await audiences.audienceOf(world).catch(() => 'private' as const)
    return audience === 'public' || audience === 'link'
  }
  /** Runs a change with its events in one transaction (or without events when the outbox is off). */
  const withEvents = <T>(
    fn: (enqueue: (event: EventInput) => Promise<void>, t: Tx | null) => Promise<T>,
  ): Promise<T> => {
    const events = opts.events?.sink.enabled ? opts.events : null
    return events
      ? events.db.tx((t) => fn((event) => events.sink.enqueue(t, event), t))
      : fn(async () => {}, null)
  }

  const send = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    })
    res.end(JSON.stringify(body))
  }

  const bearer = (req: IncomingMessage): string | null =>
    /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null

  /** The caller's Network account, or null for a guest / no token. */
  const caller = async (req: IncomingMessage): Promise<NetworkUser | null> => {
    const token = bearer(req)
    if (!token) return null
    const user = await opts.resolveUser(token)
    return user?.subjectId ? user : null
  }

  const signedIn = async (req: IncomingMessage): Promise<NetworkUser & { subjectId: string }> => {
    const user = await caller(req)
    if (!user?.subjectId)
      fail(401, 'sign_in_required', { detail: 'Sign in with your OpenVibe account.' })
    return user as NetworkUser & { subjectId: string }
  }

  /**
   * A world the caller may see: published and open (its share audience Everyone or Anyone with the link), theirs, staff,
   * on its team (migration 0015), or one the owner shared with them (share.v1, `people`): a draft, or a published world
   * narrowed on its Share sheet (the sheet leaves the status published). A hidden world stays its owner's and staff's.
   * Anything else is not found, and an audience that cannot be read admits nobody new.
   */
  const visible = async (id: string, user: NetworkUser | null): Promise<CreatorWorld> => {
    const world = CREATOR_WORLD_ID.test(id) ? await opts.store.get(id) : null
    if (!world) return fail(404, 'world_not_found')
    if (isStaff(user) || world.ownerSubject === user?.subjectId) return world
    if (world.status === 'hidden') return fail(404, 'world_not_found')
    if (world.status === 'published' && (await openToAnyone(world))) return world
    if (user?.subjectId && (await opts.store.isMember(world.id, user.subjectId))) return world
    if (user?.subjectId && opts.sharing && (await opts.sharing.canView(user, world.id).catch(() => false))) return world
    return fail(404, 'world_not_found')
  }

  /** A world the caller may build: theirs, or one whose team they are on. */
  const editable = async (
    id: string,
    user: NetworkUser & { subjectId: string },
  ): Promise<{ world: CreatorWorld; role: 'owner' | 'editor' }> => {
    const world = CREATOR_WORLD_ID.test(id) ? await opts.store.get(id) : null
    if (!world) return fail(404, 'world_not_found')
    if (world.ownerSubject === user.subjectId) return { world, role: 'owner' }
    if (await opts.store.isMember(world.id, user.subjectId)) return { world, role: 'editor' }
    return fail(404, 'world_not_found')
  }

  const limited = (
    kind: 'publicRead' | 'mapSave',
    req: IncomingMessage,
    res: ServerResponse,
    actor: string,
  ): Promise<boolean> => opts.limits[kind](req, res, actor)

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (path === '/api/worlds' && method === 'GET') {
      if (!(await limited('publicRead', req, res, `ip:${opts.address(req)}`))) return
      const page = Number(url.searchParams.get('page') ?? '1')
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000) fail(400, 'invalid_query')
      const rows = await opts.store.listPublished(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE)
      const shown = rows.slice(0, PAGE_SIZE)
      const everyone = await everyonesWorlds(shown, audiences)
      send(res, 200, {
        worlds: shown.map((w) => publicView(w, online(w.id), everyone.has(w.id))),
        page,
        more: rows.length > PAGE_SIZE,
      })
      return
    }

    if (path === '/api/worlds/mine' && method === 'GET') {
      const user = await signedIn(req)
      const worlds = await opts.store.listByOwner(user.subjectId)
      const team = await opts.store.listByMember(user.subjectId)
      const everyone = await everyonesWorlds([...worlds, ...team], audiences)
      // The owner's scripts the sandbox turned off, by world, while the world still has that script (migration 0034),
      // each with the version to put back. Null when they could not be read: the page says so, never "none".
      const stops = await opts.store.scriptStops(worlds.map((w) => w.id)).then(
        (rows) => {
          const byWorld: Record<string, unknown[]> = {}
          for (const r of rows)
            (byWorld[r.worldId] ??= []).push({
              script: r.scriptId,
              version: r.scriptVersion,
              reason: r.reason,
              stopped_at: new Date(r.stoppedAt).toISOString(),
              restore_version: r.restoreVersion,
              // The scripts this was read with: the card's put-back sends it (If-Scripts-Match), so a fix saved
              // since (another tab, a team editor) is never replaced by the version before the script.
              scripts_revision: r.scriptsRevision,
            })
          return byWorld
        },
        (err: unknown) => {
          opts.log.warn('creator script stops not read', { error: String(err) })
          return null
        },
      )
      send(res, 200, {
        worlds: worlds.map((w) => ownerView(w, online(w.id), everyone.has(w.id))),
        stopped_scripts: stops,
        // Worlds on someone else's team: edit and try them; their owner publishes, renames and deletes.
        team: team.map((w) => ({ ...ownerView(w, online(w.id), everyone.has(w.id)), role: 'editor' })),
        max: opts.perPerson,
        limits: CREATOR_MAP_LIMITS,
        staff: isStaff(user),
      })
      return
    }

    if (path === '/api/worlds' && method === 'POST') {
      const user = await signedIn(req)
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      const body = parseJson((await readBody(req, META_BYTES)).text) as Record<
        string,
        unknown
      > | null
      const title = cleanText(body?.title, TITLE_MAX)
      const summary = body?.summary === undefined ? '' : cleanText(body.summary, SUMMARY_MAX)
      if (!title) fail(422, 'invalid_title', { detail: `A title of 1 to ${TITLE_MAX} characters.` })
      if (summary === null)
        fail(422, 'invalid_summary', { detail: `At most ${SUMMARY_MAX} characters.` })
      if ((await opts.store.countByOwner(user.subjectId)) >= opts.perPerson)
        fail(409, 'world_limit', {
          detail: `You can keep ${opts.perPerson} worlds. Delete one to make another.`,
        })
      const world = await opts.store.create({
        ownerSubject: user.subjectId,
        ownerName: user.name,
        title: title as string,
        summary: summary as string,
        map: starterCreatorMap(),
        now: now(),
      })
      await opts.sharing?.register(world).catch((err) => opts.log.warn('world share row not registered', { world: world.id, error: String(err?.message ?? err) }))
      opts.log.info('creator world created', { world: world.id })
      send(res, 201, ownerView(world, 0, await everyoneOf(world)))
      return
    }

    // POST /api/worlds/:id/remix: a published world (or one of your own) copied into a new draft of yours, credited
    // (owner, 2026-10-27: "other people can make games just like the same way you can copy our game"). The copy is
    // yours to change and publish; the original is untouched and counts the remix.
    const remix = /^\/api\/worlds\/([^/]+)\/remix$/.exec(path)
    if (remix && method === 'POST') {
      const user = await signedIn(req)
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      // Another's world is remixed only while it is published and the caller may read it (the same gate as its map:
      // open to anyone, or narrowed to Specific people and they are listed, on its team, or staff): a remix copies its
      // map. A draft or a hidden world stays its owner's to copy.
      const source = await visible(remix[1] ?? '', user).catch((err: unknown) => {
        if (err instanceof RouteError) return null
        throw err
      })
      const own = !!source && source.ownerSubject === user.subjectId
      if (!source || (!own && source.status !== 'published')) fail(404, 'not_found')
      if ((await opts.store.countByOwner(user.subjectId)) >= opts.perPerson)
        fail(409, 'world_limit', {
          detail: `You can keep ${opts.perPerson} worlds. Delete one to make another.`,
        })
      const stored = await opts.store.map((source as CreatorWorld).id)
      if (!stored) fail(404, 'not_found')
      const src = source as CreatorWorld
      const copied = stored as { map: unknown; revision: string }
      // The credit names the published version copied: a published world's map is its newest version (each save
      // while published makes one), so it is that number unless the map changed between the two reads.
      const version =
        src.status === 'published' && src.version > 0 && copied.revision === src.revision
          ? src.version
          : null
      const world = await opts.store.create({
        ownerSubject: user.subjectId,
        ownerName: user.name,
        title: `${src.title.slice(0, TITLE_MAX - 8).trimEnd()} (remix)`,
        summary: src.summary,
        map: copied.map,
        now: now(),
        remixedFrom: { id: src.id, title: src.title, owner: src.ownerName, version },
        view: src.view,
      })
      await opts.sharing?.register(world).catch((err) => opts.log.warn('remix share row not registered', { world: world.id, error: String(err?.message ?? err) }))
      if (!own) await opts.store.countRemix(src.id)
      opts.log.info('creator world remixed', { world: world.id, from: src.id, version })
      send(res, 201, ownerView(world, 0, await everyoneOf(world)))
      return
    }

    // GET/PUT /api/worlds/:id/scripts: the world's own games-quickjs@1 mods (docs/mods.md "Scripts in creator worlds"),
    // the owner's to change and staff's to read. A save that passes the content package's checks stops a running world
    // (it says so first) so the next join runs the new scripts. `running` says whether this server runs them at all.
    // The list answers its revision as an ETag, and a save may carry the revision it read (If-Match): one that has
    // moved since is refused (409 stale_scripts) instead of being overwritten. A save without If-Match still replaces
    // the list; the Scripts sheet and "Add to a world" both carry what they read.
    const scriptsMatch = /^\/api\/worlds\/([^/]+)\/scripts$/.exec(path)
    if (scriptsMatch && (method === 'GET' || method === 'PUT')) {
      const user = await signedIn(req)
      const sid = scriptsMatch[1] ?? ''
      if (method === 'GET') {
        const world = CREATOR_WORLD_ID.test(sid) ? await opts.store.get(sid) : null
        const onTeam = !!world && (await opts.store.isMember(world.id, user.subjectId))
        if (!world || (world.ownerSubject !== user.subjectId && !onTeam && !isStaff(user)))
          fail(404, 'world_not_found')
        const scripts = (await opts.store.scripts(sid)) ?? []
        send(
          res,
          200,
          { scripts, limits: CREATOR_SCRIPT_LIMITS, running: opts.scriptsRun === true },
          { etag: `"${scriptsRevision(scripts)}"` },
        )
        return
      }
      await editable(sid, user)
      if (!(await limited('mapSave', req, res, `world:${user.subjectId}`))) return
      const { text } = await readBody(req, CREATOR_SCRIPT_LIMITS.bytes + 16 * 1024)
      const body = parseJson(text) as { scripts?: unknown } | null
      const checked = creatorScriptsOf(body?.scripts)
      if (checked.issues.length)
        fail(422, 'scripts_invalid', { issues: checked.issues.slice(0, 40) })
      // Stored as the creator wrote them; the server sets `granted` when it loads them.
      const stored = checked.scripts.map(({ granted: _granted, ...mod }) => mod)
      // The revision of the list this save was built on, when it sends one: a list that moved since (another
      // editor's save, a version put back) is refused, never overwritten by what was read before it.
      const ifMatch = parseIfMatch(req.headers['if-match'])
      const saved = await opts.store.saveScripts(sid, stored, now(), ifMatch)
      if (saved === 'conflict')
        fail(409, 'stale_scripts', {
          detail:
            "The world's scripts changed while you were working on them. Nothing was overwritten: read them again and save.",
        })
      if (!saved) fail(404, 'world_not_found')
      await opts.host.scriptsChanged(sid)
      opts.log.info('creator world scripts saved', { world: sid, scripts: stored.length })
      // A save answers the revision of the list it stored — read back as stored, the way the next GET reads it — so a
      // caller that saves again (the Scripts sheet) is checked against what is there now. Another save that landed
      // between this one and that read makes the revision not this save's to hand out, and then none is answered.
      const back = (await opts.store.scripts(sid)) ?? []
      const ours = canonicalJson(back) === canonicalJson(stored)
      send(
        res,
        200,
        { scripts: stored, running: opts.scriptsRun === true },
        ours ? { etag: `"${scriptsRevision(back)}"` } : {},
      )
      return
    }

    // ── The team (migration 0015): editors besides the owner, who join through the owner's invite link ──
    //   GET    /api/worlds/:id/team             → { owner, members, invite_expires_at? } (owner and editors)
    //   POST   /api/worlds/:id/invite           → { token, url, expires_at } (owner; a new link replaces the old)
    //   DELETE /api/worlds/:id/invite           → stops the link (owner)
    //   POST   /api/worlds/join { token }       → joins the team; answers the world as its editor sees it
    //   DELETE /api/worlds/:id/team/:subject    → the owner removes an editor, or an editor leaves
    if (path === '/api/worlds/join' && method === 'POST') {
      const user = await signedIn(req)
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      const body = parseJson((await readBody(req, META_BYTES)).text) as { token?: unknown } | null
      const token = typeof body?.token === 'string' ? body.token : ''
      const world = /^[A-Za-z0-9_-]{20,64}$/.test(token)
        ? await opts.store.byInvite(inviteHash(token), now())
        : null
      if (!world)
        fail(404, 'invite_not_found', { detail: 'That invite link has run out or was stopped.' })
      const w = world as CreatorWorld
      if (w.ownerSubject !== user.subjectId) {
        const members = await opts.store.members(w.id)
        if (!members.some((m) => m.subject === user.subjectId) && members.length >= TEAM_MAX)
          fail(409, 'team_full', {
            detail: `A world's team takes ${TEAM_MAX} people besides its owner.`,
          })
        await opts.store.addMember(w.id, user.subjectId, user.name, now())
        opts.log.info('creator world team joined', { world: w.id })
      }
      send(res, 200, {
        ...ownerView(w, online(w.id), await everyoneOf(w)),
        role: w.ownerSubject === user.subjectId ? 'owner' : 'editor',
      })
      return
    }
    const teamMatch = /^\/api\/worlds\/([^/]+)\/(team|invite)(?:\/([^/]+))?$/.exec(path)
    if (teamMatch) {
      const user = await signedIn(req)
      const [, tid = '', what, who] = teamMatch
      const { world, role } = await editable(tid, user)
      if (what === 'team' && method === 'GET' && who === undefined) {
        const members = await opts.store.members(world.id)
        send(res, 200, {
          owner: world.ownerName,
          role,
          max: TEAM_MAX,
          members: members.map((m) => ({
            subject: m.subject,
            name: m.name,
            added_at: new Date(m.addedAt).toISOString(),
          })),
          ...(role === 'owner'
            ? {
                invite_expires_at: await opts.store
                  .inviteExpires(world.id, now())
                  .then((at) => (at ? new Date(at).toISOString() : null)),
              }
            : {}),
        })
        return
      }
      if (what === 'team' && method === 'DELETE' && who !== undefined) {
        // `me` is the caller (an editor leaving); the owner removes anyone by subject.
        const target = who === 'me' ? user.subjectId : who
        if (role !== 'owner' && target !== user.subjectId) fail(404, 'not_found')
        await opts.store.removeMember(world.id, target)
        send(res, 200, { ok: true })
        return
      }
      if (what === 'invite' && who === undefined && (method === 'POST' || method === 'DELETE')) {
        if (role !== 'owner') fail(404, 'not_found')
        if (method === 'DELETE') {
          await opts.store.setInvite(world.id, null, null)
          send(res, 200, { ok: true })
          return
        }
        const token = randomBytes(24).toString('base64url')
        const expires = now() + INVITE_MS
        await opts.store.setInvite(world.id, inviteHash(token), expires)
        send(res, 201, {
          token,
          url: `/worlds?join=${token}`,
          expires_at: new Date(expires).toISOString(),
        })
        return
      }
      fail(404, 'not_found')
    }

    const match = /^\/api\/worlds\/([^/]+)(\/map|\/versions(?:\/(\d{1,6})\/restore)?)?$/.exec(path)
    if (!match) fail(404, 'not_found')
    const id = match?.[1] ?? ''
    const sub = match?.[2]
    const isMap = sub === '/map'

    if (sub === '/versions' && method === 'GET') {
      const user = await caller(req)
      if (!user && !(await limited('publicRead', req, res, `ip:${opts.address(req)}`))) return
      const world = await visible(id, user)
      const versions = await opts.store.versions(id)
      send(res, 200, {
        version: world.version,
        versions: versions.map((v) => ({
          version: v.version,
          title: v.title,
          revision: v.revision,
          published_at: new Date(v.publishedAt).toISOString(),
          // The scripts that ran with it (id and version, never their source); null when it was kept before they
          // were recorded.
          scripts: v.scripts,
          // What players get now: the newest version, while the world is published.
          live: world.status === 'published' && v.version === world.version,
        })),
      })
      return
    }

    if (match?.[3] && method === 'POST') {
      const user = await signedIn(req)
      const world = CREATOR_WORLD_ID.test(id) ? await opts.store.get(id) : null
      if (!world || world.ownerSubject !== user.subjectId) return fail(404, 'world_not_found')
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      // The owner restores what they saw: the map's revision is required, so a stale page cannot replace newer work.
      const ifMatch = parseIfMatch(req.headers['if-match'])
      if (!ifMatch)
        return fail(428, 'revision_required', {
          detail: 'Send If-Match with the map revision you are replacing.',
          revision: world.revision,
        })
      const version = Number(match[3])
      // Optional: the scripts revision the caller saw (/worlds, a script the sandbox turned off). Scripts saved since
      // are refused like a map that moved.
      const scriptsIfMatch = parseIfMatch(req.headers['if-scripts-match'])
      const result = await opts.store.restoreVersion(
        id,
        version,
        ifMatch,
        now(),
        startsOnGround,
        scriptsIfMatch,
      )
      if (!result) return fail(404, 'version_not_found')
      // Both refusals below come after the store matched If-Match against the revision it locked, so that revision is
      // the one there now: the one read above may be older (another tab saved the same map back in between).
      if (result === 'unplayable')
        return fail(422, 'spawn_not_on_ground', {
          detail: `Version ${version} would start players in the water, so nothing changed. Put back another version, or move the Spawn point onto ground in the editor and save.`,
          revision: ifMatch,
        })
      if (result === 'conflict') {
        const current = await opts.store.get(id)
        return fail(409, 'stale_revision', current ? { revision: current.revision } : {})
      }
      if (result === 'draft_not_kept')
        return fail(409, 'draft_not_kept', {
          detail:
            'The world has changes to its map or scripts that are not a kept version. Publish them, or keep a copy, before putting a version back.',
          revision: ifMatch,
        })
      const restored = result.world
      // Its scripts came back too: a running world says so and stops, and the next join runs the map and scripts of
      // that version together. Only the map changed: the running world reloads it at once. Putting back the map and
      // scripts the world has already changes nothing: no new version, no reload.
      if (result.scriptsChanged) await opts.host.scriptsChanged(id)
      else if (restored.revision !== world.revision) {
        const stored = await opts.store.map(id)
        if (stored) opts.host.applyMap(id, stored.map as MapFileV2)
      }
      if (result.scriptsChanged || restored.revision !== world.revision)
        opts.log.info('creator world version restored', {
          world: id,
          version,
          now: restored.version,
          scripts: result.scriptsChanged,
        })
      send(res, 200, ownerView(restored, online(id), await everyoneOf(restored)), { etag: `"${restored.revision}"` })
      return
    }
    if (sub && !isMap) fail(405, 'method_not_allowed')

    if (isMap && method === 'GET') {
      const user = await caller(req)
      if (!user && !(await limited('publicRead', req, res, `ip:${opts.address(req)}`))) return
      await visible(id, user)
      const stored = await opts.store.map(id)
      if (!stored) fail(404, 'world_not_found')
      send(res, 200, stored?.map, { etag: `"${stored?.revision}"`, 'cache-control': 'no-cache' })
      return
    }

    if (isMap && (method === 'PUT' || method === 'POST')) {
      const user = await signedIn(req)
      await editable(id, user)
      if (!(await limited('mapSave', req, res, `world:${user.subjectId}`))) return
      const { text, bytes } = await readBody(req, CREATOR_MAP_LIMITS.bytes + 64 * 1024)
      const parsed = parseMapFile(parseJson(text))
      if (!parsed.ok) fail(422, 'map_invalid', { issues: parsed.issues.slice(0, 40) })
      const map = (parsed as { map: MapFileV2 }).map
      const issues = creatorMapIssues(map, bytes)
      if (issues.length) fail(422, 'map_invalid', { issues })
      const { revision: _client, ...doc } = map
      const ifMatch = parseIfMatch(req.headers['if-match'])
      const saved = await opts.store.saveMap(id, doc, ifMatch, now(), startsOnGround)
      if (saved === null) fail(404, 'world_not_found')
      if (saved === 'unplayable')
        fail(422, 'spawn_not_on_ground', {
          detail:
            'Not saved: this world is published and players would start in the water. Move the Spawn point onto ground, then save.',
        })
      if (saved === 'conflict') {
        const current = await opts.store.get(id)
        fail(409, 'stale_revision', current ? { revision: current.revision } : {})
      }
      const world = saved as CreatorWorld
      void opts.store.rename(user.subjectId, user.name).catch(() => undefined)
      opts.host.applyMap(id, doc as MapFileV2)
      send(
        res,
        200,
        { ok: true, live: true, revision: world.revision },
        { etag: `"${world.revision}"` },
      )
      return
    }

    if (!isMap && method === 'GET') {
      const user = await caller(req)
      if (!user && !(await limited('publicRead', req, res, `ip:${opts.address(req)}`))) return
      const world = await visible(id, user)
      const mine = user?.subjectId === world.ownerSubject
      const everyone = await everyoneOf(world)
      send(
        res,
        200,
        mine || isStaff(user)
          ? ownerView(world, online(id), everyone)
          : publicView(world, online(id), everyone),
      )
      return
    }

    if (!isMap && method === 'PATCH') {
      const user = await signedIn(req)
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      const body = parseJson((await readBody(req, META_BYTES)).text) as Record<
        string,
        unknown
      > | null
      const world = CREATOR_WORLD_ID.test(id) ? await opts.store.get(id) : null
      const mine = !!world && world.ownerSubject === user.subjectId
      if (!world || (!mine && !isStaff(user))) return fail(404, 'world_not_found')
      const patch: {
        title?: string
        summary?: string
        status?: CreatorWorldStatus
        view?: CreatorWorldView
      } = {}
      if (body?.title !== undefined) {
        if (!mine) fail(403, 'owner_only')
        const title = cleanText(body.title, TITLE_MAX)
        if (!title)
          fail(422, 'invalid_title', { detail: `A title of 1 to ${TITLE_MAX} characters.` })
        patch.title = title as string
      }
      if (body?.summary !== undefined) {
        if (!mine) fail(403, 'owner_only')
        const summary = cleanText(body.summary, SUMMARY_MAX)
        if (summary === null)
          fail(422, 'invalid_summary', { detail: `At most ${SUMMARY_MAX} characters.` })
        patch.summary = summary as string
      }
      if (body?.view !== undefined) {
        if (!mine) fail(403, 'owner_only')
        if (body.view !== '3d' && body.view !== 'top')
          fail(422, 'invalid_view', { detail: 'A view is 3d or top.' })
        patch.view = body.view as CreatorWorldView
      }
      if (body?.status !== undefined) {
        const status = body.status
        if (status !== 'draft' && status !== 'published' && status !== 'hidden')
          fail(422, 'invalid_status')
        if (isStaff(user) && !mine) {
          // Staff take a world down or put it back; they never edit it.
          if (status === 'draft') fail(422, 'invalid_status')
        } else {
          if (status === 'hidden') fail(403, 'staff_only')
          if (world.status === 'hidden')
            fail(403, 'world_hidden', {
              detail: 'Staff took this world down. Ask on openvibe.help to bring it back.',
            })
        }
        patch.status = status as CreatorWorldStatus
        // The owner's first step from draft to public: a world whose players would start in the water stays a draft.
        // Staff putting back a world they took down, and publishing again, pass as before.
        if (mine && status === 'published' && world.status === 'draft') {
          const stored = await opts.store.map(id)
          const parsed = parseMapFile(stored?.map ?? null)
          if (!parsed.ok || !spawnOnGround(parsed.map))
            fail(422, 'spawn_not_on_ground', {
              detail:
                'Players would start in the water. Open the editor, put the Spawn point on ground, save, then publish.',
            })
        }
      }
      const updated = await withEvents(async (enqueue, t) => {
        const next = await opts.store.update(id, patch, now())
        if (!next) return null
        // Search follows what the page shows: a published world's title and summary, or a tombstone.
        if (t && opts.search) await opts.search.sync(t, next)
        if (mine && patch.status === 'published' && world.publishedAt === null)
          await enqueue(worldPublishedEvent(next, opts.events?.siteUrl ?? ''))
        if (!mine && patch.status && patch.status !== world.status)
          await enqueue(
            moderationEvent(
              patch.status === 'hidden' ? 'world.hidden' : 'world.restored',
              { type: 'world', id, ownerSubject: world.ownerSubject },
              actorFor(user.subjectId),
              { details: { from: world.status, to: patch.status } },
            ),
          )
        return next
      })
      if (!updated) return fail(404, 'world_not_found')
      const indexNow = opts.indexNow
      // withEvents has committed (or the standalone update finished). Nominate only a public
      // canonical page, never a draft, hidden world, unchanged replay or editor-only view change.
      if (
        indexNow?.client.enabled &&
        updated.status === 'published' &&
        (world.status !== 'published' ||
          world.title !== updated.title ||
          world.summary !== updated.summary)
      ) {
        try {
          const canonical = new URL(`/worlds/${encodeURIComponent(updated.id)}`, indexNow.siteUrl)
          const sitemap = new URL('/sitemap.xml', canonical)
          indexNow.client.pingSoon([canonical.href, sitemap.href])
        } catch {
          opts.log.warn('World IndexNow queue failed', { world: id })
        }
      }
      if (patch.status) {
        await opts.sharing?.syncFromStatus(id, patch.status).catch((err) => opts.log.warn('world share audience not synced', { world: id, error: String(err?.message ?? err) }))
      }
      if (mine) void opts.store.rename(user.subjectId, user.name).catch(() => undefined)
      if (patch.status && patch.status !== world.status) {
        opts.log.info('creator world status', {
          world: id,
          from: world.status,
          to: patch.status,
          staff: !mine,
        })
        await opts.host.changed(updated, id)
      }
      send(res, 200, ownerView(updated as CreatorWorld, online(id), await everyoneOf(updated as CreatorWorld)))
      return
    }

    if (!isMap && method === 'DELETE') {
      const user = await signedIn(req)
      if (!(await opts.limits.worldWrite(req, res, `world:${user.subjectId}`))) return
      const world = CREATOR_WORLD_ID.test(id) ? await opts.store.get(id) : null
      if (!world || (world.ownerSubject !== user.subjectId && !isGamesStaff(user)))
        return fail(404, 'world_not_found')
      const byStaff = world.ownerSubject !== user.subjectId
      const events = opts.events?.sink.enabled ? opts.events : null
      await opts.host.remove(
        id,
        events
          ? async (t) => {
              await opts.search?.remove(t, id)
              if (byStaff)
                await events.sink.enqueue(
                  t,
                  moderationEvent(
                    'world.deleted',
                    { type: 'world', id, ownerSubject: world.ownerSubject },
                    actorFor(user.subjectId),
                    { details: { status: world.status } },
                  ),
                )
            }
          : undefined,
      )
      opts.log.info('creator world deleted', {
        world: id,
        staff: world.ownerSubject !== user.subjectId,
      })
      res.writeHead(204, { 'cache-control': 'no-store' })
      res.end()
      return
    }

    fail(405, 'method_not_allowed')
  }

  /** true when the request was /api/worlds… (answered, or being answered). */
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = new URL(req.url ?? '/', 'http://games.local')
    if (url.pathname !== '/api/worlds' && !url.pathname.startsWith('/api/worlds/')) return false
    route(req, res, url).catch((err: unknown) => {
      if (res.headersSent) return
      if (err instanceof RouteError) {
        const { status, ...body } = err.problem
        send(res, status, body)
        return
      }
      opts.log.warn('worlds request failed', {
        error: String((err as Error | undefined)?.message ?? err),
      })
      send(res, 500, { error: 'internal' })
    })
    return true
  }
}
