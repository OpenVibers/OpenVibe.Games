import { dirname, join } from 'node:path'
import { surfMap } from '@openvibe/content'
import { MIGRATIONS_DIR } from '@openvibe/persistence'
import { SIM_TICK_RATE, SURF_SNAPSHOT_EVERY, SURF_TICK_RATE } from '@openvibe/shared'
import { parseProxyTrust, type ProxyTrust } from './net/clientAddress.js'
import { parseSeason, type Season } from './game/season.js'

export interface DbConfig {
  /** Pooled PostgreSQL URL (through PgBouncer); null in development, where an embedded PGlite is used. */
  url: string | null
  /** Owner-role direct URL migrations run on; required when `url` is set. */
  directUrl: string | null
  /** DATABASE_DIR: where the development PGlite database lives (default ./data). */
  dataDir: string
  /**
   * The SQL migrations directory. Defaults to the persistence package's absolute migrations dir, so it
   * resolves the same from any working directory; GAMES_MIGRATIONS_DIR overrides it.
   */
  migrationsDir: string
  isProduction: boolean
  /** Shared Valkey (limits, and M4 leases); null = in-process counters. */
  valkeyUrl: string | null
  valkeyPrefix: string
}

export interface ServerConfig {
  port: number
  host: string
  /** GAMES_PLACE_ID: the default place for legacy hello messages and the editor map. */
  placeId: string
  db: DbConfig
  /** Directory of built client assets to serve, or null for API/WS only. */
  staticDir: string | null
  mapPath: string
  /**
   * The editor map of the other built-in place this process runs (main.ts serves both): a sibling of `mapPath` named
   * after its place. A missing file is an empty map, not a 404, so the client never reports a failed map request.
   */
  secondaryMapPath: string
  /** GAMES_SEASON (game/season.ts): scores are tagged with it and the boards can show it; null = no season. */
  season: Season | null
  /**
   * TRUST_PROXY: which proxies may set the client-address headers. null = none
   * (the TCP peer is the client). 'all' = the server is only reachable through
   * the proxy. Otherwise a list of trusted proxy IPs/CIDRs. Forwarded headers
   * are ignored from any other peer, so they cannot be spoofed into fresh
   * rate-limit buckets.
   */
  trustProxy: ProxyTrust | null
  /** openvibe.network /api/auth/me (the editor authorizes through it; the legacy key is gone). */
  networkAuthUrl: string | null
  /** openvibe.network OAuth client (SSO); null until the secret is configured. */
  oauth: {
    clientId: string
    clientSecret: string
    baseUrl: string
    selfUrl: string
    /** Public base of the play host (Host-routed game vhost). */
    playUrl: string
    /** Host-internal Network base the token grant tries first. */
    internalUrl: string
  } | null
  /**
   * Platform integration (roadmap Wave 12): Games calls OpenVibe services with
   * a client-credentials token of its own `games` principal. Everything here
   * is off until OV_OAUTH_CLIENT_SECRET (the same OAuth client as SSO) is set.
   */
  platform: PlatformConfig
  /**
   * The room's simulation rate. A room carries its own value: surf rooms use
   * SURF_ROOM_TIMING, every other place keeps the default (and creator worlds).
   */
  tickRate: number
  /** Send a snapshot every N ticks. */
  snapshotEvery: number
  /** Entities beyond this distance from a player are not replicated to them. */
  interestRadius: number
  /** Fraction the interest exit radius exceeds the enter radius (spawn/despawn hysteresis). */
  interestHysteresis: number
  /** Ground-plane spatial index cell width (metres). */
  interestCell: number
  /** Maximum simultaneous instances of one place in this process. */
  instancesPerPlace: number
  /** Internal runtime slot; never read from the public environment. */
  instanceSlot?: number
  /**
   * Internal: a creator world's room (never read from the environment). No NPC population and no world events
   * (both are Scraplandia's), and characters are not saved there (worlds/sandboxStore.ts).
   */
  sandbox?: boolean
  /** GAMES_CREATOR_WORLDS_MAX: creator worlds running at once in this process (0 turns joining them off). */
  creatorWorldsMax: number
  /** GAMES_CREATOR_WORLDS_PER_PERSON: worlds one person can keep. */
  creatorWorldsPerPerson: number
  /** GAMES_CREATOR_ASSETS_PER_PERSON: builds and scripts one person keeps in the asset store. */
  creatorAssetsPerPerson: number
  /** GAMES_CREATOR_WORLD_IDLE_SECONDS: an empty creator world stops after this long. */
  creatorWorldIdleSeconds: number
  /** GAMES_CREATOR_WORLD_PLAYERS: players per creator world. */
  creatorWorldPlayers: number
  /**
   * GAMES_CREATOR_SCRIPTS=1: run creator worlds' own games-quickjs@1 scripts in their rooms (QuickJS sandbox, the
   * creator limits). Off by default: worlds keep their scripts either way, and with this off a world's def set and
   * digest have none, exactly as before scripts existed.
   */
  creatorScripts: boolean
  maxPlayers: number
  persistFlushSeconds: number
  metricsLogSeconds: number
  /** Multiplier on world-event cadences (tests shrink it). */
  eventIntervalScale: number
  /**
   * GAMES_SCRIPT_MODS=1: run the def set's games-quickjs@1 script mods on this
   * place. Off by default; the mods stay in the def set (and its digest) either way.
   */
  scriptMods: boolean
  /**
   * INDEXNOW_KEY: the IndexNow protocol key (8–128 hex or alphanumeric). When set, the key file is
   * served at /<key>.txt so engines can verify it. Empty: off — nothing is mounted and nothing is
   * sent.
   */
  indexnowKey: string
}

