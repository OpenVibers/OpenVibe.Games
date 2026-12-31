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
 */
import type { EditorConnection } from './editorConnection.js'

/** The little of the connection this reads; a fake in tests. */
export type LockTable = Pick<EditorConnection, 'connected' | 'isLockedByOther' | 'lockOwner'>

export interface OfflineEdits {
  /** Remember ids changed while nobody could arbitrate. */
  note(ids: readonly string[]): void
  /** Why the save may not go out yet, or null when it may. */
  refusal(locks: LockTable): string | null
  /** The document was replaced: nothing local is left to protect. */
  clear(): void
}

export function createOfflineEdits(): OfflineEdits {
  const ids = new Set<string>()
  return {
    note: (list) => {
      for (const id of list) ids.add(id)
    },
    refusal: (locks) => {
      if (ids.size === 0) return null
      if (!locks.connected()) return 'Not saved — reconnect, then Save again'
      const held = [...ids].find((id) => locks.isLockedByOther(id))
      if (held === undefined) return null
      const owner = locks.lockOwner(held) ?? 'another editor'
      return `Not saved — ${owner} is editing it; Save again later`
    },
    clear: () => ids.clear(),
  }
}
