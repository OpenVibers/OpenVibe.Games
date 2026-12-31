// @vitest-environment jsdom
/**
 * An edit made while the collaboration socket was down is not published over
 * the colleague who holds that object's lock.
 *
 * The editor may edit while disconnected (that is by design), but the map is
 * saved as one whole document over HTTP and locks never gate that save. These
 * tests drive the REAL save controller with a fake server: nothing may reach
 * it while the server's lock table still shows another editor holding an
 * object the disconnected editor changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyMapV2 } from '@openvibe/content'
import { EditorDocument } from '../document/editorDocument.js'
import { CommandHistory } from '../history/commandHistory.js'
import type { PaintSurfaceRegistry } from '../materials/paintSurfaceRegistry.js'
import { createSaveController } from '../net/saveController.js'
import { mapEndpoints } from '../net/mapEndpoints.js'
import { createOfflineEdits, type LockTable } from './offlineEdits.js'

/** The server's lock table, as the connection reports it. */
function lockTable(owners: Record<string, string>, connected = true): LockTable {
  return {
    connected: () => connected,
    isLockedByOther: (id) => id in owners,
    lockOwner: (id) => owners[id] ?? null,
  }
}

function editor(locks: LockTable) {
  const doc = new EditorDocument(emptyMapV2())
  const history = new CommandHistory<EditorDocument>(doc)
  const offlineEdits = createOfflineEdits()
  const messages: string[] = []
  const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    void url
    void init
    return new Response(JSON.stringify({ ok: true, live: true, revision: 'r2' }), {
      status: 200,
      headers: { etag: '"r2"' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  const saveController = createSaveController({
    doc,
    history,
    bootRevision: 'r1',
    onAdopt: () => offlineEdits.clear(),
    paintSurfaces: { dirtySurfaces: () => [] } as unknown as PaintSurfaceRegistry,
    setMessage: (m) => messages.push(m),
    endpoints: mapEndpoints('', 'http://editor.test'),
    saveRefusal: () => offlineEdits.refusal(locks),
  })
  /** What the lock gate does for a mutation made while the socket was down. */
  const editWhileOffline = (ids: string[]): void => offlineEdits.note(ids)
  const savesSent = (): unknown[] =>
    fetchMock.mock.calls.filter(([url, init]) => url === '/api/map' && init?.method === 'POST')
  return { saveController, offlineEdits, messages, editWhileOffline, savesSent }
}

beforeEach(() => {
  // The controller polls for remote saves every six seconds; never let that fire here.
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('an edit made while nobody could arbitrate', () => {
  it('is not sent while a colleague holds the object it changed', async () => {
    const { saveController, messages, editWhileOffline, savesSent } = editor(
      lockTable({ crate: 'Ada' }),
    )
    editWhileOffline(['crate'])

    await saveController.save()

    expect(savesSent()).toEqual([])
    expect(messages.at(-1)).toContain('Ada')
    // Nothing local was marked saved: the work is still the editor's.
    expect(saveController.isDirty()).toBe(false)
  })

  it('is not sent while the socket is down, whoever holds what', async () => {
    const { saveController, messages, editWhileOffline, savesSent } = editor(lockTable({}, false))
    editWhileOffline(['crate'])

    await saveController.save()

    expect(savesSent()).toEqual([])
    expect(messages.at(-1)).toContain('Not saved')
  })

  it('goes out once the server shows nobody holding it', async () => {
    const { saveController, editWhileOffline, savesSent } = editor(lockTable({}))
    editWhileOffline(['crate'])

    await saveController.save()

    expect(savesSent()).toHaveLength(1)
  })

  it('goes out once the colleague has let it go', async () => {
    const { saveController, editWhileOffline, savesSent } = editor(lockTable({ crate: 'Ada' }))
    editWhileOffline(['crate'])
    await saveController.save()
    expect(savesSent()).toEqual([])

    const released = editor(lockTable({}))
    released.editWhileOffline(['crate'])
    await released.saveController.save()

    expect(released.savesSent()).toHaveLength(1)
  })

  it("is forgotten when the server's document replaces the local one", async () => {
    const { saveController, offlineEdits, editWhileOffline, savesSent } = editor(
      lockTable({ crate: 'Ada' }),
    )
    editWhileOffline(['crate'])
    await saveController.save()
    expect(savesSent()).toEqual([])

    offlineEdits.clear()
    await saveController.save()

    expect(savesSent()).toHaveLength(1)
  })

  it('never blocks a save when nothing was changed offline', async () => {
    const { saveController, savesSent } = editor(lockTable({ crate: 'Ada' }))

    await saveController.save()

    expect(savesSent()).toHaveLength(1)
  })
})
