import { qfromEuler, qidentity, qrotateVecInv, quat, vec3 } from '@openvibe/shared'
import type { SurfaceMaterialData } from './surface.js'
import type { FaceStyle, LogicDef, PointDef, StaticBody, WorldDef, ZoneDef } from './schema/world.js'

/**
 * Deterministic terrain heightfield shared by server physics, client
 * prediction physics and client rendering — all three MUST sample the
 * exact same function or players mispredict on every hill.
 *
 * Height = smooth value noise, faded to zero around the city and under
 * every authored static (walls, ramps, buildings sit on flat pads). The
 * world def is data; nothing here knows what a "city" is beyond its rect.
 */

/** Grid cell size in meters (physics + render resolution). */
export const TERRAIN_CELL = 1.25

/** Water surface height — terrain dips below this become lakes; beyond the
 * map edge the same sheet reads as the ocean around the island. */
export const WATER_LEVEL = -0.42

// ── Value noise (deterministic, no RNG state) ────────────────────────

function hash2(ix: number, iz: number): number {
  let h = (ix * 374761393 + iz * 668265263) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967295
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t)
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const fx = smooth(x - ix)
  const fz = smooth(z - iz)
  const a = hash2(ix, iz)
  const b = hash2(ix + 1, iz)
  const c = hash2(ix, iz + 1)
  const d = hash2(ix + 1, iz + 1)
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz
}

/** Raw rolling-hills elevation before any flattening. */
function rawHeight(x: number, z: number): number {
  return (
    (valueNoise(x / 26 + 100, z / 26 + 100) - 0.5) * 3.6 +
    (valueNoise(x / 9.5 + 40, z / 9.5 + 40) - 0.5) * 1.1 +
    (valueNoise(x / 3.7 + 7, z / 3.7 + 7) - 0.5) * 0.28
  )
}

/** 0 inside a pad rect, ramping to 1 over `ramp` meters outside it. */
function padMask(
  x: number,
  z: number,
  cx: number,
  cz: number,
  hx: number,
  hz: number,
  ramp: number,
): number {
  const dx = Math.max(0, Math.abs(x - cx) - hx)
  const dz = Math.max(0, Math.abs(z - cz) - hz)
  const d = Math.hypot(dx, dz)
  return smooth(Math.min(1, d / ramp))
}

interface Pad {
  cx: number
  cz: number
  hx: number
  hz: number
  ramp: number
}

const padCache = new WeakMap<WorldDef, Pad[]>()

function padsFor(world: WorldDef): Pad[] {
  let pads = padCache.get(world)
  if (pads) return pads
  pads = [
    // The whole walled city sits on a plain.
    { cx: 0, cz: 0, hx: 27, hz: 27, ramp: 12 },
  ]
  for (const s of world.statics) {
    // Ground-standing statics get a flat pad under their footprint so they
    // neither float nor sink when the noise rolls under them.
    const [hx, , hz] =
      s.shape.type === 'box'
        ? [s.shape.size[0] / 2, 0, s.shape.size[2] / 2]
        : [s.shape.radius, 0, s.shape.radius]
    pads.push({ cx: s.pos[0], cz: s.pos[2], hx: hx + 1.5, hz: hz + 1.5, ramp: 5 })
  }
  padCache.set(world, pads)
  return pads
}

// ── Edited-map override ──────────────────────────────────────────────
// When a hand-edited map (from the /editor tool) is loaded, its heightfield
// replaces the procedural noise everywhere — server physics, client
// prediction and rendering all sample the same grid.

/**
 * Map-authored seeds. `id` is REQUIRED: the map editor owns these objects and
 * reconciles them by stable id, and an array index is not identity. Player-
 * created props are a different thing entirely and never appear here.
 */
export interface MapNodeSpawn {
  id: string
  node: string
  pos: [number, number, number]
}

export interface MapPropSpawn {
  id: string
  item: string
  pos: [number, number, number]
  yaw?: number
}

