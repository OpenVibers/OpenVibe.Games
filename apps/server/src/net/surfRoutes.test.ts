import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { openTestDb } from '@openvibe/persistence/testing'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { sql, type Db } from 'openvibe-sdk/db'
import { encodeSurfTrack } from '@openvibe/gameplay'
import { handleSurfRead } from './surfRoutes.js'
import { PgSurfRecords } from '../platform/surfRuns.js'
import { canonicalJson, type SurfRunReceipt } from '../game/surfReceipt.js'

/**
 * The public surf reads: the map id is the Source map name (`surf_lagoon`), the
 * old hyphenated id is a 308 alias (with its ghost and query string), and the
 * catalogue only ever names the canonical form.
 */

let server: Server | null = null

afterEach(async () => {
  if (!server) return
  await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

async function serve(db?: Db): Promise<string> {
  db ??= await openTestDb()
  server = createServer((req, res) => {
    if (!handleSurfRead(req, res, { db: db!, networkAuthUrl: null })) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not_found"}')
    }
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('surf map reads', () => {
  it('lists the canonical map ids and names', async () => {
    const base = await serve()
    const res = await fetch(`${base}/api/surf/maps`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { maps: { id: string; name: string }[] }
    expect(body.maps.map((m) => m.id)).toEqual(['surf_lagoon', 'surf_canyon', 'surf_orbit'])
    expect(body.maps.every((m) => m.name === m.id)).toBe(true)
  })

  it('answers the canonical map id', async () => {
    const base = await serve()
    const res = await fetch(`${base}/api/surf/maps/surf_lagoon`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { map: { id: string; name: string } }
    expect(body.map).toMatchObject({ id: 'surf_lagoon', name: 'surf_lagoon' })
  })

  it.each([
    ['/api/surf/maps/surf-lagoon', '/api/surf/maps/surf_lagoon'],
    ['/api/surf/maps/surf-lagoon/ghost', '/api/surf/maps/surf_lagoon/ghost'],
  ])('%s is a 308 to %s', async (path, location) => {
    const base = await serve()
    const res = await fetch(`${base}${path}`, { redirect: 'manual' })
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe(location)
  })

  it('keeps the query string through the API redirect', async () => {
    const base = await serve()
    const res = await fetch(`${base}/api/surf/maps/surf-lagoon/ghost?of=wr`, {
      redirect: 'manual',
    })
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe('/api/surf/maps/surf_lagoon/ghost?of=wr')
  })

  it('answers an unknown map with 404, never the old id', async () => {
    const base = await serve()
    const res = await fetch(`${base}/api/surf/maps/surf-missing`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'unknown_map' })
  })
})

describe('surf run receipts', () => {
  const PERSON = 'usr_01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const DIGEST = `sha256:${'ab'.repeat(32)}`
  const track = [
    { tick: 10, x: 0, y: 5, z: 0, yaw: 0 },
    { tick: 11, x: 0.5, y: 4.9, z: -0.25, yaw: 0.1 },
    { tick: 12, x: 1, y: 4.8, z: -0.5, yaw: 0.2 },
  ]

  async function recordRun(db: Db, id: string, mapDigest: string | null) {
    await new PgSurfRecords(db).record({
      id,
      mapId: 'surf_lagoon',
      accountKey: PERSON,
      playerName: 'Receipt Tester',
      timeMs: 12_345,
      splits: [4_000, 12_345],
      track,
      tickRate: 100,
      startedTick: 10,
      finishedTick: 1_244,
      startFrac: 0,
      finishFrac: 0.5,
      fails: 0,
      createdAt: 1_700_000_000_000,
      runtime: 'openvibe-browser',
      mapDigest,
    })
  }

  it('serves a run receipt anyone can recompute, with no name or account', async () => {
    const db = await openTestDb()
    await recordRun(db, 'run0receipt0a', DIGEST)
    const base = await serve(db)
    const res = await fetch(`${base}/api/surf/runs/run0receipt0a`)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('Receipt Tester')
    expect(text).not.toContain(PERSON)
    const receipt = JSON.parse(text) as SurfRunReceipt
    expect(receipt).toMatchObject({
      kind: 'openvibe.games/surf-run-receipt@1',
      run: {
        id: 'run0receipt0a',
        map: 'surf_lagoon',
        timeMs: 12_345,
        splits: [4_000, 12_345],
        personalBest: true,
      },
      runtime: { id: 'openvibe-browser', tickRate: 100, timedBy: 'server' },
      map: { id: 'surf_lagoon', author: 'OpenVibe', digest: DIGEST },
      track: { samples: 3 },
      comparable: `openvibe-browser/surf_lagoon@${DIGEST}/100`,
    })
    const row = await db.maybe<{ track: Uint8Array }>(
      sql`SELECT track FROM surf_runs WHERE id = 'run0receipt0a'`,
    )
    expect(receipt.track.sha256).toBe(createHash('sha256').update(row!.track).digest('hex'))
    const { sha256, ...body } = receipt
    expect(sha256).toBe(createHash('sha256').update(canonicalJson(body)).digest('hex'))
  })

  it('says a run stored before receipts has no known map and compares with nothing', async () => {
    const db = await openTestDb()
    // The release before this one inserted without runtime or map digest.
    await db.exec(sql`
      INSERT INTO surf_runs (id, map_id, account_key, player_name, time_ms, splits, track, is_pb, created_at)
      VALUES ('run0old0', 'surf_canyon', ${PERSON}, 'Old', 20000, '[20000]'::jsonb,
              ${gzipSync(Buffer.from(encodeSurfTrack(track, 100, 10)))}, true, 1)
    `)
    const base = await serve(db)
    const res = await fetch(`${base}/api/surf/runs/run0old0`)
    const receipt = (await res.json()) as SurfRunReceipt
    expect(receipt.runtime).toMatchObject({ id: 'openvibe-browser', tickRate: 100 })
    expect(receipt.map).toEqual({ id: 'surf_canyon', author: 'OpenVibe', digest: null })
    expect(receipt.comparable).toBeNull()
  })

  it('answers an unknown or malformed run id with 404', async () => {
    const base = await serve()
    for (const id of ['run0missing', 'NOT_AN_ID', 'x'.repeat(65)]) {
      const res = await fetch(`${base}/api/surf/runs/${id}`)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'unknown_run' })
    }
  })

  it('answers 503, not 404, when the database fails', async () => {
    const failing = {
      maybe: async () => {
        throw new Error('connection reset')
      },
    } as unknown as Db
    const base = await serve(failing)
    const res = await fetch(`${base}/api/surf/runs/run0receipt0a`)
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
