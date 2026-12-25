import { createHash } from 'node:crypto'
import type { MapOverride } from '@openvibe/content'

/**
 * A surf run's receipt (plan card 163): what anyone needs to check a record
 * and to know what it may be compared with.
 *
 * OpenVibe has two game runtimes: this browser server and the native Source
 * build (Source.OpenVibe.Games). A time is only comparable with another time
 * from the same runtime, on the same compiled map, at the same tick rate; the
 * receipt's `comparable` key says exactly that, and is null when the map
 * version is unknown (runs stored before the receipt existed). The receipt
 * carries no account key and no player name; the public board already pairs a
 * name with the run id.
 */

/** The runtime id of this server's runs. Another engine writes its own id, never this one. */
export const SURF_BROWSER_RUNTIME = 'openvibe-browser'

export const SURF_RECEIPT_KIND = 'openvibe.games/surf-run-receipt@1'

/** JSON with object keys sorted and `undefined` members dropped, so key order never changes a digest. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

function sha256(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The digest of the compiled map the server simulated: geometry, zones, spawn and movement. */
export function surfMapDigest(override: MapOverride): string {
  return `sha256:${sha256(canonicalJson(override))}`
}

/** One stored run, as the receipt reads it. */
export interface SurfReceiptRow {
  id: string
  mapId: string
  timeMs: number
  splits: number[]
  createdAt: number
  isPb: boolean
  runtime: string
  mapDigest: string | null
  tickRate: number
  samples: number
  /** The stored (gzipped) ghost track. */
  track: Uint8Array
}

export interface SurfRunReceipt {
  kind: typeof SURF_RECEIPT_KIND
  run: {
    id: string
    map: string
    timeMs: number
    splits: number[]
    createdAt: number
    personalBest: boolean
  }
  /** Who timed it: the server always, from simulated ticks; never a client clock. */
  runtime: { id: string; tickRate: number; timedBy: 'server' }
  map: { id: string; author: string; digest: string | null }
  track: { sha256: string; samples: number }
  /** `runtime/map@digest/tickRate`, or null when the map version is unknown. */
  comparable: string | null
  /** sha256 of the canonical JSON of every other field; anyone can recompute it. */
  sha256: string
}

export function surfRunReceipt(row: SurfReceiptRow, author: string): SurfRunReceipt {
  const body: Omit<SurfRunReceipt, 'sha256'> = {
    kind: SURF_RECEIPT_KIND,
    run: {
      id: row.id,
      map: row.mapId,
      timeMs: row.timeMs,
      splits: row.splits,
      createdAt: row.createdAt,
      personalBest: row.isPb,
    },
    runtime: { id: row.runtime, tickRate: row.tickRate, timedBy: 'server' },
    map: { id: row.mapId, author, digest: row.mapDigest },
    track: { sha256: sha256(row.track), samples: row.samples },
    comparable: row.mapDigest
      ? `${row.runtime}/${row.mapId}@${row.mapDigest}/${row.tickRate}`
      : null,
  }
  return { ...body, sha256: sha256(canonicalJson(body)) }
}
