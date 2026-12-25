/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest'
import { createMoveState, normalizeStats } from '@openvibe/gameplay'
import { vec3 } from '@openvibe/shared'
import { DEFAULT_ROOM_TIMING, SURF_ROOM_TIMING } from '../config.js'
import { loadSurfOverride } from './surfMaps.js'
import { setMapOverride } from '@openvibe/content'
import { EnvironmentSystem } from './systems/environment.js'
import { MovementSystem } from './systems/movement.js'
import { SurfSystem } from './systems/surf.js'
import { SURF_BROWSER_RUNTIME, surfMapDigest } from './surfReceipt.js'

/**
 * Place-rule proof: in a surf place there is no fall damage, no void rescue,
 * and a join puts the capsule at the start line. These are the three hooks the
 * inventory names as conflicting with a time trial; the tests drive the real
 * systems with a minimal context so a rule cannot regress silently.
 */
function surfWorld() {
  const override = loadSurfOverride('surf_lagoon')
  const world = {
    id: 'surf_lagoon',
    movement: 'surf',
    zones: [],
    spawnPoint: [0, 2, 0],
    spawnYaw: 0,
  }
  setMapOverride(override, world.id)
  return { world, override }
}

function sessionFor(override: ReturnType<typeof loadSurfOverride>) {
  const spawn = override.spawn!
  return {
    playerId: 'p1',
    entityId: 'e1',
    token: 'guest:abc',
    subjectId: null,
    name: 'Tester',
    driving: null,
    lastInput: null,
    starvedTicks: 0,
    inputCredit: 0,
    inputQueue: [],
    lastProcessedSeq: 0,
    move: createMoveState(vec3(spawn[0], spawn[1], spawn[2])),
    yaw: 0,
    pitch: 0,
    buttons: 0,
    bodyStance: 0,
    moveSegments: [],
    surf: null as null | SurfSystem['tick'] extends never ? never : any,
    surfPb: null as number | null,
    surfWr: null as number | null,
    surfPbSplits: [] as number[],
    surfMapJoined: null as object | null,
    fallVy: 0,
    stats: normalizeStats(undefined),
    statsDirty: false,
    dirty: false,
  }
}

function ctxFor(session: any, respawns: string[], sent: unknown[]) {
  return {
    clock: { tick: 0 },
    config: { ...SURF_ROOM_TIMING, placeId: 'surf_lagoon', instanceSlot: 0 },
    env: {},
    regions: { update() {} },
    sessions: {
      values: () => [session][Symbol.iterator](),
      all: () => [session],
      bodyOf: () => undefined,
    },
    world: {
      content: { world: { id: 'surf_lagoon', movement: 'surf', zones: [] } },
      physics: { addBody: () => 1, removeBody() {}, setTransform() {}, sweepCapsule: () => null },
      entities: { get: () => undefined },
      spatial: { move() {}, forEachInRadius() {} },
      bodyOf: () => undefined,
    },
    systems: {
      settings: { movementParams: (base: unknown) => base },
      vehicles: { driveVehicle() {} },
      combat: { respawn: (_s: unknown, died: boolean) => respawns.push(died ? 'died' : 'void') },
    },
    net: {
      send: (_s: unknown, msg: unknown) => sent.push(msg),
      broadcastAll() {},
      timeWire: () => ({ t: 'time', frac: 0.3, weather: 'clear' }),
      statsWire: () => ({}),
    },
    integrations: {
      surf: {
        async pbRun() {
          return null
        },
        async pbMs() {
          return null
        },
        async wrMs() {
          return null
        },
        async topRuns() {
          return []
        },
        async record() {
          return { pb: true, wr: false, rank: null, pbMs: 1000, wrMs: 1000 }
        },
      },
    },
    log: { info() {}, warn() {} },
  }
}

describe('surf place rules', () => {
  it('does not apply fall damage in a surf place (but does in the default style)', () => {
    const { world } = surfWorld()
    const surfSession = sessionFor(loadSurfOverride('surf_lagoon'))
    surfSession.move.grounded = true
    surfSession.fallVy = -30
    const surfRespawns: string[] = []
    const surf = new MovementSystem(ctxFor(surfSession, surfRespawns, []) as any)
    surf.tick(ctxFor(surfSession, surfRespawns, []) as any, 1 / 30)
    expect(surfRespawns).toEqual([])
    expect(surfSession.fallVy).toBe(0)

    setMapOverride({ terrains: [], movement: 'default' }, world.id)
    const defaultSession = sessionFor(loadSurfOverride('surf_lagoon'))
    defaultSession.move.grounded = true
    defaultSession.fallVy = -300
    const defaultRespawns: string[] = []
    const movement = new MovementSystem(ctxFor(defaultSession, defaultRespawns, []) as any)
    movement.tick(ctxFor(defaultSession, defaultRespawns, []) as any, 1 / 30)
    expect(defaultRespawns).toEqual(['died'])
  })

  it('does not void-rescue a falling surf player, even below y = -25', () => {
    const { world } = surfWorld()
    const session = sessionFor(loadSurfOverride('surf_lagoon'))
    session.move.pos.y = -100
    const respawns: string[] = []
    const ctx = ctxFor(session, respawns, []) as any
    ctx.env = { timeOfDay: 0.3, weather: 'clear' }
    new EnvironmentSystem(ctx).tick(ctx, 1 / 30)
    expect(respawns).toEqual([])
    setMapOverride({ terrains: [], movement: 'default' }, world.id)
    const session2 = sessionFor(loadSurfOverride('surf_lagoon'))
    session2.move.pos.y = -100
    const respawns2: string[] = []
    const ctx2 = ctxFor(session2, respawns2, []) as any
    ctx2.env = { timeOfDay: 0.3, weather: 'clear' }
    new EnvironmentSystem(ctx2).tick(ctx2, 1 / 30)
    expect(respawns2).toContain('void')
  })

  it('spawns a surf join at the start line, never at a saved position', () => {
    const { override } = surfWorld()
    const session = sessionFor(override)
    // Pretend the character was saved half-way through the map.
    session.move.pos = vec3(123, 456, 789)
    const sent: any[] = []
    const surf = new SurfSystem(ctxFor(session, [], sent) as any)
    surf.onJoin(session as any)
    expect(session.surf).not.toBeNull()
    expect(session.move.pos.x).toBeCloseTo(override.spawn![0])
    expect(session.move.pos.y).toBeCloseTo(override.spawn![1])
    expect(session.move.pos.z).toBeCloseTo(override.spawn![2])
    expect(session.move.vel).toEqual(vec3(0, 0, 0))
    const state = sent.find((m) => m.t === 'surf_state')
    expect(state).toMatchObject({ running: false, stage: 0 })
  })
})