/** An editor-placed NPC: where an archetype (`npc`) lives and wanders from. */
export interface MapNpcSpawn {
  id: string
  npc: string
  pos: [number, number, number]
}

export interface TerrainPatchData {
  id: string
  origin: [number, number, number]
  halfExtent: number
  sub: number
  heights: Float32Array
  /** Euler rotation — tilt patches into overhangs and cave roofs. */
  rot?: [number, number, number]
  /**
   * Canonical scale. X/Z widen the terrain's world footprint, Y scales the
   * height displacement about the patch's local origin. Absent = [1,1,1].
   * Rendering, collision and ground sampling all read it, so a scaled
   * terrain can never look different from what players walk on.
   */
  scale?: [number, number, number]
  /** Tiling texture basename (or custom:<name>); default grass. */
  tex?: string
  /** Tint color (hex). */
  color?: string
  /** Base style + paint layers — the v2 surface model. */
  surface?: SurfaceMaterialData
  /** Whole-surface UV transform from the face-edit tool. */
  uv?: FaceStyle
}

/**
 * The compiled runtime form of an authored map.
 *
 * There is no top-level heightfield any more. v1 had one as a MANDATORY
 * field, which is what made "no terrain" impossible to express: an empty map
 * still shipped a grid, so the world always had invisible ground. Terrain is
 * now just `terrains` — zero or more ordinary objects — and a map with none
 * genuinely has none.
 */
export interface MapOverride {
  /**
   * Map-authored static geometry, kept SEPARATE from the world def's own
   * statics. Both sides used to `content.world.statics.push(...)` at boot,
   * which merged authored geometry into base content permanently: the map
   * layer could never be replaced, so a live save added collision and never
   * moved or removed it, and re-applying a map appended a second copy.
   */
  statics?: StaticBody[]
  /** Editor-placed resource nodes (trees, deposits…) merged into seeding. */
  nodes?: MapNodeSpawn[]
  /** Editor-placed initial props merged into fresh-world seeding. */
  props?: MapPropSpawn[]
  /**
   * Editor-placed NPCs. A map with any replaces the content's NPC_SPAWNS,
   * which were laid out for the procedural world (see npcSpawnsFor).
   */
  npcs?: MapNpcSpawn[]
  /** Every terrain object in the map. May be empty. */
  terrains: TerrainPatchData[]
  /**
   * Map-authored zones. These AUGMENT the base world's content zones rather
   * than replacing them: rules combine most-restrictive-wins, so a map can add
   * a no-PvP area without being able to unlock one the world def declared.
   * The base list is never mutated — see `ZoneIndex.setMapZones`.
   */
  zones?: ZoneDef[]
  /** Named point entities (`info_target`, `info_teleport_destination`, cameras). */
  points?: PointDef[]
  /** Logic entities: relay, auto and timer. */
  logic?: LogicDef[]
  /** Editor-placed spawn point (overrides the world def). */
  spawn?: [number, number, number]
  spawnYaw?: number
  /** Movement preset authored by the map (overrides the world def). */
  movement?: 'default' | 'surf'
  /** Surf run metadata authored by the map (fail plane, stages, tier, author). */
  surf?: { title: string; author: string; tier: number; stages: number; failY: number }
}

let mapOverride: MapOverride | null = null
const placeMapOverrides = new Map<string, MapOverride>()
let suppressMapOverride = false

export function setMapOverride(map: MapOverride | null, worldId?: string): void {
  if (worldId) {
    if (map) placeMapOverrides.set(worldId, map)
    else placeMapOverrides.delete(worldId)
    return
  }
  mapOverride = map
}

export function getMapOverride(world?: WorldDef): MapOverride | null {
  if (suppressMapOverride) return null
  return world ? (placeMapOverrides.get(world.id) ?? mapOverride) : mapOverride
}

