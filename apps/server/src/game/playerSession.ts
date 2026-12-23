import type { Appearance, ClientInput } from '@openvibe/protocol'
import type { ContentRegistry } from '@openvibe/content'
import type { Inventory, SkillSet } from '@openvibe/gameplay'
import {
  CraftQueue,
  createMoveState,
  eyeOffsetFor,
  movementParamsFor,
  movementStyleFor,
  normalizeStats,
  type PlayerMoveState,
  type SurfRunState,
  type SurvivalStats,
} from '@openvibe/gameplay'
import type { ItemStack, ReputationDto } from '@openvibe/gameplay'
import type { EntityId, PlayerId, Quat, Vec3 } from '@openvibe/shared'

export const INVENTORY_SIZE = 24
export const HOTBAR_SIZE = 6

/** Server-held physgun grab state. */
export interface HeldProp {
  entityId: EntityId
  /** Hold distance from the eye along the view ray (to the GRAB POINT). */
  dist: number
  /** Grab point in the body's local space — the prop hangs from where you
   * actually grabbed it, GMod-style, not from its center. */
  localOffset: Vec3
  /** Angle snap (Shift+E): quantizes the FULL world orientation each drive
   * tick — quantizing just the offsets is invisible on an arbitrary grab
   * pose, which is why offset-snapping never visibly worked. */
  snap: boolean
  snapStep: number
  /** Full body orientation at grab time, relative to the player's view yaw:
   * the prop keeps its exact pose (incl. tilt/roll) and turns with the view. */
  grabRot: Quat
  /** Grid-lock: quantize the drive target while held. */
  grid: boolean
  /** Grid cell size (m). */
  gridSize: number
}

/**
 * Per-connection authoritative player state. Everything gameplay-relevant
 * lives here on the server; the client only ever sees replicated copies.
 */
export interface PlayerSession {
  playerId: PlayerId
  entityId: EntityId
  token: string
  /** Canonical openvibe.network subject of the account; null for local guests. */
  subjectId: string | null
  /**
   * When the Network sign-in behind this session was issued (JWT iat, seconds); null for guests. A
   * sign-out everywhere after it closes the session (network.user.token_valid_after).
   */
  authIat: number | null
  /** Which of the account's characters this is (0 … MAX_CHARACTERS - 1). */
  charSlot: number
  /** openvibe.network rank; gates edit mode + moderation. */
  rank: 'owner' | 'admin' | 'moderator' | null
  name: string
  move: PlayerMoveState
  /** Latest processed view angles (authoritative for ray origins). */
  yaw: number
  pitch: number
  buttons: number
  inventory: Inventory
  skills: SkillSet
  /** Player ids THIS player trusts with their props (one-directional). */
  friends: Set<string>
  appearance: Appearance
  craftQueue: CraftQueue
  activeHotbar: number
  /** Holstered: active slot's item is put away (empty hands). */
  holstered: boolean
  held: HeldProp | null
  /** LMB held with the physgun out: the beam is firing. While nothing is
   * latched the server re-tries the grab each tick (GMod sweep-to-grab). */
  grabbing: boolean
  /** Worn armor piece (null = nothing). Durability lives in stack meta. */
  armor: ItemStack | null
  /** Faction reputation scores (persistent). */
  reputation: ReputationDto
  /** Unlocked blueprint recipe ids (persistent). */
  unlocks: Set<string>
  /** Active contract + progress (persistent). */
  activeJob: { job: string; progress: number } | null
  /** Chassis entity currently being driven (transient). */
  driving: EntityId | null
  /** Survival vitals (server-authoritative; replicated only to the owner). */
  stats: SurvivalStats
  /** Vitals changed since last stats message. */
  statsDirty: boolean
  /** Container prop this player currently has open (pushed on change). */
  openContainer: EntityId | null
  /** Most negative airborne vertical velocity (fall-damage tracking). */
  fallVy: number
  /** Surf run tracker; null outside a surf place. */
  surf: SurfRunState | null
  /** Surf practice mode: stage travel and no ranked runs/PB writes. */
  surfPractice: boolean
  /** Cached personal best/world record shown in surf_state. */
  surfPb: number | null
  surfWr: number | null
  /** The PB's split times (HUD deltas). */
  surfPbSplits: number[]
  /**
   * The compiled surf map object this player joined on. Every save replaces the
   * object, so a run names the map only while this is still the live one; a
   * save and a save back to identical content still name none.
   */
  surfMapJoined: object | null
  /** This tick's authoritative movement segments (cleared by MovementSystem). */
  moveSegments: { from: Vec3; to: Vec3; yaw: number }[]
  /** Per-trigger inside state, so OnStartTouch/OnEndTouch fire once per crossing. */
  triggerTouches: Map<string, boolean>
  /** Last tick a trigger fired OnStartTouch, for `trigger_multiple`'s `wait`. */
  triggerStartTicks: Map<string, number>
  /** Tick of the last accepted use/swing (server-side swing cooldown). */
  lastUseTick: number
  /** Stance the kinematic physics body was last built for. */
  bodyStance: number
  /** For weld feedback and equipment lookups without threading the registry. */
  content: ContentRegistry
  /** Pending input commands (bounded queue: anti-speedup). */
  inputQueue: ClientInput[]
  lastInput: ClientInput | null
  /** Consecutive ticks with no input to simulate (a late or quiet client). */
  starvedTicks: number
  /** Input credit: one per tick, spent one per simulated input (systems/movement.ts takeInputs). */
  inputCredit: number
  lastProcessedSeq: number
  /** Entity ids this client currently knows about (interest management). */
  known: Set<EntityId>
  /** Ground-plane cells this client subscribed to on the last snapshot. */
  interestCells: Set<number>
  /** Player state changed since last persistence flush. */
  dirty: boolean
  /** `welcome` was sent; chat is refused before it (the client is not in the game yet). */
  welcomed: boolean
  send(text: string): void
  closeConnection(code: number, reason: string): void
}