describe('surf room timing', () => {
  it('is 100 Hz with 20–30 Hz snapshots; the default room stays at 30/15', () => {
    expect(SURF_ROOM_TIMING.tickRate).toBe(100)
    const surfSnapshotRate = SURF_ROOM_TIMING.tickRate / SURF_ROOM_TIMING.snapshotEvery
    expect(surfSnapshotRate).toBeGreaterThanOrEqual(20)
    expect(surfSnapshotRate).toBeLessThanOrEqual(30)
    expect(surfSnapshotRate).toBe(25)

    expect(DEFAULT_ROOM_TIMING.tickRate).toBe(30)
    expect(DEFAULT_ROOM_TIMING.tickRate / DEFAULT_ROOM_TIMING.snapshotEvery).toBe(15)
  })

  it('emits surf_state at the room snapshot cadence, not every tick', () => {
    const { override } = surfWorld()
    const session = sessionFor(override)
    const sent: any[] = []
    const ctx = ctxFor(session, [], sent) as any
    const surf = new SurfSystem(ctx)
    surf.onJoin(session as any)
    sent.length = 0

    for (let tick = 1; tick <= 8; tick++) {
      ctx.clock.tick = tick
      surf.tick(ctx, 1 / SURF_ROOM_TIMING.tickRate)
    }
    expect(sent.filter((m) => m.t === 'surf_state')).toHaveLength(2)
  })
})

describe('surf run receipt fields', () => {
  const result = {
    mapId: 'surf_lagoon',
    timeMs: 12_340,
    splits: [5_000, 12_340],
    track: [{ tick: 1, x: 0, y: 0, z: 0, yaw: 0 }],
    startedTick: 1,
    finishedTick: 1_235,
    startFrac: 0,
    finishFrac: 0.5,
    fails: 0,
  }

  function finishOn(replaceMapMidRun: boolean | 'and back') {
    const { override, world } = surfWorld()
    const session = sessionFor(override)
    const ctx = ctxFor(session, [], []) as any
    const recorded: any[] = []
    ctx.integrations.surf.record = async (run: unknown) => {
      recorded.push(run)
      return { pb: true, wr: true, rank: null, pbMs: 12_340, wrMs: 12_340 }
    }
    const surf = new SurfSystem(ctx)
    surf.onJoin(session as any)
    // An editor save replaces the compiled map object while the run is under way.
    if (replaceMapMidRun) setMapOverride({ ...override, spawnYaw: 1 }, world.id)
    // ...and a second save (an undo) puts back a map identical to the one joined on.
    if (replaceMapMidRun === 'and back') setMapOverride(structuredClone(override), world.id)
    return { surf, session, recorded, override }
  }

  it('names the browser runtime and the compiled map the run was simulated on', async () => {
    const { surf, session, recorded, override } = finishOn(false)
    await (surf as any).finish(session, result)
    expect(recorded).toHaveLength(1)
    expect(recorded[0].runtime).toBe(SURF_BROWSER_RUNTIME)
    expect(recorded[0].mapDigest).toBe(surfMapDigest(override))
    expect(recorded[0].mapDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('names no map when the map was replaced after the player joined', async () => {
    const { surf, session, recorded } = finishOn(true)
    await (surf as any).finish(session, result)
    expect(recorded[0].runtime).toBe(SURF_BROWSER_RUNTIME)
    expect(recorded[0].mapDigest).toBeNull()
  })

  it('names no map when the map was replaced and then saved back to the same layout mid-run', async () => {
    // Part of this run was simulated on the other layout: it must not get the
    // joined map's digest (and so a comparable key) just because the last save
    // restored identical content.
    const { surf, session, recorded, override } = finishOn('and back')
    expect(surfMapDigest(structuredClone(override))).toBe(surfMapDigest(override))
    await (surf as any).finish(session, result)
    expect(recorded[0].mapDigest).toBeNull()
  })

  it('gives each surf map its own digest, independent of key order', () => {
    const lagoon = loadSurfOverride('surf_lagoon')
    const reordered = Object.fromEntries(Object.entries(lagoon).reverse()) as typeof lagoon
    expect(surfMapDigest(reordered)).toBe(surfMapDigest(lagoon))
    expect(surfMapDigest(loadSurfOverride('surf_canyon'))).not.toBe(surfMapDigest(lagoon))
  })
})