function bilinearGrid(
  heights: Float32Array,
  sub: number,
  halfExtent: number,
  x: number,
  z: number,
): number {
  const cell = (halfExtent * 2) / sub
  const fx = Math.min(Math.max((x + halfExtent) / cell, 0), sub - 1e-6)
  const fz = Math.min(Math.max((z + halfExtent) / cell, 0), sub - 1e-6)
  const ix = Math.floor(fx)
  const iz = Math.floor(fz)
  const tx = fx - ix
  const tz = fz - iz
  const w = sub + 1
  const h00 = heights[iz * w + ix] ?? 0
  const h10 = heights[iz * w + ix + 1] ?? 0
  const h01 = heights[(iz + 1) * w + ix] ?? 0
  const h11 = heights[(iz + 1) * w + ix + 1] ?? 0
  return h00 * (1 - tx) * (1 - tz) + h10 * tx * (1 - tz) + h01 * (1 - tx) * tz + h11 * tx * tz
}

/**
 * Ground sample = max of the base heightfield and every LEVEL terrain
 * patch covering (x, z). Patches are first-class ground: the starter
 * island can be converted into a patch (or deleted) and spawns, resource
 * nodes and props still land on whatever terrain is really there.
 * Rotated (tilted) patches are skipped — they're overhangs, not ground.
 */
/**
 * Highest terrain surface at (x, z), or null when no terrain covers it.
 * Returning null rather than a fabricated 0 is what lets an empty map be
 * empty instead of silently having a floor.
 */
function sampleOverride(map: MapOverride, x: number, z: number): number | null {
  let h: number | null = null
  for (const p of map.terrains ?? []) {
    if (p.rot && (Math.abs(p.rot[0]) > 0.02 || Math.abs(p.rot[2]) > 0.02)) continue
    const sx = p.scale?.[0] ?? 1
    const sy = p.scale?.[1] ?? 1
    const sz = p.scale?.[2] ?? 1
    if (sx === 0 || sz === 0) continue
    // World → patch-local: undo the patch's translation, then its scale.
    const lx = (x - p.origin[0]) / sx
    const lz = (z - p.origin[2]) / sz
    if (Math.abs(lx) > p.halfExtent || Math.abs(lz) > p.halfExtent) continue
    const ph = bilinearGrid(p.heights, p.sub, p.halfExtent, lx, lz) * sy + p.origin[1]
    if (h === null || ph > h) h = ph
  }
  return h
}

/** Height on a patch grid where physics has it: each cell is the two triangles buildPatchGrid makes of it. */
function triangleGrid(
  heights: Float32Array,
  sub: number,
  halfExtent: number,
  x: number,
  z: number,
): number {
  const cell = (halfExtent * 2) / sub
  const fx = Math.min(Math.max((x + halfExtent) / cell, 0), sub - 1e-6)
  const fz = Math.min(Math.max((z + halfExtent) / cell, 0), sub - 1e-6)
  const ix = Math.floor(fx)
  const iz = Math.floor(fz)
  const tx = fx - ix
  const tz = fz - iz
  const w = sub + 1
  const h00 = heights[iz * w + ix] ?? 0
  const h10 = heights[iz * w + ix + 1] ?? 0
  const h01 = heights[(iz + 1) * w + ix] ?? 0
  const h11 = heights[(iz + 1) * w + ix + 1] ?? 0
  // The cell is cut along its (ix+1, iz)–(ix, iz+1) diagonal.
  return tx + tz <= 1
    ? h00 + tx * (h10 - h00) + tz * (h01 - h00)
    : h11 + (1 - tx) * (h01 - h11) + (1 - tz) * (h10 - h11)
}

/**
 * The highest level terrain at (x, z) that is not above `ceiling`, or null where none is: what a player let go at
 * height `ceiling` comes down on. Unlike the ground sampler above it measures what physics collides with: each
 * patch moved, turned (its yaw too) and scaled the way MapTerrainLayer builds its body, on the collision triangles.
 * A spawn under the ground is not on it: from below a terrain lets a player fall through.
 */