export interface SessionInit {
  playerId: PlayerId
  entityId: EntityId
  token: string
  subjectId?: string | null
  authIat?: number | null
  charSlot?: number
  rank?: 'owner' | 'admin' | 'moderator' | null
  name: string
  spawn: Vec3
  yaw: number
  inventory: Inventory
  skills: SkillSet
  friends: Set<string>
  appearance: Appearance
  stats?: Partial<SurvivalStats> | undefined
  armor?: ItemStack | null
  reputation?: ReputationDto
  unlocks?: string[]
  activeJob?: { job: string; progress: number } | null
  content: ContentRegistry
  send(text: string): void
  closeConnection(code: number, reason: string): void
}

export function createSession(init: SessionInit): PlayerSession {
  return {
    playerId: init.playerId,
    entityId: init.entityId,
    token: init.token,
    subjectId: init.subjectId ?? null,
    authIat: init.authIat ?? null,
    charSlot: init.charSlot ?? 0,
    rank: init.rank ?? null,
    name: init.name,
    move: createMoveState(init.spawn),
    yaw: init.yaw,
    pitch: 0,
    buttons: 0,
    inventory: init.inventory,
    skills: init.skills,
    friends: init.friends,
    appearance: init.appearance,
    craftQueue: new CraftQueue(),
    activeHotbar: 0,
    holstered: false,
    held: null,
    grabbing: false,
    armor: init.armor ?? null,
    reputation: init.reputation ?? {},
    unlocks: new Set(init.unlocks ?? []),
    activeJob: init.activeJob ?? null,
    driving: null,
    stats: normalizeStats(init.stats),
    statsDirty: true,
    openContainer: null,
    fallVy: 0,
    surf: null,
    surfPractice: false,
    surfPb: null,
    surfWr: null,
    surfPbSplits: [],
    surfMapJoined: null,
    moveSegments: [],
    triggerTouches: new Map(),
    triggerStartTicks: new Map(),
    lastUseTick: 0,
    bodyStance: 0,
    content: init.content,
    inputQueue: [],
    lastInput: null,
    starvedTicks: 0,
    inputCredit: 0,
    lastProcessedSeq: 0,
    known: new Set(),
    interestCells: new Set(),
    dirty: true,
    welcomed: false,
    send: init.send,
    closeConnection: init.closeConnection,
  }
}

/** Eye position for view rays — stance-aware, matches the client camera. */
export function eyePosition(session: PlayerSession, out: Vec3): Vec3 {
  const params = movementParamsFor(movementStyleFor(session.content.world))
  out.x = session.move.pos.x
  out.y = session.move.pos.y + eyeOffsetFor(session.move.stance, params)
  out.z = session.move.pos.z
  return out
}

/** View direction from authoritative yaw/pitch. */
export function viewDirection(session: PlayerSession, out: Vec3): Vec3 {
  const cp = Math.cos(session.pitch)
  out.x = Math.sin(session.yaw) * cp
  out.y = Math.sin(session.pitch)
  out.z = Math.cos(session.yaw) * cp
  return out
}
