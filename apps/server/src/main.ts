import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { dirname, join } from 'node:path'
import { createEventsClient, createPgOutbox, type PgOutbox } from 'openvibe-sdk/events'
import { createValkey } from 'openvibe-sdk/valkey'
import {
  CREATOR_WORLD_ID,
  compileMapFileV2,
  createContent,
  creatorWorldPack,
  creatorScriptsOf,
  parseMapFile,
  SCRAPLANDIA_PACK,
  setMapOverride,
  surfMapOfPlace,
  surfPack,
  SURF_MAPS,
  type ContentRegistry,
} from '@openvibe/content'
import { SALVAGE_RUSH_PACK } from '@openvibe/content/salvage-rush'
import {
  InstanceRegistry,
  createCreatorAssetStore,
  createCreatorWorldStore,
  openPgStore,
  type InstanceLease,
} from '@openvibe/persistence'
import { createRapierWorld, loadRapier } from '@openvibe/physics/rapier'
import { SURF_TICK_RATE, createConsoleLogger } from '@openvibe/shared'
import { SURF_ROOM_TIMING, loadConfig } from './config.js'
import { openDb } from './db.js'
import { telemetry } from 'openvibe-sdk/service'
import { createPgTelemetrySink, startTelemetryRetention } from 'openvibe-sdk/telemetry'
import { GameServer } from './game/gameServer.js'
import { GameWorld } from './game/gameWorld.js'
import { loadSurfOverride, surfMapPath } from './game/surfMaps.js'
import { InstanceHub } from './game/instanceHub.js'
import { PlaceRouter } from './game/placeRouter.js'
import { attachEditorWs } from './net/editorWs.js'
import {
  closeSockets,
  DEADLINE_MS,
  DRAIN_MS,
  httpDrainer,
  SOCKETS_MS,
  within,
} from './net/gracefulStop.js'
import { createGamesIndexNow } from './net/indexnow.js'
import { createHttpServer } from './net/httpServer.js'
import { resolveNetworkUser } from './net/networkAuth.js'
import { acceptUpgrade, attachWebSocket } from './net/wsTransport.js'
import { resolveClientAddress } from './net/clientAddress.js'
import { ServerMetrics } from './observability/metrics.js'
import { createReadiness } from './observability/readiness.js'
import { buildRelease, releaseHandler } from './observability/release.js'
import { createTickWatchdog } from './observability/tickWatchdog.js'
import { sharedAssetsHandler } from './net/sharedAssets.js'
import { loadDefinitionPacks, scriptGrant } from './mods/contentPack.js'
import { ModError, ModRegistry, type ModView } from './mods/registry.js'
import { createNetworkModGrants } from './mods/networkGrants.js'
import { createGamesActorLimits } from './net/actorLimits.js'
import { handleModsRequest } from './mods/routes.js'
import { ModRuntime } from './mods/runtime.js'
import { ScriptModHost } from './mods/script/host.js'
import { PgScriptStorage } from './mods/script/storage.js'
import { ScriptModSchema, type ScriptCapability } from '@openvibe/content'
import { isGuestToken } from './platform/accounts.js'
import { ProgressSummaryWriter } from './platform/progressSummary.js'
import {
  EVENT_SOURCE,
  GameEventRecorder,
  NO_EVENTS,
  outboxSink,
  type EventSink,
} from './platform/gameEvents.js'
import { createAccountData, networkSender, type AccountEvent } from './platform/accountData.js'
import { MediaMirror } from './platform/mediaMirror.js'
import { createPlatformClient } from './platform/serviceClient.js'
import { InventoryRewards } from './platform/inventoryRewards.js'
import { PlaySync } from './platform/playSync.js'
import {
  createRevocationEvents,
  ensureRevocationSubscription,
} from './platform/revocationEvents.js'
import { createStaffAuthorizer } from './platform/staffAuth.js'
import { createWsTicketStore } from './net/wsTicket.js'
import { GameProgressWriter, playerBestScore, type Milestone } from './game/progression.js'
import { handleResultPage } from './net/resultPage.js'
import type { RoundResult } from './game/salvageRush.js'
import { handleGameRead } from './net/gameRoutes.js'
import { createPlayProxy } from './net/playRoutes.js'
import { parseSeason, seasonReads } from './game/season.js'
import { createPlayBoards } from './platform/playBoards.js'
import { PgSurfRecords, createSurfPlay, surfBoardId } from './platform/surfRuns.js'
import { handleSurfRead } from './net/surfRoutes.js'
import { createCasualRoutes } from './casual/routes.js'
import { casualLeaderboard, pruneCasualActions } from './casual/store.js'
import { createPortalHome, readLiveGames, readPlayTitles } from './net/portalHome.js'
import { CASUAL_GAMES, validatePack } from '@openvibe/casual'
import { CreatorWorldHost } from './worlds/worldHost.js'
import { createWorldHubStarter, worldScriptsFactory } from './worlds/startWorldHub.js'
import { createWorldRoutes } from './worlds/worldRoutes.js'
import { createMenuCardHandler } from './net/menuCard.js'
import { createAssetRoutes } from './worlds/assetRoutes.js'
import { createWorldPage } from './worlds/worldPage.js'
import { createWorldSharing } from './worlds/sharing.js'
import { createWorldAudiences, everyonesWorlds } from './worlds/views.js'
import { createWorldShareRoutes } from './worlds/shareRoutes.js'
import { createSteamCatalog } from './steam/steamCatalog.js'
import { createSteamRoutes } from './steam/steamPage.js'
import { createAiGenerate, createBench } from './aiMatches/services.js'
import { runMatchJob } from './aiMatches/job.js'
import { createAiMatchRoutes } from './aiMatches/routes.js'
import type { Offer } from './aiMatches/game.js'
import { createWorldSearchIndex } from './worlds/searchIndex.js'

/**
 * Dedicated authoritative server entry point.
 * Boot order: config -> database + migrations -> persistence -> content validation with enabled
 * packs (fail fast) -> physics -> world restore -> network -> fixed-tick loop.
 */