export interface PlatformConfig {
  /** OAuth client id of the `games` principal (shared with SSO). */
  clientId: string
  /** Its client secret; null = no service calls at all. */
  clientSecret: string | null
  /** Network base for /oauth/token, identity and the JWKS (host-internal in production). */
  networkUrl: string
  /** OpenVibe.Events base; null = no durable events (the outbox is not even created). */
  eventsUrl: string | null
  /** OpenVibe.Media base; null = map assets stay local only. */
  mediaUrl: string | null
  /** OpenVibe.Inventory base and item reward switch. */
  inventoryUrl: string
  items: boolean
  /**
   * OpenVibe.Play base (GAMES_PLAY_URL, host-internal in production); null = titles, scores and unlocks stay local.
   * Needs the client secret too (ADR-0007 decision 10).
   */
  playUrl: string | null
  /**
   * OpenVibe.Sources base (GAMES_SOURCES_URL, host-internal in production); null = no Steam lists. Needs the client
   * secret too (grant sources.item.read, category games).
   */
  sourcesUrl: string | null
  /** Media namespace (tenant app id) Games writes objects into. */
  mediaNamespace: string
  /** At most one `games.world.saved` checkpoint event per this many minutes. */
  worldSavedEventMinutes: number
  /**
   * GAMES_EVENTS_SECRET (comma-separated for rotation, 32+ characters each): signs Games' own Events
   * subscriptions (network.user.token_valid_after → POST /internal/events). Empty = no subscription,
   * and the route answers 503.
   */
  eventsSecrets: string[]
  /** Where Events delivers (GAMES_EVENTS_ENDPOINT, else loopback on PORT). */
  eventsEndpoint: string | null
}

/** One room's fixed simulation cadence. */
export interface RoomTiming {
  readonly tickRate: number
  readonly snapshotEvery: number
}

/** Scraplandia, Salvage Rush, creator worlds: 30 Hz, a snapshot every other tick (15 Hz). */
export const DEFAULT_ROOM_TIMING: RoomTiming = {
  tickRate: SIM_TICK_RATE,
  snapshotEvery: 2,
}

/** Native CS:S surf: 100 Hz simulation, a snapshot every 4 ticks (25 Hz). */
export const SURF_ROOM_TIMING: RoomTiming = {
  tickRate: SURF_TICK_RATE,
  snapshotEvery: SURF_SNAPSHOT_EVERY,
}

function trimSlash(v: string): string {
  return v.replace(/\/+$/, '')
}

/**
 * Fraction the interest exit radius exceeds the enter radius. A client keeps
 * an entity it already knows while it stays inside `interestRadius * (1 + H)`,
 * so an entity loitering on the interest boundary cannot churn spawn/despawn
 * every snapshot; only a fresh entity must come inside `interestRadius`.
 */
export const INTEREST_HYSTERESIS = 0.1

export function loadPlatformConfig(env: NodeJS.ProcessEnv): PlatformConfig {
  const secret = env.OV_OAUTH_CLIENT_SECRET ?? null
  return {
    clientId: env.OV_OAUTH_CLIENT_ID ?? 'games',
    clientSecret: secret && secret.length > 0 ? secret : null,
    networkUrl: trimSlash(
      env.OV_NETWORK_INTERNAL_URL ?? env.OV_NETWORK_URL ?? 'https://openvibe.network',
    ),
    eventsUrl: env.EVENTS_URL && env.EVENTS_PUBLISH !== 'off' ? trimSlash(env.EVENTS_URL) : null,
    mediaUrl: env.MEDIA_URL && env.MEDIA_MIRROR !== 'off' ? trimSlash(env.MEDIA_URL) : null,
    inventoryUrl: trimSlash(env.GAMES_INVENTORY_URL ?? 'https://inventory.openvibe.network'),
    items: env.GAMES_ITEMS !== 'off' && !!secret,
    playUrl: env.GAMES_PLAY_URL ? trimSlash(env.GAMES_PLAY_URL) : null,
    sourcesUrl: env.GAMES_SOURCES_URL ? trimSlash(env.GAMES_SOURCES_URL) : null,
    mediaNamespace: env.MEDIA_NAMESPACE ?? 'games',
    worldSavedEventMinutes: intEnv(env, 'WORLD_SAVED_EVENT_MINUTES', 15),
    eventsSecrets: (env.GAMES_EVENTS_SECRET ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 32),
    eventsEndpoint:
      env.GAMES_EVENTS_ENDPOINT ?? `http://127.0.0.1:${intEnv(env, 'PORT', 8000)}/internal/events`,
  }
}

