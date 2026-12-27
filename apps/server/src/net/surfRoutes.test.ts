import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { openTestDb } from '@openvibe/persistence/testing'
import { gzipSync } from 'node:zlib'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

  async function recordRun(db: Db, id: string, mapDigest: string | null, mapId = 'surf_lagoon') {
    await new PgSurfRecords(db).record({
      id,
      mapId,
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

  it('pairs a signed synthetic Source run with the browser receipt for the same map only', async () => {
    const db = await openTestDb()
    await recordRun(db, 'browser-sample', DIGEST)
    const base = await serve(db)
    const response = await fetch(`${base}/api/surf/runs/browser-sample`)
    expect(response.status).toBe(200)
    const browser = (await response.json()) as SurfRunReceipt
    const dir = mkdtempSync(join(tmpdir(), 'surf-proof-'))
    try {
      const cli = fileURLToPath(new URL('../../scripts/sourceSurfProof.mjs', import.meta.url))
      const event = '[OV] SURF_SYNTHETIC_V1 surf_lagoon 64 100 0 50 100'
      const { privateKey, publicKey } = generateKeyPairSync('ed25519')
      const key = join(dir, 'source.pem')
      const pub = join(dir, 'source.pub')
      const saved = join(dir, 'browser.json')
      writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
      writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }))
      writeFileSync(saved, JSON.stringify(browser))
      const run = (args: string[], input: string) =>
        spawnSync(process.execPath, ['--experimental-strip-types', cli, ...args], {
          input,
          encoding: 'utf8',
        })
      const sent = run(['send', key], `L 12/26/2026 - 12:00:00: ${event}`)
      expect(sent.status, sent.stderr).toBe(0)
      const sample = readFileSync(
        new URL('../../scripts/fixtures/ov_surf_probe.nut', import.meta.url),
        'utf8',
      )
      expect(sample.split('\n')).toContain(`printl("${event}")`)

      const proof = JSON.parse(sent.stdout)
      expect(proof.receipt.runtime).toEqual({
        id: 'openvibe-source',
        tickRate: 64,
        timedBy: 'server',
      })
      expect(proof.receipt.run).toMatchObject({
        map: 'surf_lagoon',
        timeMs: 31,
        personalBest: false,
      })
      expect(proof.receipt.track.samples).toBe(3)
      expect(proof.receipt.comparable).toBeNull() // no compiled native map was measured
      const paired = run(['compare', pub, saved], sent.stdout)
      expect(paired.status, paired.stderr).toBe(0)
      expect(paired.stdout).toContain('Same map: surf_lagoon')
      expect(paired.stdout).toContain(proof.receipt.sha256)
      expect(paired.stdout).toContain(browser.sha256)
      expect(paired.stdout).toContain('not ranked together')
      const altered = structuredClone(proof)
      altered.receipt.run.timeMs = 1
      expect(run(['compare', pub, saved], JSON.stringify(altered)).status).not.toBe(0)
      const other = generateKeyPairSync('ed25519').publicKey
      const otherPub = join(dir, 'other.pub')
      writeFileSync(otherPub, other.export({ type: 'spki', format: 'pem' }))
      expect(run(['compare', otherPub, saved], sent.stdout).status).not.toBe(0)
      writeFileSync(saved, JSON.stringify({ ...browser, sha256: 'not the receipt hash' }))
      expect(run(['compare', pub, saved], sent.stdout).stderr).toContain('invalid surf receipt')
      await recordRun(db, 'browser-canyon', DIGEST, 'surf_canyon')
      const canyon = await fetch(`${base}/api/surf/runs/browser-canyon`)
      expect(canyon.status).toBe(200)
      writeFileSync(saved, await canyon.text())
      expect(run(['compare', pub, saved], sent.stdout).stderr).toContain('different maps')
      expect(run(['send', key], 'no synthetic run').status).not.toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
