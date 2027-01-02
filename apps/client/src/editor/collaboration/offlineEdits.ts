/**
 * Edits made while nobody could arbitrate.
 *
 * A disconnected editor keeps editing: refusing would make the editor unusable on a flaky connection, and that is by
 * design. Where those edits may end up was not. The map is saved as ONE whole document over HTTP, and the
 * collaboration socket is presence and arbitration only — locks never gate that save — so an edit made without a lock
 * could be published straight over the colleague who holds that object's lock.
 *
 * So every id changed while the socket was down is remembered here, and the save is refused while the server's lock
 * table still shows another editor holding one of them, and while the socket is down at all (nobody can then say who
 * holds what). Nothing is taken: a lock nobody is editing under any more would block a colleague with no one to
 * release it. An edit made under a granted lock needs none of this — it was arbitrated when it happened.
 *
 * An id is forgotten once a save that contained its change was stored (it is published; a colleague who selects it
 * later must not block every save after that) or when the server's document replaced the local one. A change made
 * after the save was serialised is newer than what was stored and stays remembered.
 */
import type { EditorConnection } from './editorConnection.js'

/** The little of the connection this reads; a fake in tests. */
export type LockTable = Pick<EditorConnection, 'connected' | 'isLockedByOther' | 'lockOwner'>

export interface OfflineEdits {
  /** Remember ids changed while nobody could arbitrate. */
  note(ids: readonly string[]): void
  /** Why the save may not go out yet, or null when it may. No lock table yet means nobody can arbitrate. */
  refusal(locks: LockTable | null): string | null
  /** A mark for what a document serialised now contains; hand it to `published` once that save is stored. */
  checkpoint(): number
  /** The save serialised at `checkpoint` was stored: every change noted up to it is published. */
  published(checkpoint: number): void
  /** The document was replaced: nothing local is left to protect. */
  clear(): void
  /** The ids still remembered (tests, diagnostics). */
  pending(): string[]
}

export function createOfflineEdits(): OfflineEdits {
  /** id → the sequence number of its latest offline change. */
  const ids = new Map<string, number>()
  let seq = 0
  return {
    note: (list) => {
      if (list.length === 0) return
      seq++
      for (const id of list) ids.set(id, seq)
    },
    refusal: (locks) => {
      if (ids.size === 0) return null
      if (!locks || !locks.connected()) return 'Not saved — reconnect, then Save again'
      const held = [...ids.keys()].find((id) => locks.isLockedByOther(id))
      if (held === undefined) return null
      const owner = locks.lockOwner(held) ?? 'another editor'
      return `Not saved — ${owner} is editing it; Save again later`
    },
    checkpoint: () => seq,
    published: (checkpoint) => {
      for (const [id, at] of ids) if (at <= checkpoint) ids.delete(id)
    },
    clear: () => ids.clear(),
    pending: () => [...ids.keys()],
  }
}
