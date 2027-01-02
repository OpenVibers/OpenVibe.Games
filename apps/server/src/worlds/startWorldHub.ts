import {
  creatorWorldOf,
  type ContentRegistry,
  type ScriptCapability,
  type ScriptMod,
} from '@openvibe/content'
import {
  InstanceRegistry,
  openPgStore,
  scriptFingerprint,
  type CreatorWorldStore,
  type InstanceLease,
  type PersistenceStore,
} from '@openvibe/persistence'
import { createRapierWorld, type RapierModule } from '@openvibe/physics/rapier'
import type { Logger } from '@openvibe/shared'
import type { Db } from 'openvibe-sdk/db'
import type { ServerConfig } from '../config.js'
import { GameServer } from '../game/gameServer.js'
import { GameWorld } from '../game/gameWorld.js'
import { InstanceHub } from '../game/instanceHub.js'
import { ScriptModHost } from '../mods/script/host.js'
import { PgScriptStorage } from '../mods/script/storage.js'
import type { ServerMetrics } from '../observability/metrics.js'
import { sandboxStore } from './sandboxStore.js'
import type { StartWorldHub } from './worldHost.js'

export interface WorldHubDeps {
  db: Db
  rapier: RapierModule
  config: ServerConfig
  metrics: ServerMetrics
  log: Logger
  /** The creator pack's def set for a world, with its scripts when they run (the one /api/v1/content?world= reports). */
  contentFor: (worldId: string) => ContentRegistry | Promise<ContentRegistry>
  /**
   * The QuickJS host for one room of a world with scripts (main.ts, GAMES_CREATOR_SCRIPTS), or undefined: no scripts
   * run there. Its storage is the world's own place.
   */
  scriptsFor?: (
    content: ContentRegistry,
    placeId: string,
    slot: number,
    store: PersistenceStore,
  ) => Promise<ScriptModHost | undefined>
}

/**
 * The QuickJS host for a room of a world with scripts (GAMES_CREATOR_SCRIPTS): each mod has what it asked for (all four
 * capabilities are scoped to the room and the world's own storage); budgets and strikes are the host's own. A script
 * the host turns off goes to `stops` (main.ts: the world's store, for its owner on /worlds); the tick never waits on it.
 */
export function worldScriptsFactory(
  log: Logger,
  stops?: Pick<CreatorWorldStore, 'recordScriptStop'>,
): NonNullable<WorldHubDeps['scriptsFor']> {
  return async (content, placeId, slot, store) => {
    const worldId = creatorWorldOf(placeId)
    const { createQuickJsSandboxFactory } = await import('../mods/script/quickjs.js')
    const grants = Object.fromEntries(
      content.allMods().map((mod) => [mod.id, mod.granted ?? ['players.read', 'world.emit']]),
    ) as Record<string, ScriptCapability[]>
    return new ScriptModHost(
      content.allMods(),
      createQuickJsSandboxFactory(),
      log.child({ placeId, slot, creator: true }),
      undefined,
      {
        placeSeed: slot === 0 ? placeId : `${placeId}:${slot}`,
        grants,
        storage: new PgScriptStorage(store.mods, placeId, log),
        ...(stops && worldId
          ? {
              onDisabled: (mod: ScriptMod, reason: string) =>
                void stops
                  .recordScriptStop(
                    worldId,
                    {
                      scriptId: mod.id,
                      scriptVersion: mod.version,
                      fingerprint: scriptFingerprint(mod),
                      reason,
                    },
                    Date.now(),
                  )
                  .catch((err: unknown) =>
                    log.warn('creator script stop not kept', {
                      world: worldId,
                      mod: mod.id,
                      error: String(err),
                    }),
                  ),
            }
          : {}),
      },
    )
  }
}

/**
 * Starts one creator world as a single-room hub: its place row, a lease on slot 0, then a sandboxed room (the
 * world's rows are kept, characters are not; no NPCs, world events, rewards or events). The caller has already set
 * the world's map override. Null when the slot is held elsewhere or the room fails to start.
 */
export function createWorldHubStarter(deps: WorldHubDeps): StartWorldHub {
  const { db, rapier, config, metrics, log } = deps
  return async (world, placeId) => {
    const worldContent = await deps.contentFor(world.id)
    const worldRegistry = new InstanceRegistry(db, placeId)
    const worldLog = log.child({ system: 'world', place: placeId })
    const createWorldRoom = async (slot: number, lease: InstanceLease) => {
      const roomStore = sandboxStore(
        openPgStore(db, {
          placeId,
          instanceSlot: slot,
          leaseGuard: () => worldRegistry.assertHeld(lease, Date.now()),
        }),
      )
      await roomStore.ensurePlace(world.title)
      const roomPhysics = createRapierWorld(rapier)
      const roomWorld = new GameWorld(worldContent, roomPhysics, worldLog, config.interestCell)
      await roomWorld.seedOrRestore(roomStore)
      roomWorld.reconcileMapNodes()
      roomWorld.reconcileMapProps()
      const scripts =
        worldContent.allMods().length > 0
          ? await deps.scriptsFor?.(worldContent, placeId, slot, roomStore)
          : undefined
      const roomGame = new GameServer(
        {
          ...config,
          placeId,
          instanceSlot: slot,
          maxPlayers: config.creatorWorldPlayers,
          sandbox: true,
        },
        roomWorld,
        roomStore,
        metrics,
        log.child({ system: 'game', place: placeId }),
        scripts ? { scripts } : {},
      )
      await roomGame.load()
      await scripts?.start()
      return {
        lease,
        game: roomGame,
        world: roomWorld,
        dispose: async () => {
          await scripts?.flushWrites()
          scripts?.dispose()
          roomPhysics.dispose()
        },
      }
    }
    // The places row first: game_instances references it.
    await openPgStore(db, { placeId }).ensurePlace(world.title)
    const claim = await worldRegistry.claim(
      0,
      config.creatorWorldPlayers,
      crypto.randomUUID(),
      Date.now(),
      60_000,
    )
    if (!claim) return null
    let room: Awaited<ReturnType<typeof createWorldRoom>>
    try {
      room = await createWorldRoom(0, claim)
    } catch (err) {
      worldLog.warn('creator world failed to start', { error: String(err) })
      await worldRegistry.stop(claim).catch(() => undefined)
      return null
    }
    const running = await worldRegistry.renew(claim, Date.now(), 15_000, 'running')
    if (!running) {
      await room.dispose()
      return null
    }
    room.lease = running
    return new InstanceHub(
      worldRegistry,
      room,
      1,
      config.creatorWorldPlayers,
      createWorldRoom,
      log.child({ system: 'instances', place: placeId }),
    )
  }
}