export function mapTerrainFloorAt(
  map: MapOverride,
  x: number,
  z: number,
  ceiling: number,
): number | null {
  let best: number | null = null
  const q = quat()
  const local = vec3(0, 0, 0)
  const up = vec3(0, 0, 0)
  for (const p of map.terrains ?? []) {
    if (p.rot && (Math.abs(p.rot[0]) > 0.02 || Math.abs(p.rot[2]) > 0.02)) continue
    const sx = p.scale?.[0] ?? 1
    const sy = p.scale?.[1] ?? 1
    const sz = p.scale?.[2] ?? 1
    if (sx === 0 || sz === 0) continue
    if (p.rot) qfromEuler(q, p.rot[0], p.rot[1], p.rot[2])
    else qidentity(q)
    qrotateVecInv(up, q, vec3(0, 1, 0))
    // Where the vertical line through (x, z) meets the surface: exact for a level patch, a few steps for a slight tilt.
    let y = p.origin[1]
    let inside = true
    for (let step = 0; step < 4; step++) {
      qrotateVecInv(local, q, vec3(x - p.origin[0], y - p.origin[1], z - p.origin[2]))
      const lx = local.x / sx
      const lz = local.z / sz
      if (Math.abs(lx) > p.halfExtent || Math.abs(lz) > p.halfExtent) {
        inside = false
        break
      }
      y += (triangleGrid(p.heights, p.sub, p.halfExtent, lx, lz) * sy - local.y) / up.y
    }
    if (!inside || !Number.isFinite(y) || y > ceiling) continue
    if (best === null || y > best) best = y
  }
  return best
}

/**
 * Terrain elevation at (x, z), or null where the world has no terrain.
 * Callers that must place something regardless (spawn fallbacks) decide their
 * own default instead of the sampler inventing ground.
 */
export function terrainHeightAt(world: WorldDef, x: number, z: number): number | null {
  const override = getMapOverride(world)
  if (override) return sampleOverride(override, x, z)
  if (world.flatTerrain) return 0
  return terrainHeight(world, x, z)
}

/** Terrain elevation at world (x, z). */
/**
 * Terrain elevation at (x, z), with 0 where there is no terrain — the
 * convenience form for callers that need a number no matter what. Use
 * `terrainHeightAt` when "there is no ground here" is meaningful.
 */
export function terrainHeight(world: WorldDef, x: number, z: number): number {
  const override = getMapOverride(world)
  if (override) return sampleOverride(override, x, z) ?? 0
  if (world.flatTerrain) return 0
  let mask = 1
  for (const pad of padsFor(world)) {
    const m = padMask(x, z, pad.cx, pad.cz, pad.hx, pad.hz, pad.ramp)
    if (m < mask) mask = m
    if (mask === 0) return 0
  }
  return rawHeight(x, z) * mask
}

export interface TerrainGrid {
  positions: Float32Array
  indices: Uint32Array
  uvs: Float32Array
  /** Cells per side. */
  sub: number
  /** Half extent in meters. */
  halfExtent: number
}

/** The procedural heights as a flat grid (editor starting point). */
export function defaultHeights(world: WorldDef, sub: number): Float32Array {
  const half = world.groundHalfExtent
  const heights = new Float32Array((sub + 1) * (sub + 1))
  const saved = mapOverride
  mapOverride = null
  suppressMapOverride = true
  for (let j = 0; j <= sub; j++) {
    for (let i = 0; i <= sub; i++) {
      heights[j * (sub + 1) + i] = terrainHeight(
        world,
        -half + (i * half * 2) / sub,
        -half + (j * half * 2) / sub,
      )
    }
  }
  mapOverride = saved
  suppressMapOverride = false
  return heights
}