async function main(): Promise<void> {
  const log = createConsoleLogger(
    { app: 'openvibe-server' },
    process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info',
  )
  const config = loadConfig(process.env)
  log.info('starting', { port: config.port, place: config.placeId })

  // PostgreSQL (or embedded PGlite in development), migrated before anything writes. It opens
  // before content because enabled mod packs add definitions to the content registry.
  const db = await openDb(config.db, log)
  // Request telemetry (openvibe-sdk/service, plan T1): one aggregated sample per route template (net/telemetryRoute.ts),
  // method and status class each minute, stored in telemetry_samples; rows older than 14 days go daily.
  // (openvibe-sdk 0.46's service and telemetry typings disagree on whether a sample's `service` is optional.)
  const telemetrySink = createPgTelemetrySink({ db, log: console })
  telemetry.init({ service: 'games', sink: (samples) => telemetrySink(samples as Parameters<typeof telemetrySink>[0]), intervalMs: 60_000 })
  const telemetryRetention = startTelemetryRetention({ db, log: console, olderThanDays: 14 })
  const registry = new InstanceRegistry(db, config.placeId)
  let primaryLease: InstanceLease
  const store = openPgStore(db, {
    placeId: config.placeId,
    instanceSlot: 0,
    leaseGuard: () => registry.assertHeld(primaryLease, Date.now()),
  })
  await store.ensurePlace()
  const claimed = await registry.claim(
    0,
    config.maxPlayers,
    crypto.randomUUID(),
    Date.now(),
    60_000,
  )
  if (!claimed) throw new Error('primary instance slot is already leased')
  primaryLease = claimed

  // Content validates at construction — invalid definitions kill the boot. Packs are the enabled
  // installs granted games.def.define; one that no longer builds is skipped and logged.
  const packs = await loadDefinitionPacks(store.mods, (modId, reason) =>
    log.warn('mod definitions skipped', { mod: modId, reason }),
  )
  const primarySurf = surfMapOfPlace(config.placeId)
  const builtInPack = primarySurf
    ? surfPack(primarySurf.id)
    : config.placeId === 'salvage-rush'
      ? SALVAGE_RUSH_PACK
      : SCRAPLANDIA_PACK
  const content = createContent(packs, builtInPack)
  let inventoryRewards: InventoryRewards | null = null
  const settleRewards = (subject: string): void => {
    void inventoryRewards
      ?.settleSubject(subject)
      .catch((error: unknown) =>
        log.warn('inventory reward lookup failed', { error: String(error) }),
      )
  }
  const progressWriter = new GameProgressWriter(
    db,
    (error) => log.warn('game progression write failed', { error: String(error) }),
    settleRewards,
  )
  const builtInModIds = new Set(
    (SCRAPLANDIA_PACK.mods ?? []).map((raw) => ScriptModSchema.parse(raw).id),
  )
  // Edited map (from /editor): heightfield + extra statics replace the
  // procedural terrain for EVERYTHING (physics, spawns, clients fetch the
  // same file over /map.json).
  const primaryMapPath = primarySurf ? surfMapPath(primarySurf.id) : config.mapPath
  if (existsSync(primaryMapPath)) {
    try {
      // The document is v2; the RUNTIME representation is v2 compiled straight
      // through.
      const parsed = parseMapFile(JSON.parse(readFileSync(primaryMapPath, 'utf8')))
      if (parsed.ok) {
        // The map's statics live in the override, NOT merged into
        // content.world.statics: that merge was permanent, so the map layer
        // could never be replaced and a live save could not move or delete
        // anything it had already added.
        setMapOverride(compileMapFileV2(parsed.map), content.world.id)
        log.info('edited map loaded', {
          statics: parsed.map.statics.length,
          terrains: parsed.map.terrains.length,
        })
      } else {
        log.warn('edited map invalid — ignoring', { issues: parsed.issues.slice(0, 5).join('; ') })
      }
    } catch (err) {
      log.warn('edited map unreadable — using procedural terrain', { error: String(err) })
    }
  }
  log.info('content loaded', {
    items: content.allItems().length,
    recipes: content.allRecipes().length,
    world: content.world.id,
    packs: packs.length,
  })

  const rapier = await loadRapier()
  const physics = createRapierWorld(rapier)

  const metrics = new ServerMetrics()
  const world = new GameWorld(content, physics, log.child({ system: 'world' }), config.interestCell)
  await world.seedOrRestore(store)

  // ── Platform integration (roadmap Wave 12) ─────────────────────────
  // Every service call carries the `games` principal's client-credentials
  // token; with no client secret configured none of this talks to anything.
  const platform = createPlatformClient(config.platform)
  inventoryRewards = new InventoryRewards({
    db,
    url: config.platform.inventoryUrl,
    enabled: config.platform.items && !!platform,
    tokens: platform?.tokens ?? null,
    warn: (message) => log.warn(message),
  })
  inventoryRewards.start()
  // OpenVibe.Play (ADR-0007 decision 10): both titles' scores, unlocks and guest adoptions, posted from the local tables.
  const playSync = new PlaySync({
    db,
    url: platform ? config.platform.playUrl : null,
    tokens: platform?.tokens ?? null,
    warn: (message) => log.warn(message),
  })
  playSync.start()
  // The in-game boards are Play's (public reads, no token).
  const playBoards = createPlayBoards({ url: config.platform.playUrl })
  // Surf runs: local rows first (migration 0018), then Play's `time` board.
  // A Play failure never fails a run.
  const surfRecords = new PgSurfRecords(
    db,
    createSurfPlay({ url: config.platform.playUrl, tokens: platform?.tokens ?? null }),
    (message) => log.warn(message),
  )
  // One-time: copy the local PBs onto the renamed Play boards (lagoon →
  // surf_lagoon). It is idempotent, so a Play outage simply retries next boot.
  void surfRecords
    .migratePlayBoards()
    .catch((error: unknown) =>
      log.warn('surf Play board copy failed (will retry next boot)', { error: String(error) }),
    )
  const platformLog = log.child({ system: 'platform' })
  const valkey = createValkey({ url: config.db.valkeyUrl ?? '', prefix: config.db.valkeyPrefix })
  let outbox: PgOutbox | null = null
  let sink: EventSink = NO_EVENTS
  if (platform && config.platform.eventsUrl) {
    let lastError: string | null = null
    outbox = createPgOutbox(db, {
      events: createEventsClient(platform.client, { source: EVENT_SOURCE }),
      intervalMs: 2000,
      onError: (err) => {
        const message = String((err as Error | undefined)?.message ?? err)
        if (message !== lastError)
          platformLog.warn('event publish failed (will retry)', { error: message })
        lastError = message
      },
    })
    sink = outboxSink(outbox, db)
    outbox.start()
    platformLog.info('events on', {
      url: config.platform.eventsUrl,
      pending: await outbox.pending(),
    })
  }
  const recorder = sink.enabled
    ? new GameEventRecorder(sink, content.world.id, config.platform.worldSavedEventMinutes * 60_000)
    : undefined
  const mods = new ModRegistry(store, content, sink, Date.now, log.child({ system: 'mods' }))
  await mods.load()
  const modRuntime = new ModRuntime(mods, content, log.child({ system: 'mods' }), {
    reconcileEveryTicks: config.tickRate,
  })
  // Mod principals live in Network (ADR-013, WS-M task 3): the API asks it first; at boot every install's copy
  // catches up with its principal (a change staff made while this server was down).
  const modGrants = platform
    ? createNetworkModGrants({ networkUrl: config.platform.networkUrl, tokens: platform.tokens })
    : null
  if (modGrants) {
    try {
      const principals = await modGrants.list()
      for (const p of principals) await mods.applyNetwork(p)
      const known = new Set(principals.map((p) => p.mod_id))
      const unregistered = mods
        .list()
        .filter((v) => !known.has(v.mod.id) && v.mod.status !== 'revoked')
        .map((v) => v.mod.id)
      if (unregistered.length)
        log.warn('mod installs without a Network principal', { mods: unregistered.join(',') })
    } catch (err) {
      log.warn('mod principals not read at boot', {
        error: String((err as Error)?.message ?? err),
      })
    }
  }
  const mirror =
    platform && config.platform.mediaUrl
      ? new MediaMirror({
          client: platform.client,
          store,
          namespace: config.platform.mediaNamespace,
          assetsDir: join(dirname(config.mapPath), 'map-assets'),
          log: platformLog.child({ system: 'media-mirror' }),
        })
      : null
  if (mirror) {
    void mirror.backfill().then((queued) => {
      platformLog.info('media mirror on', { url: config.platform.mediaUrl ?? '', queued })
      mirror.start()
    })
  }
  const authorizeStaff = createStaffAuthorizer({
    networkAuthUrl: config.networkAuthUrl,
    networkUrl: config.platform.networkUrl,
    log: platformLog.child({ system: 'staff-auth' }),
  })
  const pruneTimer = setInterval(
    () => {
      void outbox?.prune()
      void pruneCasualActions(db, Date.now()).catch((err: unknown) =>
        log.warn('casual action prune failed', { error: String(err) }),
      )
    },
    6 * 3600 * 1000,
  )
  pruneTimer.unref()
  // The casual games' packs (plan T22) are validated like the 3D packs: a bad pack never serves.
  for (const pack of Object.values(CASUAL_GAMES)) {
    const problems = validatePack(pack)
    if (problems.length)
      throw new Error(`casual pack ${pack.id}: ${problems.slice(0, 5).join('; ')}`)
  }

  // games.progress.summary on Network (WS-B task 9): needs the games principal.
  const progressSummary = platform
    ? new ProgressSummaryWriter(platform.client, platformLog.child({ system: 'progress-summary' }))
    : null
  // games-quickjs@1 script mods run only where the place enables them; the engine (WASM) is not
  // even loaded otherwise. They stay in the def set, so the handshake digest is the same either way.
  const scriptLog = log.child({ system: 'script-mods' })
  const scriptHosts = new Map<string, ScriptModHost>()
  const createScriptHost = async (
    slot: number,
    placeId = config.placeId,
    roomContent = content,
    roomStore = store,
  ): Promise<ScriptModHost | undefined> => {
    if (!config.scriptMods) return undefined
    const { createQuickJsSandboxFactory } = await import('./mods/script/quickjs.js')
    // Built-in pack code is reviewed with the place; installed packs use only the approved subset.
    const grants: Record<string, string[]> = Object.fromEntries(
      roomContent
        .allMods()
        .filter((mod) => mod.granted === undefined)
        .map((mod) => [mod.id, mod.capabilities ?? ['players.read', 'world.emit']]),
    )
    for (const view of mods.list()) {
      if (view.mod.status !== 'enabled' || !view.granted.has('games.script.run')) continue
      for (const script of view.pack.mods ?? []) {
        if (script && typeof script === 'object' && 'id' in script && typeof script.id === 'string')
          grants[script.id] = [...view.granted]
            .filter((cap) => cap.startsWith('games.'))
            .map((cap) => cap.slice(6))
      }
    }
    const host = new ScriptModHost(
      roomContent.allMods(),
      createQuickJsSandboxFactory(),
      scriptLog.child({ placeId, slot }),
      undefined,
      {
        placeSeed: slot === 0 ? placeId : `${placeId}:${slot}`,
        grants: grants as Record<string, ScriptCapability[]>,
        storage: new PgScriptStorage(roomStore.mods, placeId, scriptLog),
      },
    )
    scriptHosts.set(`${placeId}:${slot}`, host)
    return host
  }
  const scripts = await createScriptHost(0)
  if (!config.scriptMods && content.allMods().length > 0) {
    scriptLog.info('script mods off for this place', { mods: content.allMods().length })
  }
  const game = new GameServer(
    { ...config, instanceSlot: 0, ...(primarySurf ? SURF_ROOM_TIMING : {}) },
    world,
    store,
    metrics,
    log.child({ system: 'game' }),
    {
      ...(recorder ? { events: recorder } : {}),
      mods: modRuntime,
      ...(scripts ? { scripts } : {}),
      ...(progressSummary ? { progressSummary } : {}),
      guestAdopted: settleRewards,
      ...(config.placeId === 'scraplandia'
        ? {
            playerJoined: (key: string) => progressWriter.submitJoined(key),
            haulExtracted: (
              key: string,
              extractionId: string,
              name: string,
              score: number,
              worldVersion: string,
            ) => progressWriter.submitHaul(extractionId, key, name, score, worldVersion),
            milestone: (key: string, milestone: Milestone) =>
              progressWriter.submitMilestone(key, milestone),
          }
        : {}),
      ...(config.placeId === 'salvage-rush'
        ? {
            roundFinished: (roundId: string, results: RoundResult[], worldVersion: string) => {
              progressWriter.submit(`0:${roundId}`, results, worldVersion)
            },
            bestScore: (key: string) => playerBestScore(db, 'salvage-rush', key),
          }
        : {}),
      ...(primarySurf ? { surf: surfRecords } : {}),
    },
  )
  // Async boot: env, markets and the NPC population load before the tick loop starts.
  await game.load()
  await scripts?.start()
  const runningLease = await registry.renew(primaryLease, Date.now(), 15_000, 'running')
  if (!runningLease) throw new Error('primary instance lease expired during boot')
  primaryLease = runningLease
  const hub = new InstanceHub(
    registry,
    {
      lease: primaryLease,
      game,
      world,
      dispose: async () => {
        await scripts?.flushWrites()
        scripts?.dispose()
        scriptHosts.delete(`${config.placeId}:0`)
        physics.dispose()
      },
    },
    config.instancesPerPlace,
    config.maxPlayers,
    async (slot, lease) => {
      const roomLease = lease
      const roomStore = openPgStore(db, {
        placeId: config.placeId,
        instanceSlot: slot,
        leaseGuard: () => registry.assertHeld(roomLease, Date.now()),
      })
      await roomStore.ensurePlace()
      const roomPhysics = createRapierWorld(rapier)
      const roomWorld = new GameWorld(
        content,
        roomPhysics,
        log.child({ system: 'world', slot }),
        config.interestCell,
      )
      await roomWorld.seedOrRestore(roomStore)
      roomWorld.reconcileMapNodes()
      roomWorld.reconcileMapProps()
      const roomScripts = await createScriptHost(slot)
      const roomGame = new GameServer(
        { ...config, instanceSlot: slot, ...(primarySurf ? SURF_ROOM_TIMING : {}) },
        roomWorld,
        roomStore,
        metrics,
        log.child({ system: 'game', slot }),
        {
          ...(recorder ? { events: recorder } : {}),
          mods: new ModRuntime(mods, content, log.child({ system: 'mods', slot }), {
            reconcileEveryTicks: config.tickRate,
          }),
          ...(roomScripts ? { scripts: roomScripts } : {}),
          ...(progressSummary ? { progressSummary } : {}),
          guestAdopted: settleRewards,
          ...(config.placeId === 'scraplandia'
            ? {
                playerJoined: (key: string) => progressWriter.submitJoined(key),
                haulExtracted: (
                  key: string,
                  extractionId: string,
                  name: string,
                  score: number,
                  worldVersion: string,
                ) => progressWriter.submitHaul(extractionId, key, name, score, worldVersion),
                milestone: (key: string, milestone: Milestone) =>
                  progressWriter.submitMilestone(key, milestone),
              }
            : {}),
          ...(config.placeId === 'salvage-rush'
            ? {
                roundFinished: (roundId: string, results: RoundResult[], worldVersion: string) => {
                  progressWriter.submit(`${slot}:${roundId}`, results, worldVersion)
                },
                bestScore: (key: string) => playerBestScore(db, 'salvage-rush', key),
              }
            : {}),
          ...(primarySurf ? { surf: surfRecords } : {}),
        },
      )
      await roomGame.load()
      await roomScripts?.start()
      return {
        lease: roomLease,
        game: roomGame,
        world: roomWorld,
        dispose: async () => {
          await roomScripts?.flushWrites()
          roomScripts?.dispose()
          scriptHosts.delete(`${config.placeId}:${slot}`)
          roomPhysics.dispose()
        },
      }
    },
    log.child({ system: 'instances' }),
  )
  const secondaryPlace = config.placeId === 'salvage-rush' ? 'scraplandia' : 'salvage-rush'
  const secondaryContent = createContent(
    packs,
    secondaryPlace === 'salvage-rush' ? SALVAGE_RUSH_PACK : SCRAPLANDIA_PACK,
  )
  const secondaryRegistry = new InstanceRegistry(db, secondaryPlace)
  let secondaryPrimaryLease: InstanceLease
  const secondaryStore = openPgStore(db, {
    placeId: secondaryPlace,
    instanceSlot: 0,
    leaseGuard: () => secondaryRegistry.assertHeld(secondaryPrimaryLease, Date.now()),
  })
  await secondaryStore.ensurePlace()
  const secondaryClaim = await secondaryRegistry.claim(
    0,
    config.maxPlayers,
    crypto.randomUUID(),
    Date.now(),
    60_000,
  )
  if (!secondaryClaim) throw new Error(`${secondaryPlace} primary instance slot is already leased`)
  secondaryPrimaryLease = secondaryClaim
  const secondaryRecorder = sink.enabled
    ? new GameEventRecorder(
        sink,
        secondaryContent.world.id,
        config.platform.worldSavedEventMinutes * 60_000,
      )
    : undefined
  const createSecondaryRoom = async (slot: number, lease: InstanceLease) => {
    // Slot 0 reuses the boot store. Point its lease guard at the lease this room is actually starting
    // with: after a lease loss the hub claims a new version, and the old closure would fence every
    // write of the restarted room.
    if (slot === 0) secondaryPrimaryLease = lease
    const roomStore =
      slot === 0
        ? secondaryStore
        : openPgStore(db, {
            placeId: secondaryPlace,
            instanceSlot: slot,
            leaseGuard: () => secondaryRegistry.assertHeld(lease, Date.now()),
          })
    await roomStore.ensurePlace()
    const roomPhysics = createRapierWorld(rapier)
    const roomWorld = new GameWorld(
      secondaryContent,
      roomPhysics,
      log.child({ system: 'world', place: secondaryPlace, slot }),
      config.interestCell,
    )
    await roomWorld.seedOrRestore(roomStore)
    roomWorld.reconcileMapNodes()
    roomWorld.reconcileMapProps()
    const roomScripts = await createScriptHost(slot, secondaryPlace, secondaryContent, roomStore)
    const roomGame = new GameServer(
      { ...config, placeId: secondaryPlace, instanceSlot: slot },
      roomWorld,
      roomStore,
      metrics,
      log.child({ system: 'game', place: secondaryPlace, slot }),
      {
        ...(secondaryRecorder ? { events: secondaryRecorder } : {}),
        mods: new ModRuntime(
          mods,
          secondaryContent,
          log.child({ system: 'mods', place: secondaryPlace, slot }),
          {
            reconcileEveryTicks: config.tickRate,
          },
        ),
        ...(roomScripts ? { scripts: roomScripts } : {}),
        ...(progressSummary ? { progressSummary } : {}),
        guestAdopted: settleRewards,
        ...(secondaryPlace === 'scraplandia'
          ? {
              playerJoined: (key: string) => progressWriter.submitJoined(key),
              haulExtracted: (
                key: string,
                extractionId: string,
                name: string,
                score: number,
                worldVersion: string,
              ) => progressWriter.submitHaul(extractionId, key, name, score, worldVersion),
              milestone: (key: string, milestone: Milestone) =>
                progressWriter.submitMilestone(key, milestone),
            }
          : {
              roundFinished: (roundId: string, results: RoundResult[], worldVersion: string) =>
                progressWriter.submit(`${slot}:${roundId}`, results, worldVersion),
              bestScore: (key: string) => playerBestScore(db, 'salvage-rush', key),
            }),
      },
    )
    await roomGame.load()
    await roomScripts?.start()
    return {
      lease,
      game: roomGame,
      world: roomWorld,
      dispose: async () => {
        await roomScripts?.flushWrites()
        roomScripts?.dispose()
        scriptHosts.delete(`${secondaryPlace}:${slot}`)
        roomPhysics.dispose()
      },
    }
  }
  const secondaryPrimary = await createSecondaryRoom(0, secondaryPrimaryLease)
  const secondaryRunning = await secondaryRegistry.renew(
    secondaryPrimaryLease,
    Date.now(),
    15_000,
    'running',
  )
  if (!secondaryRunning) throw new Error(`${secondaryPlace} primary lease expired during boot`)
  secondaryPrimary.lease = secondaryRunning
  secondaryPrimaryLease = secondaryRunning
  const secondaryHub = new InstanceHub(
    secondaryRegistry,
    secondaryPrimary,
    config.instancesPerPlace,
    config.maxPlayers,
    createSecondaryRoom,
    log.child({ system: 'instances', place: secondaryPlace }),
  )
  // ── OpenVibe.Surf (openvibe.surf): one place per map, all in this process ──
  // A surf place is ordinary content (the surf pack) plus an authored MapFileV2
  // override; its GameServer runs the SurfSystem. Places are separate so each
  // room's world has exactly one map, the same way Scraplandia and Salvage Rush
  // are separate places. The primary place already hosts one when it is surf.
  const extraHubs = new Map<string, InstanceHub>()
  const surfContentByPlace = new Map<string, ContentRegistry>()
  for (const info of SURF_MAPS) {
    if (info.placeId === config.placeId || info.placeId === secondaryPlace) continue
    const placeContent = createContent(packs, surfPack(info.id))
    setMapOverride(loadSurfOverride(info.id), placeContent.world.id)
    surfContentByPlace.set(info.placeId, placeContent)
    const surfRegistry = new InstanceRegistry(db, info.placeId)
    let surfPrimaryLease: InstanceLease
    const createSurfRoom = async (slot: number, lease: InstanceLease) => {
      // Slot 0's guard reads this variable; a restart after a lease loss claims a new version, so the
      // guard must follow the lease the room is actually built with.
      if (slot === 0) surfPrimaryLease = lease
      const roomStore = openPgStore(db, {
        placeId: info.placeId,
        instanceSlot: slot,
        leaseGuard: () =>
          surfRegistry.assertHeld(slot === 0 ? surfPrimaryLease : lease, Date.now()),
      })
      await roomStore.ensurePlace()
      const roomPhysics = createRapierWorld(rapier)
      const roomWorld = new GameWorld(
        placeContent,
        roomPhysics,
        log.child({ system: 'world', place: info.placeId, slot }),
        config.interestCell,
      )
      await roomWorld.seedOrRestore(roomStore)
      const roomGame = new GameServer(
        {
          ...config,
          ...SURF_ROOM_TIMING,
          placeId: info.placeId,
          instanceSlot: slot,
          // A surf room has no survival, NPC population or world events; the
          // run system owns falls and respawns.
          sandbox: true,
        },
        roomWorld,
        roomStore,
        metrics,
        log.child({ system: 'game', place: info.placeId, slot }),
        { surf: surfRecords },
      )
      await roomGame.load()
      return {
        lease,
        game: roomGame,
        world: roomWorld,
        dispose: async () => {
          roomPhysics.dispose()
        },
      }
    }
    // The place row must exist before a lease can reference it (the same
    // order the primary/secondary rooms use: ensurePlace, then claim).
    const surfBootstrap = openPgStore(db, {
      placeId: info.placeId,
      instanceSlot: 0,
      leaseGuard: async () => {},
    })
    await surfBootstrap.ensurePlace()
    const surfClaim = await surfRegistry.claim(
      0,
      config.maxPlayers,
      crypto.randomUUID(),
      Date.now(),
      60_000,
    )
    if (!surfClaim) throw new Error(`${info.placeId} primary instance slot is already leased`)
    surfPrimaryLease = surfClaim
    const surfPrimary = await createSurfRoom(0, surfClaim)
    const surfRunning = await surfRegistry.renew(surfClaim, Date.now(), 15_000, 'running')
    if (!surfRunning) throw new Error(`${info.placeId} primary lease expired during boot`)
    surfPrimary.lease = surfRunning
    surfPrimaryLease = surfRunning
    const surfHub = new InstanceHub(
      surfRegistry,
      surfPrimary,
      config.instancesPerPlace,
      config.maxPlayers,
      createSurfRoom,
      log.child({ system: 'instances', place: info.placeId }),
    )
    extraHubs.set(info.placeId, surfHub)
  }
  const hubs = new Map([
    [config.placeId, hub],
    [secondaryPlace, secondaryHub],
    ...extraHubs,
  ])
  // ── Creator worlds (worlds/): players' own places, started on the first join, stopped when empty ──
  // A creator world is the place `world:<id>` with the plain creator pack and its map as the override. Its room is
  // sandboxed: no NPCs, no world events, no rewards, no events, and characters are never saved there.
  const creatorWorlds = createCreatorWorldStore(db)
  // ── Sharing (design 2026-11-06, VISIBILITY-EVERYWHERE step 5): the share.v1 row next to each world ──
  // A draft is Only me; its Share sheet can name people who may open /worlds/<id> and join to test it
  // before publishing. Network lookups and notification pushes use the `games` principal's token.
  const worldSharingUrl = config.oauth?.selfUrl ?? 'https://openvibe.games'
  async function worldSharingNetwork(input: { path: string; method?: string; json?: unknown; query?: Record<string, string> }): Promise<unknown> {
    if (!platform) throw new Error('Network is not configured for this service')
    const url = new URL(`${config.platform.networkUrl.replace(/\/+$/, '')}${input.path}`)
    for (const [k, v] of Object.entries(input.query ?? {})) url.searchParams.set(k, String(v))
    const token = await platform.tokens.getToken({ audience: 'openvibe.network', scope: 'identity.subject.resolve network.notifications.push' })
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${token}` }
    if (input.json !== undefined) headers['content-type'] = 'application/json'
    const res = await fetch(url, {
      method: input.method ?? 'GET',
      headers,
      ...(input.json === undefined ? {} : { body: JSON.stringify(input.json) }),
      signal: AbortSignal.timeout(8_000),
    })
    const answer = await res.json().catch(() => null)
    if (!res.ok) throw Object.assign(new Error(`Network ${input.method ?? 'GET'} ${input.path} ${res.status}`), { status: res.status })
    return answer
  }
  const worldSharing = platform
    ? createWorldSharing({
        db,
        store: creatorWorlds,
        log: log.child({ system: 'world-sharing' }),
        network: { json: worldSharingNetwork },
        events: {
          async publish(event) {
            if (!sink.enabled) return
            await db.tx(async (t) => {
              await sink.enqueue(t, event as Parameters<EventSink['enqueue']>[1])
            })
          },
        },
        async notify(notification) {
          const to = (notification as { to?: { type?: string; id?: string } }).to
          if (!to || to.type !== 'user' || !to.id) return
          const words: Record<string, [string, string]> = {
            'share.added': ['A world was shared with you', 'Open it on OpenVibe.Games.'],
            'share.access_requested': ['Someone asked for access to your world', 'Review the request on OpenVibe.Games.'],
            'share.transfer.requested': ['Someone wants to give you a world', 'Accept or decline it on OpenVibe.Games.'],
            'share.transfer.answered': ['A world transfer was answered', 'See what happened on OpenVibe.Games.'],
          }
          const [title, message] = words[String((notification as { kind?: string }).kind)] ?? ['Sharing on OpenVibe.Games', 'There is something new for you.']
          try {
            await worldSharingNetwork({
              path: '/internal/notifications/push', method: 'POST',
              json: { subject: to.id, type: 'GENERIC', title, message, service: 'games', url: worldSharingUrl, category: 'social' },
            })
          } catch (err) {
            log.warn('sharing notification not sent', { error: String((err as Error | undefined)?.message ?? err) })
          }
        },
      })
    : null
  // The stored share audiences, read from the database even when sharing is off (no OV_OAUTH_CLIENT_SECRET): an
  // owner's Only me holds across such a restart for the page and the views refs (worlds/views.ts).
  const worldAudiences = createWorldAudiences(db)

  // A world's def set: the creator pack, plus its own scripts when they run here (GAMES_CREATOR_SCRIPTS). The client
  // builds the same set from /api/v1/content?world= (its packs carry the same mods), so the digests agree.
  const creatorContent = new Map<string, Promise<ContentRegistry>>()
  const worldScriptMods = async (worldId: string) => {
    if (!config.creatorScripts) return []
    const stored = await creatorWorlds.scripts(worldId).catch(() => null)
    const checked = creatorScriptsOf(stored ?? [])
    if (checked.issues.length) {
      log.warn('creator world scripts refused at load', { world: worldId, issues: checked.issues.length })
      return []
    }
    return checked.scripts
  }
  const contentForWorld = (worldId: string): Promise<ContentRegistry> => {
    let built = creatorContent.get(worldId)
    if (!built) {
      if (creatorContent.size >= 256) creatorContent.clear()
      built = worldScriptMods(worldId).then((mods) =>
        createContent(mods.length ? [{ mods }] : [], creatorWorldPack(worldId)),
      )
      built.catch(() => creatorContent.delete(worldId))
      creatorContent.set(worldId, built)
    }
    return built
  }
  const startWorldHub = createWorldHubStarter({
    db,
    rapier,
    config,
    metrics,
    log,
    contentFor: contentForWorld,
    ...(config.creatorScripts ? { scriptsFor: worldScriptsFactory(scriptLog, creatorWorlds) } : {}),
  })
  const worldHost = new CreatorWorldHost({
    store: creatorWorlds,
    start: startWorldHub,
    log: log.child({ system: 'creator-worlds' }),
    maxRunning: config.creatorWorldsMax,
    idleMs: config.creatorWorldIdleSeconds * 1000,
    // An owner's Only me holds for joins too, with or without the platform (worlds/views.ts).
    audienceOf: (world) => worldAudiences.audienceOf(world),
    ...(worldSharing
      ? {
          canViewShared: (id: string, subject: string) =>
            worldSharing.canView({ id: '', name: '', rank: null, subjectId: subject }, id),
        }
      : {}),
  })
  const router = new PlaceRouter(
    hubs,
    config.placeId,
    worldHost,
    (place) => surfMapOfPlace(place)?.placeId ?? null,
  )
  // The idle sweep runs in the admission chain, so a world never stops under a join that is starting it.
  const worldSweepTimer = setInterval(() => {
    void router
      .serialize(() => worldHost.sweep())
      .catch((err: unknown) => log.warn('creator world sweep failed', { error: String(err) }))
  }, 30_000)
  worldSweepTimer.unref()
  const contentByPlace = new Map([
    [config.placeId, content],
    [secondaryPlace, secondaryContent],
    ...surfContentByPlace,
  ])
  const heartbeatTimer = setInterval(() => {
    // Never let a rejected heartbeat (or a dispose that throws) become an unhandled rejection that
    // takes the whole process with it: one place failing must not stop every other place's lease.
    router.heartbeat().catch((err: unknown) =>
      log.error('instance heartbeat tick failed', {
        error: String((err as Error)?.message ?? err),
      }),
    )
  }, 5_000)
  heartbeatTimer.unref()

  const syncScriptView = async (view: ModView): Promise<void> => {
    if (view.mod.runtime !== 'games-quickjs@1') return
    for (const raw of view.pack.mods ?? []) {
      const script = ScriptModSchema.parse(raw)
      const active = view.mod.status === 'enabled' && view.granted.has('games.script.run')
      for (const host of scriptHosts.values()) host.remove(script.id)
      if (!active) {
        for (const registryContent of contentByPlace.values())
          registryContent.removeScriptMod(script.id)
        continue
      }
      const granted = (script.capabilities ?? (['players.read', 'world.emit'] as const)).filter(
        (cap) => view.granted.has(scriptGrant(cap)),
      )
      const pinned = { ...script, granted }
      for (const registryContent of contentByPlace.values()) {
        if (registryContent.allMods().some((mod) => mod.id === script.id))
          registryContent.replaceScriptMod(pinned)
        else registryContent.addScriptMod(pinned)
      }
      for (const host of scriptHosts.values()) {
        const result = await host.add(pinned, granted)
        if (!result.ok)
          log.warn('script failed to start after grant change', {
            mod: script.id,
            error: result.error,
          })
      }
    }
    for (const room of router.activeRooms)
      room.game.announce(
        'Script mod definitions changed. New connections must use the updated content set.',
      )
  }

  const accountData = platform
    ? createAccountData({
        db,
        identity: store.identity,
        send: networkSender({ networkUrl: config.platform.networkUrl, tokens: platform.tokens }),
        closeSessions: async (subjects) => {
          let closed = 0
          for (const s of subjects)
            for (const room of router.activeRooms)
              closed += room.game.revokeSubject(s, Number.MAX_SAFE_INTEGER)
          // Let the closing sockets' character saves land before the rows are erased.
          if (closed) {
            await new Promise((r) => setTimeout(r, 2000))
            await Promise.all(router.activeRooms.map((room) => room.game.drain()))
          }
        },
        log: platformLog.child({ system: 'account-data' }),
      })
    : null

  // Sign-out everywhere (network.user.token_valid_after): POST /internal/events closes the person's
  // older game sessions; the subscription is created at boot when a secret is set (WS-B task 4).
  const revocations = createRevocationEvents({
    db,
    secrets: config.platform.eventsSecrets,
    onRevoked: (subject, validAfterMs) =>
      router.activeRooms.reduce(
        (count, room) => count + room.game.revokeSubject(subject, validAfterMs),
        0,
      ),
    // Account export and deletion (ADR-033): the part goes to Network; a deleted account's sessions close (each
    // close saves its character) before its characters are erased.
    ...(accountData ? { onAccountEvent: (event) => accountData.apply(event as AccountEvent) } : {}),
    // Mod principals (ADR-013): an install's grants follow its principal in Network (a change staff made there).
    onModGrants: async (p) => {
      const view = await mods.applyNetwork(p)
      if (view) await syncScriptView(view)
      return view ? `mod:${view.mod.status}` : 'ignored:unknown_mod'
    },
    log: platformLog,
  })
  await revocations.store.load()
  if (
    platform &&
    config.platform.eventsUrl &&
    config.platform.eventsSecrets[0] &&
    config.platform.eventsEndpoint
  ) {
    const subscribe = (attempt: number): void => {
      ensureRevocationSubscription({
        eventsUrl: config.platform.eventsUrl as string,
        endpoint: config.platform.eventsEndpoint as string,
        secret: config.platform.eventsSecrets[0] as string,
        tokens: platform.tokens,
        log: platformLog,
      }).catch((err: unknown) => {
        platformLog.warn('events subscription not ready (will retry)', {
          error: String((err as Error)?.message ?? err),
          attempt,
        })
        if (attempt < 5) setTimeout(() => subscribe(attempt + 1), 60_000 * attempt).unref()
      })
    }
    subscribe(1)
  }

  // GET /release.json (D43): the deployed commit and package versions, as every OpenVibe service serves it.
  const serveRelease = releaseHandler(buildRelease(process.cwd()))
  // GET /shared/*: this server's own pinned OpenVibe Frame files (D42), not openvibe.network's.
  const serveShared = sharedAssetsHandler()

  // GET /api/ready: the database answers (db.ready()) and the simulation ticks (/healthz stays liveness only).
  const readiness = createReadiness({
    pingDb: () => db.ready(),
    metrics,
    online: () => router.onlineCount,
  })

  // Per-actor limits on editor saves, uploads and the mods API (roadmap WS-R task 4). With VALKEY_URL the
  // counters are shared across instances; otherwise they live in this process.
  const actorLimits = createGamesActorLimits({
    onLimited: (name, actor) => log.warn('rate limited', { limit: name, actor }),
    valkey,
  })
  // The Achievements, Leaderboards and Developers pages read Play through these routes (server-side,
  // public reads); the pages themselves are part of this site, not play.openvibe.network.
  // GAMES_SEASON (unset = no season) splits the Salvage Rush and haul boards into inside and outside the season.
  const season = parseSeason(process.env.GAMES_SEASON)
  const playPages = createPlayProxy({
    url: config.platform.playUrl,
    season: season ? seasonReads(db, season) : null,
    limits: actorLimits,
    address: (request) => resolveClientAddress(request, config.trustProxy),
    log: log.child({ system: 'play-pages' }),
  })
  const ticketStore = createWsTicketStore({ valkey })
  // One trusted-proxy-aware address resolution for the upgrade limit, the
  // ticket limit and logs (config.TRUST_PROXY; the socket address otherwise).
  const clientAddress = (req: IncomingMessage): string =>
    resolveClientAddress(req, config.trustProxy)
  // Published creator worlds in OpenVibe.Search (worlds/searchIndex.ts): through the outbox, so only with events on.
  const gamesSiteUrl = config.oauth?.selfUrl ?? 'https://openvibe.games'
  const gamesIndexNow = createGamesIndexNow(
    gamesSiteUrl,
    config.indexnowKey,
    log.child({ system: 'indexnow' }),
  )
  const worldSearch = outbox
    ? createWorldSearchIndex({
        db,
        outbox,
        baseUrl: gamesSiteUrl,
        log: log.child({ system: 'world-search' }),
      })
    : null
  worldSearch?.start()
  // GET /worlds/<id>: a published world's own page (the one Search links to).
  const serveWorldPage = createWorldPage({
    store: creatorWorlds,
    siteUrl: gamesSiteUrl,
    ...(worldSharing ? { sharing: worldSharing } : {}),
    audiences: worldAudiences,
    networkAuthUrl: config.networkAuthUrl,
  })
  // GET /steam and /api/steam: Steam's featured lists from OpenVibe.Sources (steam/steamCatalog.ts), synced hourly.
  const steamCatalog = createSteamCatalog({
    db,
    sourcesUrl: config.platform.sourcesUrl,
    tokens: platform?.tokens ?? null,
    log: log.child({ system: 'steam' }),
  })
  steamCatalog.start()
  const serveSteam = createSteamRoutes({ catalog: steamCatalog, siteUrl: gamesSiteUrl })
  // Creator worlds' JSON API (worlds/worldRoutes.ts). State changes run in the router's admission chain.
  const serveWorlds = createWorldRoutes({
    store: creatorWorlds,
    host: {
      online: () => worldHost.online(),
      applyMap: (id, map) => {
        void router.serialize(async () => worldHost.applyMap(id, map))
      },
      changed: (world, id) => router.serialize(() => worldHost.changed(world, id)),
      remove: (id, within) =>
        router.serialize(async () => {
          await worldHost.changed(null, id)
          await db.tx(async (t) => {
            await creatorWorlds.remove(id)
            await within?.(t)
          })
        }),
      scriptsChanged: (id) =>
        router.serialize(async () => {
          creatorContent.delete(id)
          await worldHost.scriptsChanged(id)
        }),
    },
    scriptsRun: config.creatorScripts,
    resolveUser: (token) =>
      config.networkAuthUrl
        ? resolveNetworkUser(config.networkAuthUrl, token)
        : Promise.resolve(null),
    limits: actorLimits,
    address: clientAddress,
    log: log.child({ system: 'worlds' }),
    perPerson: config.creatorWorldsPerPerson,
    events: { db, sink, siteUrl: gamesSiteUrl },
    indexNow: { siteUrl: gamesSiteUrl, client: gamesIndexNow },
    ...(worldSearch ? { search: worldSearch } : {}),
    ...(worldSharing ? { sharing: worldSharing } : {}),
    audiences: worldAudiences,
  })
  // The menu's network card (frame.menu-card@1): /.well-known/openvibe-menu.json, the newest published worlds.
  const serveMenuCard = createMenuCardHandler({ store: creatorWorlds })
  // The uniform share API for worlds: /api/v1/world/<id>/share and the shared-with-me listing.
  const serveWorldShare = worldSharing
    ? createWorldShareRoutes({
        sharing: worldSharing,
        store: creatorWorlds,
        resolveUser: (token) =>
          config.networkAuthUrl
            ? resolveNetworkUser(config.networkAuthUrl, token)
            : Promise.resolve(null),
        publicUrl: gamesSiteUrl,
        log: log.child({ system: 'world-sharing' }),
      })
    : null
  // The asset store's JSON API (worlds/assetRoutes.ts): builds and scripts creators publish for others' worlds.
  const serveAssets = createAssetRoutes({
    store: createCreatorAssetStore(db),
    worlds: creatorWorlds,
    resolveUser: (token) =>
      config.networkAuthUrl
        ? resolveNetworkUser(config.networkAuthUrl, token)
        : Promise.resolve(null),
    limits: actorLimits,
    address: clientAddress,
    log: log.child({ system: 'assets' }),
    perPerson: config.creatorAssetsPerPerson,
    events: { db, sink },
  })
  // The home page's live sections (net/portalHome.ts): players online, Play's boards and achievements, Vibe Heroes'
  // furthest teams, creator worlds and Steam's lists, built at most once a minute.
  const playTitlesUrl = config.platform.playUrl
  const homeSections = createPortalHome(
    {
      online: () => {
        const byPlace = router.onlineByPlace()
        let worlds = 0
        for (const count of worldHost.online().values()) worlds += count
        return {
          scraplandia: byPlace.get('scraplandia') ?? 0,
          salvageRush: byPlace.get('salvage-rush') ?? 0,
          worlds,
        }
      },
      titles: () => (playTitlesUrl ? readPlayTitles(playTitlesUrl) : Promise.resolve([])),
      board: async (game, period) => (await playBoards(game, period, 1, '127.0.0.1')).entries.slice(0, 5),
      heroes: () => casualLeaderboard(db, 'vibe-heroes', 5),
      worlds: () => creatorWorlds.listPublished(60, 0),
      everyone: (worlds) => everyonesWorlds(worlds, worldAudiences),
      steam: () => steamCatalog.lists(),
      // Stage games live on streams (12-10): Live's public streams and Bot's public live tapes.
      liveGames: () =>
        readLiveGames(
          process.env.GAMES_LIVE_URL ?? 'https://openvibe.live',
          process.env.GAMES_BOT_URL ?? 'https://openvibe.bot',
        ),
    },
    {
      site: gamesSiteUrl,
      playSite: config.oauth?.playUrl ?? 'https://play.openvibe.games',
      log: log.child({ system: 'home' }),
    },
  )
  // The casual games' JSON API (plan T22).
  const serveCasual = createCasualRoutes({
    db,
    networkAuthUrl: config.networkAuthUrl,
    limits: actorLimits,
    address: clientAddress,
    log: log.child({ system: 'casual' }),
  })
  const benchUrl = process.env.GAMES_BENCH_URL ?? 'https://bench.openvibe.services'
  const serveAiMatches = createAiMatchRoutes(db, benchUrl)
  let aiMatchTimer: ReturnType<typeof setInterval> | null = null
  if (process.env.GAMES_AI_MATCHES_ENABLED === '1' && platform) {
    const dailyCap = Number(process.env.GAMES_AI_MATCHES_DAILY_CAP ?? 0)
    const gamesPerMatch = Number(process.env.GAMES_AI_MATCHES_GAMES ?? 2)
    let offers: [Offer, Offer] | null = null
    try {
      const raw: unknown = JSON.parse(process.env.GAMES_AI_MATCHES_OFFERS ?? 'null')
      if (Array.isArray(raw) && raw.length === 2 && raw.every((o) => o && typeof o.provider === 'string' && typeof o.model === 'string' && o.provider && o.model)) offers = raw as [Offer, Offer]
    } catch { /* invalid configuration stays off */ }
    const aiUrl = process.env.GAMES_AI_URL
    if (offers && aiUrl && Number.isSafeInteger(dailyCap) && dailyCap > 0 && Number.isSafeInteger(gamesPerMatch) && gamesPerMatch > 0 && gamesPerMatch <= 100) {
      const bench = createBench(platform, benchUrl)
      const generate = createAiGenerate(platform, aiUrl)
      let busy = false
      const tick = () => {
        if (busy) return
        busy = true
        void runMatchJob(db, bench, generate, { enabled: true, dailyCap, gamesPerMatch, offers, publicBase: gamesSiteUrl })
          .catch((error: unknown) => log.warn('AI match failed', { error: String(error) }))
          .finally(() => { busy = false })
      }
      tick()
      aiMatchTimer = setInterval(tick, 60 * 60 * 1000)
    } else log.warn('AI matches enabled but configuration is incomplete')
  }
  const http = createHttpServer(
    config.staticDir,
    metrics,
    log.child({ system: 'http' }),
    config.mapPath,
    {
      networkAuthUrl: config.networkAuthUrl,
    },
    // LIVE map apply. Receives the validated v2 DOCUMENT, not a JSON string
    // of a fabricated v1 wire — the save pipeline has already parsed,
    // migrated and validated it, so there is nothing to re-parse here.
    (next, revision) => {
      try {
        setMapOverride(compileMapFileV2(next), content.world.id)
        for (const room of hub.activeRooms) {
          room.world.reconcileMapTerrain()
          room.world.reconcileMapStatics()
          room.world.reconcileMapZones()
          room.world.reconcileMapNodes()
          room.world.reconcileMapProps()
          room.game.reconcileMapNpcs()
          room.game.broadcastMapReload()
        }
        editors.broadcastSaved(revision)
        log.info('map applied live', { terrains: next.terrains.length, revision })
      } catch (err) {
        log.warn('live map apply failed', { error: String(err) })
      }
    },
    async (token, auth) => {
      // Signed-in accounts list by their openvibe.network identity; guests by
      // their browser token.
      let account = token
      if (auth) {
        const user = await resolveNetworkUser(config.networkAuthUrl, auth)
        if (!user?.subjectId) return []
        account = user.subjectId
        // Guest conversion (WS-B task 8): this browser's guest character shows up in the account's
        // list (and moves there) the moment it signs in, before any slot is picked.
        if (isGuestToken(token))
          await store.identity.adoptGuestCharacter(token, user.subjectId, Date.now())
      } else if (!isGuestToken(token)) {
        // Never list an account key's characters for a guest query.
        return []
      }
      return (await store.players.listByToken(account))
        .slice(0, 3)
        .map((p) => ({ slot: p.charSlot, name: p.name, appearance: p.appearance }))
    },
    config.oauth,
    {
      handle: (req, res) => {
        // The result page of a Salvage Rush round (/result/<round>): a shareable page with the score,
        // the rank and the player's own best, read from the rows the server wrote for that round.
        if (
          handleResultPage(req, res, {
            db,
            networkAuthUrl: config.networkAuthUrl,
            site: gamesSiteUrl,
          })
        )
          return true
        if (req.method === 'GET' && req.url?.split('?')[0] === '/api/v1/content') {
          const requestedWorld = new URL(req.url ?? '/', 'http://games.local').searchParams.get(
            'world',
          )
          if (requestedWorld !== null) {
            // A creator world: the plain creator pack and no installed packs (the client builds the same set).
            if (!CREATOR_WORLD_ID.test(requestedWorld)) {
              res.writeHead(404, {
                'content-type': 'application/json',
                'cache-control': 'no-store',
              })
              res.end('{"error":"world_not_found"}')
              return true
            }
            void contentForWorld(requestedWorld).then(
              (worldContent) => {
                const mods = worldContent.allMods()
                res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
                res.end(
                  JSON.stringify({
                    digest: worldContent.digest,
                    game: 'creator',
                    world: requestedWorld,
                    packs: mods.length ? [{ mods }] : [],
                  }),
                )
              },
              () => {
                res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
                res.end('{"error":"content_unavailable"}')
              },
            )
            return true
          }
          const requested = new URL(req.url ?? '/', 'http://games.local').searchParams.get('game')
          const placeId = router.resolve(requested ?? undefined)
          const selectedContent = contentByPlace.get(placeId)
          if (!selectedContent) throw new Error('place content missing')
          const staticPacks = packs.map(({ mods: _mods, ...pack }) => pack)
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(
            JSON.stringify({
              digest: selectedContent.digest,
              game: placeId,
              packs: [
                ...staticPacks,
                {
                  mods: selectedContent.allMods().filter((mod) => !builtInModIds.has(mod.id)),
                },
              ],
            }),
          )
          return true
        }
        if (serveMenuCard(req, res)) return true
        if (serveCasual(req, res)) return true
        if (serveAiMatches(req, res)) return true
        if (serveWorldShare?.(req, res)) return true
        if (serveWorlds(req, res)) return true
        if (serveAssets(req, res)) return true
        if (serveWorldPage(req, res)) return true
        if (serveSteam(req, res)) return true
        if (
          handleSurfRead(req, res, {
            db,
            networkAuthUrl: config.networkAuthUrl,
            ...(config.platform.playUrl
              ? {
                  playBoard: async (mapId: string) => {
                    const res = await fetch(
                      `${config.platform.playUrl}/api/v1/titles/surf/boards/${surfBoardId(mapId)}?period=all&page=1`,
                      {
                        headers: { accept: 'application/json' },
                        signal: AbortSignal.timeout(4_000),
                      },
                    )
                    if (!res.ok) return null
                    const body = (await res.json()) as {
                      entries?: { rank: number; name: string; score: number }[]
                    }
                    return {
                      entries: (body.entries ?? []).map((e) => ({
                        rank: Number(e.rank),
                        name: String(e.name),
                        score: Number(e.score),
                      })),
                    }
                  },
                }
              : {}),
            log: (message) => log.warn(message),
          })
        )
          return true
        if (playPages(req, res)) return true
        if (
          handleGameRead(req, res, {
            db,
            boards: playBoards,
            networkAuthUrl: config.networkAuthUrl,
            limits: actorLimits,
            address: (request) => resolveClientAddress(request, config.trustProxy),
          })
        )
          return true
        if (revocations.handle(req, res)) return true
        if (readiness.handle(req, res)) return true
        if (serveRelease(req, res)) return true
        if (serveShared(req, res)) return true
        if ((req.url ?? '').split('?')[0] === '/api/v1/platform' && req.method === 'GET') {
          // Operational status of the platform adapters; never secrets. The DB reads are async; the
          // response is written when they resolve. A database error answers 503 rather than leaving the
          // request hanging or rejecting unhandled.
          void (async () => {
            const mediaCounts = mirror ? await store.mediaMirrors.counts() : null
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(
              JSON.stringify({
                principal: platform ? platform.clientId : null,
                events: outbox
                  ? {
                      enabled: true,
                      pending: await outbox.pending(),
                      rejected: await outbox.rejected(),
                    }
                  : { enabled: false },
                media: mediaCounts
                  ? {
                      enabled: true,
                      namespace: config.platform.mediaNamespace,
                      ...mediaCounts,
                    }
                  : { enabled: false },
                mods: {
                  installed: mods.list().length,
                  active: mods.list().filter((m) => mods.isActive(m.mod.id)).length,
                  scripts: { enabled: scripts !== undefined, mods: scripts?.status() ?? [] },
                },
              }),
            )
          })().catch((err: unknown) => {
            log.warn('platform status failed', {
              error: String((err as Error | undefined)?.message ?? err),
            })
            if (res.writableEnded) return
            res.writeHead(503, {
              'content-type': 'application/problem+json; charset=utf-8',
              'cache-control': 'no-store',
            })
            res.end(
              JSON.stringify({
                title: 'service_unavailable',
                status: 503,
                detail: 'platform status unavailable',
              }),
            )
          })
          return true
        }
        return handleModsRequest(req, res, {
          registry: mods,
          authorize: authorizeStaff,
          onInstalled: syncScriptView,
          onChanged: syncScriptView,
          reload: async (id, request, actor) => {
            const prior = mods.get(id)
            if (!prior) throw new ModError('mod.not_found', `no mod ${id}`, 404)
            const checked = await mods.checkInstall(request, id)
            if (
              checked.manifest.runtime !== 'games-quickjs@1' ||
              checked.pack.mods?.length !== 1 ||
              prior.pack.mods?.length !== 1
            )
              throw new ModError('mod.pack_invalid', 'reload requires one script mod', 422)
            const script = ScriptModSchema.parse(checked.pack.mods[0])
            const old = ScriptModSchema.parse(prior.pack.mods[0])
            if (script.id !== old.id)
              throw new ModError('mod.pack_invalid', 'script id cannot change on reload', 422)
            if (!content.allMods().some((mod) => mod.id === script.id) || !scripts?.has(script.id))
              throw new ModError(
                'mod.reload_unavailable',
                'script is not running on this instance',
                409,
              )
            const grants = (
              script.capabilities ?? (['players.read', 'world.emit'] as const)
            ).filter((cap) => prior.granted.has(scriptGrant(cap)))
            const pinned = { ...script, granted: grants }
            const prepared: { commit(): void; cancel(): void }[] = []
            for (const host of scriptHosts.values()) {
              const candidate = await host.prepareReload(pinned, grants)
              if (!candidate.ok) {
                for (const priorCandidate of prepared) priorCandidate.cancel()
                throw new ModError('mod.reload_failed', candidate.error, 422)
              }
              prepared.push(candidate)
            }
            try {
              const view = await mods.replace(id, request, actor)
              for (const registryContent of contentByPlace.values())
                registryContent.replaceScriptMod(pinned)
              for (const candidate of prepared) candidate.commit()
              for (const room of router.activeRooms)
                room.game.announce(
                  `Script mod ${script.id} reloaded. New connections must use the updated content set.`,
                )
              return view
            } catch (error) {
              for (const candidate of prepared) candidate.cancel()
              throw error
            }
          },
          ...(modGrants ? { grants: modGrants } : {}),
          limits: actorLimits,
          log: log.child({ system: 'mods-api' }),
        })
      },
      onAssetStored: (asset) => mirror?.enqueue(asset),
      limits: actorLimits,
      clientAddress,
      homeSections,
      worldsFeed: () => creatorWorlds.listPublished(50, 0),
    },
    ticketStore,
    gamesIndexNow,
    config.placeId,
    // One map document per place: surf maps are separate files, each built-in place has its own document (an absent
    // file is an empty map, not a 404), and anything else has no map.
    (place) => {
      const surf = place ? surfMapOfPlace(place) : null
      if (surf) return surfMapPath(surf.id)
      if (!place || place === config.placeId)
        return primarySurf ? surfMapPath(primarySurf.id) : config.mapPath
      if (place === secondaryPlace) return config.secondaryMapPath
      return undefined
    },
  )
  const drainer = httpDrainer(http)
  world.reconcileMapNodes()
  world.reconcileMapProps()
  const gameWss = attachWebSocket(http, router, {
    tickets: ticketStore,
    upgradeLimits: actorLimits,
    clientAddress,
    log: log.child({ system: 'ws' }),
  })
  const editors = attachEditorWs(
    http,
    { networkAuthUrl: config.networkAuthUrl },
    log.child({ system: 'editor-ws' }),
  )
  http.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split('?')[0]
    if (drainer.stopping()) {
      // Stopping: no new sessions (the client retries after the restart).
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 5\r\n\r\n')
    } else if (path === '/ws') {
      // Authenticate at the upgrade: validate-and-consume the ticket before
      // ws.handleUpgrade runs (ADR-0007 netcode + decision 8).
      void acceptUpgrade(
        ticketStore,
        actorLimits,
        log.child({ system: 'ws-upgrade' }),
        req,
        socket,
        clientAddress,
      )
        .then((ok) => {
          if (!ok) return
          gameWss.handleUpgrade(req, socket, head, (ws) => gameWss.emit('connection', ws, req))
        })
        .catch((err: unknown) => {
          // A failure here must never become an unhandled rejection: refuse
          // the upgrade and let the client retry.
          log.warn('ws upgrade failed', { error: err instanceof Error ? err.message : String(err) })
          socket.destroy()
        })
    } else if (path === '/editor-ws') {
      editors.wss.handleUpgrade(req, socket, head, (ws) => editors.wss.emit('connection', ws, req))
    } else {
      socket.destroy()
    }
  })
  // Socket activation (2026-10-31): systemd's .socket unit holds the listener across restarts, so a deploy
  // queues requests in the kernel instead of answering 502. Without the socket unit, the usual listen.
  const socketActivated = process.env.LISTEN_FDS === '1' && Number(process.env.LISTEN_PID) === process.pid
  const onListening = (): void => {
    log.info('listening', socketActivated ? { fd: 3 } : { host: config.host, port: config.port })
  }
  if (socketActivated) http.listen({ fd: 3 }, onListening)
  else http.listen(config.port, config.host, onListening)

  // Scheduler loop with drift correction — never tied to timers' jitter. It
  // runs at the fastest room rate; each room's accumulator in InstanceHub
  // turns a slice into its own 30/100 Hz fixed steps.
  const schedulerRate = Math.max(config.tickRate, SURF_TICK_RATE)
  const tickMs = 1000 / schedulerRate
  const sliceSeconds = tickMs / 1000
  let nextTick = performance.now()
  let running = true
  const loop = (): void => {
    if (!running) return
    const now = performance.now()
    while (now >= nextTick) {
      router.step(sliceSeconds)
      nextTick += tickMs
      // If we fell far behind (debugger pause, EL stall), resync instead of
      // spiraling through hundreds of catch-up ticks.
      if (now - nextTick > 1000) nextTick = now + tickMs
    }
    setTimeout(loop, Math.max(0, nextTick - performance.now()))
  }
  loop()

  // A tick loop that dies (or is never scheduled again) leaves the process answering /healthz while
  // /api/ready's required `tick` check fails forever: production stayed 8 hours like that. Exit 1
  // after the readiness threshold plus the grace, so systemd restarts a working process.
  const tickWatchdog = createTickWatchdog({ metrics, log: log.child({ system: 'tick' }) })
  tickWatchdog.start()

  const metricsTimer = setInterval(() => metrics.logSummary(log), config.metricsLogSeconds * 1000)

  // ── Stop (roadmap WS-P lifecycle; manifests/services/games.json → lifecycle.shutdown) ──
  // systemd sends SIGTERM (TimeoutStopSec=30). In order: stop taking connections (HTTP and WebSocket
  // upgrades) while requests in flight carry on; stop the simulation, the metrics and prune timers and
  // the media mirror; tell every player, then close every game and editor socket with 1012 (each game
  // close saves that character and records games.player.left); a final checkpoint with every session
  // dirty; await the write-behind drain (the checkpoint and every queued save); let requests in flight
  // finish (DRAIN_MS); let the mirror pass and the progress summaries settle; stop the event outbox and
  // await its last send (unsent rows stay for the next start); close the database; exit 0. Everything
  // within DEADLINE_MS, else exit 1.
  let stopping: Promise<void> | null = null
  const shutdown = (signal: string): Promise<void> => {
    if (stopping) return stopping
    stopping = (async () => {
      const t0 = Date.now()
      log.info('shutting down', { signal, deadlineMs: DEADLINE_MS })
      const hard = setTimeout(() => {
        log.error('shutdown deadline passed: exiting 1', { deadlineMs: DEADLINE_MS })
        process.exit(1)
      }, DEADLINE_MS)
      hard.unref()
      const httpDone = drainer.close(DRAIN_MS)
      running = false
      tickWatchdog.stop()
      clearInterval(metricsTimer)
      if (aiMatchTimer) clearInterval(aiMatchTimer)
      clearInterval(heartbeatTimer)
      clearInterval(worldSweepTimer)
      worldSearch?.stop()
      steamCatalog.stop()
      clearInterval(pruneTimer)
      editors.stop()
      const mirrorDone = mirror?.stop()
      for (const room of router.activeRooms) room.game.announceRestart()
      const [players, editorPeers] = await Promise.all([
        closeSockets(gameWss, SOCKETS_MS),
        closeSockets(editors.wss, SOCKETS_MS),
      ])
      // Mark every session dirty and queue the final checkpoint, then let the whole write-behind queue
      // (that checkpoint plus every disconnect save queued before it) drain.
      const drained = await router.shutdown()
      for (const host of scriptHosts.values()) {
        await host.flushWrites()
        host.dispose()
      }
      const cut = await httpDone
      await within(2000, mirrorDone)
      await within(1000, progressSummary?.settle())
      await within(2000, outbox?.stop())
      await mods.flushWrites()
      await progressWriter.stop()
      inventoryRewards?.stop()
      playSync.stop()
      await within(1000, (async () => { await telemetryRetention.stop(); await telemetry.stop() })())   // request telemetry flushes first
      await store.close()
      await valkey?.close()
      log.info('stopped', {
        ms: Date.now() - t0,
        players: players.closed + players.terminated,
        editors: editorPeers.closed + editorPeers.terminated,
        terminated: players.terminated + editorPeers.terminated,
        requestsCut: cut,
        outbox: outbox ? 'stopped' : 'off',
        drained,
      })
      process.exit(0)
    })().catch((err: unknown) => {
      log.error('shutdown failed: exiting 1', { error: String((err as Error)?.stack ?? err) })
      process.exit(1)
    })
    return stopping
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err: unknown) => {
  console.error('fatal:', err)
  process.exit(1)
})
