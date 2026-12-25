import { describe, expect, it } from 'vitest'
import { createContent } from '../index.js'
import { blankHeights, emptyMapV2, type MapFileV2 } from '../mapFileV2.js'
import {
  CREATOR_MAP_LIMITS,
  CREATOR_SCRIPT_LIMITS,
  creatorMapIssues,
  creatorScriptsOf,
  creatorPlaceId,
  creatorWorldOf,
  creatorWorldPack,
  spawnOnGround,
  starterCreatorMap,
  STARTER_GROUND_ID,
} from './creatorWorld.js'
import { parseMapFile } from '../mapFileV2.js'
import { encodeHeights } from '../mapFile.js'

describe('creator worlds', () => {
  it('maps world ids to places and back, refusing anything else', () => {
    expect(creatorPlaceId('wabc123def0')).toBe('world:wabc123def0')
    expect(creatorWorldOf('world:wabc123def0')).toBe('wabc123def0')
    expect(creatorWorldOf('world:WABC123DEF0')).toBeNull()
    expect(creatorWorldOf('world:wabc')).toBeNull()
    expect(creatorWorldOf('scraplandia')).toBeNull()
    expect(creatorWorldOf(undefined)).toBeNull()
    expect(() => creatorWorldPack('../etc')).toThrow(/creator world id/)
  })

  it('builds the same def set on server and client, one per world, never Scraplandia’s', () => {
    const a = createContent([], creatorWorldPack('w0000000001'))
    expect(createContent([], creatorWorldPack('w0000000001')).digest).toBe(a.digest)
    expect(createContent([], creatorWorldPack('w0000000002')).digest).not.toBe(a.digest)
    expect(createContent().digest).not.toBe(a.digest)
    expect(a.world.id).toBe('creator_w0000000001')
    expect(a.world.zones).toEqual([])
  })

  it('starts a new world on flat ground over the whole play area, inside the creator limits', () => {
    const map = starterCreatorMap()
    const parsed = parseMapFile(JSON.parse(JSON.stringify(map)))
    expect(parsed.ok).toBe(true)
    const bytes = new TextEncoder().encode(JSON.stringify(map)).length
    expect(creatorMapIssues(map, bytes)).toEqual([])
    expect(bytes).toBeLessThan(64 * 1024)
    const ground = map.terrains[0]
    expect(map.terrains).toHaveLength(1)
    expect(ground).toMatchObject({ id: STARTER_GROUND_ID, pos: [0, 0, 0], halfExtent: 80, sub: 80 })
    // Every sample at height 0: the ground the spawn point (y 1.2) falls onto, above the sea.
    const heights = new Float32Array(
      Uint8Array.from(atob(ground?.heights ?? ''), (c) => c.charCodeAt(0)).buffer,
    )
    expect(heights.length).toBe(81 * 81)
    expect(heights.every((h) => h === 0)).toBe(true)
    expect(creatorWorldPack('w0000000001').map?.groundHalfExtent).toBe(ground?.halfExtent)
  })

  it('takes a plain map and refuses uploads, paint and oversized maps', () => {
    const plain: MapFileV2 = emptyMapV2()
    expect(creatorMapIssues(plain, 200)).toEqual([])
    const uploads: MapFileV2 = {
      ...plain,
      textures: [{ name: 'photo', url: '/map-assets/abc.png' }],
      models: [{ id: 'm', name: 'm', glb: '/map-assets/m.glb', bounds: [1, 1, 1] }],
    }
    const issues = creatorMapIssues(uploads, CREATOR_MAP_LIMITS.bytes + 1)
    expect(issues.some((i) => i.startsWith('bytes:'))).toBe(true)
    expect(issues.some((i) => i.startsWith('textures:'))).toBe(true)
    expect(issues.some((i) => i.startsWith('models:'))).toBe(true)
    const lights = Array.from({ length: CREATOR_MAP_LIMITS.lights + 1 }, (_, n) => ({
      ...(plain.lights[0] ?? {}),
      id: `l${n}`,
    })) as MapFileV2['lights']
    expect(creatorMapIssues({ ...plain, lights }, 10).some((i) => i.startsWith('lights:'))).toBe(
      true,
    )
    const painted = {
      ...plain,
      statics: [
        {
          id: 's',
          surface: {
            base: {},
            paint: {
              layers: [{ id: 'l', tex: 'none', color: '#ffffff', channel: 'r' }],
              mask: 'm',
            },
          },
        },
      ],
    } as unknown as MapFileV2
    expect(creatorMapIssues(painted, 10).some((i) => i.startsWith('statics:'))).toBe(true)
  })

  it("checks a world's scripts like an installed pack's, within the creator limits, and grants what each asks", () => {
    const mod = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'main.js',
      source: 'export function onTick() {}',
      hooks: ['onTick'],
    }
    expect(creatorScriptsOf([])).toEqual({ scripts: [], issues: [] })
    expect(creatorScriptsOf('nope').issues).toEqual(['scripts: a list of games-quickjs@1 mods'])
    const one = creatorScriptsOf([
      { ...mod, capabilities: ['storage.kv'], granted: ['player.message'] },
    ])
    expect(one.issues).toEqual([])
    expect(one.scripts[0]?.granted).toEqual(['storage.kv'])
    expect(creatorScriptsOf([mod]).scripts[0]?.granted).toEqual(['players.read', 'world.emit'])
    expect(creatorScriptsOf([{ ...mod, budgets: { cpuMs: 9999 } }]).issues[0]).toMatch(
      /^scripts\[0\]\.budgets\.cpuMs/,
    )
    expect(creatorScriptsOf([{ ...mod, extra: 1 }]).issues.length).toBeGreaterThan(0)
    expect(
      creatorScriptsOf([
        { ...mod, source: undefined, files: { 'main.js': "import x from 'fs'" } },
      ]).issues.some((i) => i.includes('fs')),
    ).toBe(true)
    const many = Array.from({ length: CREATOR_SCRIPT_LIMITS.mods + 1 }, (_, i) => ({
      ...mod,
      id: `m${i}`,
    }))
    expect(creatorScriptsOf(many).issues[0]).toMatch(/more than the 4/)
    expect(creatorScriptsOf(many).scripts).toEqual([])
    // A world with scripts is a def set with them, on both sides.
    const content = createContent([{ mods: one.scripts }], creatorWorldPack('wk3j9x0a2bq'))
    expect(content.allMods().map((m) => m.id)).toEqual(['hello'])
    expect(content.digest).not.toBe(createContent([], creatorWorldPack('wk3j9x0a2bq')).digest)
  })

  describe('the Spawn point stands on something', () => {
    const at = (map: MapFileV2, spawn: [number, number, number]): MapFileV2 => ({ ...map, spawn })
    const floor = (
      size: [number, number, number],
      pos: [number, number, number],
      turn: { yaw?: number; rot?: [number, number, number] } = {},
    ): MapFileV2['statics'][number] => ({
      id: 'floor',
      shape: { type: 'box', size },
      pos,
      yaw: 0,
      color: '#808080',
      ...turn,
    })

    it('on a new world, and anywhere on its starter ground', () => {
      expect(spawnOnGround(starterCreatorMap())).toBe(true)
      expect(spawnOnGround(at(starterCreatorMap(), [70, 0.5, -70]))).toBe(true)
    })

    it('not on an empty map, past the edge of the ground, or on ground sunk under the sea', () => {
      expect(spawnOnGround(emptyMapV2())).toBe(false)
      expect(spawnOnGround(at(starterCreatorMap(), [95, 1, 0]))).toBe(false)
      const sunk = starterCreatorMap()
      const ground = sunk.terrains[0]
      if (!ground) throw new Error('starter ground missing')
      sunk.terrains = [{ ...ground, pos: [0, -2, 0], heights: blankHeights(ground.sub) }]
      expect(spawnOnGround(sunk)).toBe(false)
    })

    it('on a floor the creator built over the water, but not beside it, under it, or on one under the sea', () => {
      const raft = { ...emptyMapV2(), statics: [floor([6, 0.5, 6], [20, 0.25, 20])] }
      expect(spawnOnGround(at(raft, [21, 1.2, 19]))).toBe(true)
      expect(spawnOnGround(at(raft, [30, 1.2, 20]))).toBe(false)
      expect(spawnOnGround(at(raft, [20, -3, 20]))).toBe(false)
      const sunk = { ...emptyMapV2(), statics: [floor([6, 0.5, 6], [20, -2, 20])] }
      expect(spawnOnGround(at(sunk, [20, -1, 20]))).toBe(false)
    })

    it('follows a turned pier the way physics turns it', () => {
      // 40 m long on its own z, turned 45°: it runs from the origin towards +x +z, not +x −z.
      const pier = {
        ...emptyMapV2(),
        statics: [floor([2, 0.5, 40], [0, 0.25, 0], { yaw: Math.PI / 4 })],
      }
      expect(spawnOnGround(at(pier, [10, 1, 10]))).toBe(true)
      expect(spawnOnGround(at(pier, [10, 1, -10]))).toBe(false)
      const euler = {
        ...emptyMapV2(),
        statics: [floor([2, 0.5, 40], [0, 0.25, 0], { rot: [0, Math.PI / 4, 0] })],
      }
      expect(spawnOnGround(at(euler, [10, 1, 10]))).toBe(true)
      expect(spawnOnGround(at(euler, [10, 1, -10]))).toBe(false)
    })

    // Each case below was measured against Rapier with the server's movement kernel: the spawns refused here drop
    // the player to the safety floor under the sea (y −0.58) or out of the world.
    const ground = (map: MapFileV2): MapFileV2['terrains'][number] => {
      const t = map.terrains[0]
      if (!t) throw new Error('starter ground missing')
      return t
    }

    it('not under the ground: a spawn below the surface falls through it', () => {
      // The creator lifted the starter ground 3 m and never placed a Spawn point: players start at y 1.2, inside it.
      const lifted = starterCreatorMap()
      lifted.terrains = [{ ...ground(lifted), pos: [0, 3, 0] }]
      expect(spawnOnGround(lifted)).toBe(false)
      expect(spawnOnGround(at(lifted, [0, 4.2, 4]))).toBe(true)
      // A Spawn point dragged just under flat ground, or far under it.
      expect(spawnOnGround(at(starterCreatorMap(), [0, 0, 4]))).toBe(true)
      expect(spawnOnGround(at(starterCreatorMap(), [0, -0.02, 4]))).toBe(false)
      expect(spawnOnGround(at(starterCreatorMap(), [0, -5, 4]))).toBe(false)
    })

    it('stands on the ground below the spawn, not on a terrain over it', () => {
      const map = starterCreatorMap()
      const base = ground(map)
      map.terrains = [
        base,
        { ...base, id: 'roof', halfExtent: 10, sub: 10, heights: blankHeights(10), pos: [0, 5, 0] },
      ]
      expect(spawnOnGround(at(map, [0, 1.2, 4]))).toBe(true)
      const roofOnly = { ...map, terrains: map.terrains.slice(1) }
      expect(spawnOnGround(at(roofOnly, [0, 1.2, 4]))).toBe(false)
    })

    it('measures a turned ground where physics turns it', () => {
      const turned = starterCreatorMap()
      turned.terrains = [{ ...ground(turned), rot: [0, Math.PI / 4, 0] }]
      // The 160 m square turned 45°: its corners lie on the axes, and (75, 75) is past its edge.
      expect(spawnOnGround(at(turned, [75, 1.2, 75]))).toBe(false)
      expect(spawnOnGround(at(turned, [110, 1.2, 0]))).toBe(true)
      expect(spawnOnGround(at(turned, [0, 1.2, 4]))).toBe(true)
    })

    it('reads sculpted ground on the triangles physics collides with', () => {
      // One 4 m cell with a saddle: 0 at two corners, 3 at the other two. Across its middle the collision triangles
      // stand at 3 m, where a smooth blend would say 1.5 m.
      const sub = 4
      const h = new Float32Array((sub + 1) ** 2)
      h[2 * (sub + 1) + 3] = 3
      h[3 * (sub + 1) + 2] = 3
      const saddle = starterCreatorMap()
      saddle.terrains = [{ ...ground(saddle), halfExtent: 8, sub, heights: encodeHeights(h) }]
      expect(spawnOnGround(at(saddle, [2, 1.6, 2]))).toBe(false)
      expect(spawnOnGround(at(saddle, [2, 3.1, 2]))).toBe(true)
    })

    it('not inside or under a floor: only a top at or below the spawn holds a player', () => {
      const raft = { ...emptyMapV2(), statics: [floor([6, 0.5, 6], [20, 0.25, 20])] }
      expect(spawnOnGround(at(raft, [20, 0.5, 20]))).toBe(true)
      // At the raft's underside, and inside a 4 m block with the start under the sea line.
      expect(spawnOnGround(at(raft, [20, 0, 20]))).toBe(false)
      const block = { ...emptyMapV2(), statics: [floor([6, 4, 6], [20, -1.5, 20])] }
      expect(spawnOnGround(at(block, [20, -0.45, 20]))).toBe(false)
      expect(spawnOnGround(at(block, [20, 1.2, 20]))).toBe(true)
    })

    it('measures a ramp, a log and a ball where they are, not by their reach', () => {
      // A 4 m board tilted 45° about x: its −z end is high, its +z end low.
      const ramp = {
        ...emptyMapV2(),
        statics: [floor([4, 0.5, 4], [20, 0.25, 20], { rot: [Math.PI / 4, 0, 0] })],
      }
      expect(spawnOnGround(at(ramp, [20, 3, 18.6]))).toBe(true)
      expect(spawnOnGround(at(ramp, [20, 1, 21]))).toBe(true)
      expect(spawnOnGround(at(ramp, [20, -0.4, 21.9]))).toBe(false)
      expect(spawnOnGround(at(ramp, [20, 1.5, 18.6]))).toBe(false)
      expect(spawnOnGround(at(ramp, [20, 4, 21.9]))).toBe(false)
      const log = {
        ...emptyMapV2(),
        statics: [
          {
            ...floor([1, 1, 1], [20, 0.3, 20], { rot: [0, 0, Math.PI / 2] }),
            shape: { type: 'cylinder' as const, radius: 0.8, height: 8 },
          },
        ],
      }
      expect(spawnOnGround(at(log, [20, 2, 20]))).toBe(true)
      expect(spawnOnGround(at(log, [20, 2, 21]))).toBe(false)
      const ball = {
        ...emptyMapV2(),
        statics: [
          { ...floor([1, 1, 1], [20, 0.5, 20]), shape: { type: 'sphere' as const, radius: 2 } },
        ],
      }
      expect(spawnOnGround(at(ball, [20, 4, 20]))).toBe(true)
      expect(spawnOnGround(at(ball, [21.5, -0.3, 20]))).toBe(false)
    })
  })
})