export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const requestedPlace = env.GAMES_PLACE_ID ?? 'scraplandia'
  // A surf deployment's place id is its map id; the old `surf-lagoon` env value
  // boots the canonical place rather than starting a second, aliased one.
  const placeId = surfMap(requestedPlace)?.id ?? requestedPlace
  const mapPath =
    env.MAP_PATH ?? (placeId === 'salvage-rush' ? 'data/salvage-rush-map.json' : 'data/map.json')
  // main.ts also runs the other built-in place in this process. Its map document is the sibling of the primary one;
  // the file not existing yet is an empty map (mapStore.loadMap), where a 404 would show up as a failed request.
  const secondaryMapPath = join(
    dirname(mapPath),
    placeId === 'salvage-rush' ? 'map.json' : 'salvage-rush-map.json',
  )
  return {
    port: intEnv(env, 'PORT', 8000),
    host: env.HOST ?? '0.0.0.0',
    placeId,
    db: {
      url: env.DATABASE_URL ?? null,
      directUrl: env.DATABASE_DIRECT_URL ?? null,
      dataDir: env.DATABASE_DIR ?? 'data',
      migrationsDir: env.GAMES_MIGRATIONS_DIR ?? MIGRATIONS_DIR,
      isProduction: env.NODE_ENV === 'production',
      valkeyUrl: env.VALKEY_URL ?? null,
      valkeyPrefix: env.VALKEY_PREFIX ?? 'ov:games:',
    },
    staticDir: env.STATIC_DIR ?? null,
    mapPath,
    secondaryMapPath,
    season: parseSeason(env.GAMES_SEASON),
    trustProxy: parseProxyTrust(env.TRUST_PROXY),
    /** openvibe.network auth endpoint; when set, editor tokens validate there. */
    networkAuthUrl:
      env.OV_NETWORK_AUTH_URL ??
      (env.OV_OAUTH_CLIENT_SECRET
        ? `${env.OV_NETWORK_URL ?? 'https://openvibe.network'}/api/auth/me`
        : null),
    oauth: env.OV_OAUTH_CLIENT_SECRET
      ? {
          clientId: env.OV_OAUTH_CLIENT_ID ?? 'games',
          clientSecret: env.OV_OAUTH_CLIENT_SECRET,
          baseUrl: env.OV_NETWORK_URL ?? 'https://openvibe.network',
          selfUrl: env.SELF_URL ?? 'https://openvibe.games',
          playUrl: env.PLAY_URL ?? 'https://play.openvibe.games',
          internalUrl: trimSlash(
            env.OV_NETWORK_INTERNAL_URL ?? env.OV_NETWORK_URL ?? 'https://openvibe.network',
          ),
        }
      : null,
    platform: loadPlatformConfig(env),
    /** IndexNow is off until a key is configured; an empty key never mounts the key file. */
    indexnowKey: String(env.INDEXNOW_KEY ?? '').trim(),
    ...DEFAULT_ROOM_TIMING,
    interestRadius: positiveIntEnv(
      env,
      'GAMES_INTEREST_RADIUS',
      positiveIntEnv(env, 'INTEREST_RADIUS', 80),
    ),
    interestHysteresis: INTEREST_HYSTERESIS,
    interestCell: positiveIntEnv(env, 'GAMES_INTEREST_CELL', 16),
    instancesPerPlace: positiveIntEnv(env, 'GAMES_INSTANCES_PER_PLACE', 1),
    maxPlayers: intEnv(env, 'MAX_PLAYERS', 64),
    persistFlushSeconds: intEnv(env, 'PERSIST_FLUSH_SECONDS', 10),
    metricsLogSeconds: intEnv(env, 'METRICS_LOG_SECONDS', 30),
    eventIntervalScale: env.EVENT_INTERVAL_SCALE ? Number(env.EVENT_INTERVAL_SCALE) : 1,
    scriptMods: env.GAMES_SCRIPT_MODS === '1' || env.GAMES_SCRIPT_MODS === 'true',
    creatorWorldsMax: intEnv(env, 'GAMES_CREATOR_WORLDS_MAX', 2),
    creatorWorldsPerPerson: positiveIntEnv(env, 'GAMES_CREATOR_WORLDS_PER_PERSON', 5),
    creatorAssetsPerPerson: positiveIntEnv(env, 'GAMES_CREATOR_ASSETS_PER_PERSON', 50),
    creatorWorldIdleSeconds: positiveIntEnv(env, 'GAMES_CREATOR_WORLD_IDLE_SECONDS', 180),
    creatorWorldPlayers: positiveIntEnv(env, 'GAMES_CREATOR_WORLD_PLAYERS', 16),
    creatorScripts: env.GAMES_CREATOR_SCRIPTS === '1' || env.GAMES_CREATOR_SCRIPTS === 'true',
  }
}

function intEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined) return fallback
  const value = Number.parseInt(raw, 10)
  if (Number.isNaN(value)) throw new Error(`invalid ${key}: ${raw}`)
  return value
}

function positiveIntEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const value = intEnv(env, key, fallback)
  if (value < 1) throw new Error(`invalid ${key}: ${env[key]}`)
  return value
}
