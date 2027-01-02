/**
 * The gate every mutation goes through, and what it means for the save.
 *
 * "Nobody else holds it" is NOT permission — that is exactly how a server-authoritative lock system ends up never
 * being acquired, with both editors deciding they may proceed and the arbitration never running. A mutation happens
 * only once the server has actually granted the lock.
 *
 * With no session there is nobody to arbitrate with, and refusing to edit would make the editor unusable on a flaky
 * connection, so the edit happens. But the save publishes the whole document and locks never gate it, so what changed
 * then is remembered (`offlineEdits.ts`) and the save asks first. That record is taken from the DOCUMENT's own change
 * stream, not from `withLock`: undo/redo, moving the spawn and the probe change the document without passing through
 * `withLock`, and an offline change made there would otherwise be published over the colleague who holds it.
 *
 * Undo and redo while connected cannot ask for a lock first (a command does not say which objects it touches), so a
 * step is run, and taken back at once when it touched an object another editor holds: nothing of it is left to save.
 *
 * Kept out of the composition root so the tests drive the same wiring the editor runs.
 */
import type { EditorDocument } from '../document/editorDocument.js'
import type { CommandHistory } from '../history/commandHistory.js'
import type { SaveGate } from '../net/saveController.js'
import type { EditorConnection } from './editorConnection.js'
import { createOfflineEdits, type OfflineEdits } from './offlineEdits.js'

/** The part of the connection the gate reads and asks. */
export type GateConnection = Pick<
  EditorConnection,
  'connected' | 'isLockedByOther' | 'lockOwner' | 'ownsAll' | 'acquire'
>

export interface LockGateOptions {
  doc: EditorDocument
  history: CommandHistory<EditorDocument>
  /** The collaboration connection, or null before it exists (nobody can arbitrate yet). */
  connection: () => GateConnection | null
  setMessage: (m: string) => void
}

export interface LockGate {
  /**
   * Returns true when the caller may proceed NOW. Otherwise it has either requested the lock (and `then` will run on
   * the grant) or reported why not.
   */
  withLock(ids: readonly string[], then: () => void): boolean
  /** One undo step; false when there was none or it was taken back because another editor holds what it touched. */
  undo(): boolean
  /** One redo step, on the same terms as `undo`. */
  redo(): boolean
  /** What the save controller asks before it publishes, and tells once a save is stored. */
  saveGate: SaveGate
  /** The ids changed while nobody could arbitrate. */
  offlineEdits: OfflineEdits
}

export function createLockGate(opts: LockGateOptions): LockGate {
  const { doc, history, connection, setMessage } = opts
  const offlineEdits = createOfflineEdits()
  const online = (): boolean => connection()?.connected() ?? false

  // Every change to an object while the socket is down, whichever path made it.
  doc.subscribe((changes) => {
    if (online()) return
    const ids: string[] = []
    for (const c of changes) if ('id' in c) ids.push(c.id)
    offlineEdits.note(ids)
  })

  const withLock = (ids: readonly string[], then: () => void): boolean => {
    const wanted = ids.filter((id) => doc.has(id))
    if (wanted.length === 0) return false
    const c = connection()
    // No session: the edit happens, and the document's change stream
    // remembers it for the save.
    if (!c || !c.connected()) {
      then()
      return true
    }
    if (c.ownsAll(wanted)) {
      then()
      return true
    }
    const blocked = wanted.find((id) => c.isLockedByOther(id))
    if (blocked !== undefined) {
      setMessage(`🔒 ${blocked} is being edited by ${c.lockOwner(blocked) ?? 'someone'}`)
      return false
    }
    // All-or-nothing: a group edit that could only move half its members is
    // worse than one that does not start.
    c.acquire(wanted, then)
    return false
  }

  const step = (forward: boolean): boolean => {
    const touched = new Set<string>()
    const stop = doc.subscribe((changes) => {
      for (const c of changes) if ('id' in c) touched.add(c.id)
    })
    let moved: boolean
    try {
      moved = (forward ? history.redo() : history.undo()) !== null
    } finally {
      stop()
    }
    if (!moved) return false
    const c = connection()
    if (!c || !c.connected()) return true
    const blocked = [...touched].find((id) => c.isLockedByOther(id))
    if (blocked === undefined) return true
    // Exact inverse (history.test.ts): the document is back where it was.
    if (forward) history.undo()
    else history.redo()
    setMessage(
      `🔒 ${forward ? 'redo' : 'undo'} would change ${blocked}, which ${c.lockOwner(blocked) ?? 'someone'} is editing`,
    )
    return false
  }

  return {
    withLock,
    undo: () => step(false),
    redo: () => step(true),
    saveGate: {
      refusal: () => offlineEdits.refusal(connection()),
      checkpoint: () => offlineEdits.checkpoint(),
      published: (at) => offlineEdits.published(at),
    },
    offlineEdits,
  }
}