/** Full displaced grid (positions/indices/uvs) for physics + rendering. */
export function buildTerrainGrid(world: WorldDef): TerrainGrid {
  const half = world.groundHalfExtent
  const sub = Math.round((half * 2) / TERRAIN_CELL)
  const verts = (sub + 1) * (sub + 1)
  const positions = new Float32Array(verts * 3)
  const uvs = new Float32Array(verts * 2)
  const indices = new Uint32Array(sub * sub * 6)
  // Vertex layout + index winding copied verbatim from Babylon's ground
  // builder (row 0 at +z, z decreasing with row) so faces are guaranteed
  // front-side-up under Babylon's culling.
  let p = 0
  let u = 0
  for (let row = 0; row <= sub; row++) {
    for (let col = 0; col <= sub; col++) {
      const x = (col * (half * 2)) / sub - half
      const z = ((sub - row) * (half * 2)) / sub - half
      positions[p++] = x
      positions[p++] = terrainHeight(world, x, z)
      positions[p++] = z
      uvs[u++] = col / sub
      uvs[u++] = 1 - row / sub // v grows with +z
    }
  }
  let t = 0
  for (let row = 0; row < sub; row++) {
    for (let col = 0; col < sub; col++) {
      indices[t++] = col + 1 + (row + 1) * (sub + 1)
      indices[t++] = col + 1 + row * (sub + 1)
      indices[t++] = col + row * (sub + 1)
      indices[t++] = col + (row + 1) * (sub + 1)
      indices[t++] = col + 1 + (row + 1) * (sub + 1)
      indices[t++] = col + row * (sub + 1)
    }
  }
  return { positions, indices, uvs, sub, halfExtent: half }
}

/**
 * Grid for a free-floating terrain patch, in PATCH-LOCAL space (origin at
 * the patch center, unrotated) — same layout/winding as the main ground so
 * rendering and trimesh physics reuse it on both sides of the wire.
 */
export function buildPatchGrid(
  halfExtent: number,
  sub: number,
  heights: Float32Array,
): TerrainGrid {
  const verts = (sub + 1) * (sub + 1)
  const positions = new Float32Array(verts * 3)
  const uvs = new Float32Array(verts * 2)
  const indices = new Uint32Array(sub * sub * 6)
  let p = 0
  let u = 0
  for (let row = 0; row <= sub; row++) {
    for (let col = 0; col <= sub; col++) {
      const x = (col * (halfExtent * 2)) / sub - halfExtent
      const z = ((sub - row) * (halfExtent * 2)) / sub - halfExtent
      const j = Math.round((z + halfExtent) / ((halfExtent * 2) / sub))
      positions[p++] = x
      positions[p++] = heights[j * (sub + 1) + col] ?? 0
      positions[p++] = z
      uvs[u++] = col / sub
      uvs[u++] = 1 - row / sub
    }
  }
  let t = 0
  for (let row = 0; row < sub; row++) {
    for (let col = 0; col < sub; col++) {
      indices[t++] = col + 1 + (row + 1) * (sub + 1)
      indices[t++] = col + 1 + row * (sub + 1)
      indices[t++] = col + row * (sub + 1)
      indices[t++] = col + (row + 1) * (sub + 1)
      indices[t++] = col + 1 + (row + 1) * (sub + 1)
      indices[t++] = col + row * (sub + 1)
    }
  }
  return { positions, indices, uvs, sub, halfExtent }
}

/** Spawn point honoring the edited map (blank worlds place their own). */
export function worldSpawn(world: WorldDef): {
  pos: [number, number, number]
  yaw: number
} {
  const o = getMapOverride(world)
  return {
    pos: o?.spawn ?? [world.spawnPoint[0], world.spawnPoint[1], world.spawnPoint[2]],
    yaw: o?.spawnYaw ?? world.spawnYaw,
  }
}

/**
 * Scale a patch grid's vertices in place-of-copy. Physics uses this so a
 * scaled terrain's trimesh matches the visual mesh's `scaling`, which Babylon
 * applies in the same scale→rotate→translate order.
 */
export function scalePatchPositions(
  positions: Float32Array,
  scale: [number, number, number] | undefined,
): Float32Array {
  if (!scale || (scale[0] === 1 && scale[1] === 1 && scale[2] === 1)) return positions
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = (positions[i] ?? 0) * scale[0]
    out[i + 1] = (positions[i + 1] ?? 0) * scale[1]
    out[i + 2] = (positions[i + 2] ?? 0) * scale[2]
  }
  return out
}
