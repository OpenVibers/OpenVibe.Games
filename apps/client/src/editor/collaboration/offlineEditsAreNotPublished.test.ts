// @vitest-environment jsdom
/**
 * An edit made while the collaboration socket was down is not published over
 * the colleague who holds that object's lock.
 *
 * The editor may edit while disconnected (that is by design), but the map is
 * saved as one whole document over HTTP and locks never gate that save. These
 * tests drive the editor's REAL wiring — the lock gate the editor runs
 * (`lockGate.ts`), a real document and history, the real save controller —
 * with a fake socket and a fake server: nothing may reach the server while
 * its lock table still shows another editor holding an object changed while
 * nobody could arbitrate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyMapV2 } from '@openvibe/content'
import { EditorDocument } from '../document/editorDocument.js'
import { CommandHistory } from '../history/commandHistory.js'
import { addObject, setProperties } from '../history/commands.js'
import type { PaintSurfaceRegistry } from '../materials/paintSurfaceRegistry.js'
import { createSaveController } from '../net/saveController.js'
import { mapEndpoints } from '../net/mapEndpoints.js'
import { createLockGate, type GateConnection } from './lockGate.js'

const box = (id: string): never =>
  ({
    id,
    shape: { type: 'box', size: [1, 1, 1] },
    pos: [0, 0, 0],
    yaw: 0,
    color: '#ffffff',
  }) as never

/** The collaboration socket and the server's lock table, as the connection reports them. */
function fakeSocket() {
  const others = new Map<string, string>()
  const mine = new Set<string>()
  let up = true
  const connection: GateConnection = {
    connected: () => up,
    isLockedByOther: (id) => up && others.has(id),
    lockOwner: (id) => others.get(id) ?? null,
    ownsAll: (ids) => up && ids.every((id) => mine.has(id)),
    acquire: (ids, then) => {
      if (ids.some((id) => others.has(id))) return false
      for (const id of ids) mine.add(id)
      then?.()
      return true
    },
  }
  return {
    connection,
    down: () => {
      up = false
      mine.clear()
    },
    up: () => {
      up = true
    },
    /** A colleague is granted the lock (selecting an object takes it). */
    grant: (id: string, who: string) => {
      mine.delete(id)
      others.set(id, who)
    },
    letGo: (id: string) => others.delete(id),
  }
}

type Surfaces = PaintSurfaceRegistry

function editor(opts: { surfaces?: Surfaces; onSave?: () => void } = {}) {
  const map = emptyMapV2()
  const doc = new EditorDocument(map)
  doc.add('static', box('crate'))
  doc.add('static', box('barrel'))
  const history = new CommandHistory<EditorDocument>(doc)
  const socket = fakeSocket()
  const messages: string[] = []
  const lockGate = createLockGate({
    doc,
    history,
    connection: () => socket.connection,
    setMessage: (m) => messages.push(m),
  })
  let revision = 1
  const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url === '/api/map' && init?.method === 'POST') {
      opts.onSave?.()
      revision++
      return new Response(JSON.stringify({ ok: true, live: true, revision: `r${revision}` }), {
        status: 200,
        headers: { etag: `"r${revision}"` },
      })
    }
    return new Response(JSON.stringify({ url: '/assets/mask.png' }), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const saveController = createSaveController({
    doc,
    history,
    bootRevision: 'r1',
    onAdopt: (m) => {
      lockGate.offlineEdits.clear()
      doc.replaceFromRemote(m)
      history.rebase()
    },
    paintSurfaces: opts.surfaces ?? ({ dirtySurfaces: () => [] } as unknown as Surfaces),
    setMessage: (m) => messages.push(m),
    endpoints: mapEndpoints('', 'http://editor.test'),
    gate: lockGate.saveGate,
  })
  /** What a gizmo, the Inspector or a menu item does: through the gate. */
  const edit = (id: string, color: string): boolean =>
    lockGate.withLock([id], () => {
      const cmd = setProperties(doc, id, { color })
      if (cmd) history.apply(cmd)
    })
  const savesSent = (): unknown[] =>
    fetchMock.mock.calls.filter(([url, init]) => url === '/api/map' && init?.method === 'POST')
  const colorOf = (id: string): unknown => (doc.get(id) as unknown as { color: string }).color
  return { doc, history, socket, lockGate, saveController, messages, edit, savesSent, colorOf }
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
    const e = editor()
    e.socket.down()
    expect(e.edit('crate', '#ff0000')).toBe(true)
    e.socket.up()
    e.socket.grant('crate', 'Ada')

    await e.saveController.save()

    expect(e.savesSent()).toEqual([])
    expect(e.messages.at(-1)).toContain('Ada')
    // Nothing local was marked saved: the ● unsaved dot (isDirty) stays on
    // and the work is still the editor's.
    expect(e.saveController.isDirty()).toBe(true)
    expect(e.colorOf('crate')).toBe('#ff0000')
  })

  it('is not sent while the socket is down, whoever holds what', async () => {
    const e = editor()
    e.socket.down()
    e.edit('crate', '#ff0000')

    await e.saveController.save()

    expect(e.savesSent()).toEqual([])
    expect(e.messages.at(-1)).toContain('Not saved')
  })

  it('goes out once the server shows nobody holding it', async () => {
    const e = editor()
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()

    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
  })

  it('goes out once the colleague has let it go', async () => {
    const e = editor()
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()
    e.socket.grant('crate', 'Ada')
    await e.saveController.save()
    expect(e.savesSent()).toEqual([])

    e.socket.letGo('crate')
    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
  })

  it("is forgotten when the server's document replaces the local one", async () => {
    const e = editor()
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()
    e.socket.grant('crate', 'Ada')
    await e.saveController.save()
    expect(e.savesSent()).toEqual([])

    e.lockGate.offlineEdits.clear()
    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
  })

  it('never blocks a save when nothing was changed offline', async () => {
    const e = editor()
    e.socket.grant('crate', 'Ada')

    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
  })
})

describe('once a save carrying it was stored', () => {
  it('no longer blocks later saves when a colleague selects that object', async () => {
    // Review finding 2: a successful save never forgot the ids, so Ada
    // selecting the crate afterwards refused every later save until reload.
    const e = editor()
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()
    await e.saveController.save()
    expect(e.savesSent()).toHaveLength(1)
    expect(e.lockGate.offlineEdits.pending()).toEqual([])

    e.socket.grant('crate', 'Ada')
    // Connected: the barrel's lock is asked for and granted, then the edit runs.
    e.edit('barrel', '#00ff00')
    expect(e.colorOf('barrel')).toBe('#00ff00')
    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(2)
    expect(e.saveController.isDirty()).toBe(false)
  })

  it('still protects a change made offline after that save was serialised', async () => {
    let e: ReturnType<typeof editor> | null = null
    let first = true
    e = editor({
      onSave: () => {
        if (!first) return
        first = false
        // While the first save is on the wire the socket drops and the crate
        // is changed again: that change is not in what the server stores.
        e!.socket.down()
        e!.edit('crate', '#0000ff')
      },
    })
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()
    await e.saveController.save()
    expect(e.savesSent()).toHaveLength(1)

    e.socket.up()
    e.socket.grant('crate', 'Ada')
    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
    expect(e.messages.at(-1)).toContain('Ada')
  })
})

describe('a change that does not pass through withLock', () => {
  it('is remembered when an offline undo changes the object', async () => {
    // Review finding 3: undo/redo skipped withLock, so an offline undo was
    // published over the colleague holding the object.
    const e = editor()
    e.edit('crate', '#ff0000')
    await e.saveController.save()
    expect(e.savesSent()).toHaveLength(1)

    e.socket.down()
    expect(e.lockGate.undo()).toBe(true)
    expect(e.colorOf('crate')).toBe('#ffffff')
    e.socket.up()
    e.socket.grant('crate', 'Ada')
    await e.saveController.save()

    expect(e.savesSent()).toHaveLength(1)
    expect(e.messages.at(-1)).toContain('Ada')
  })

  it('is remembered when the document is changed directly offline (the spawn move)', async () => {
    const e = editor()
    e.socket.down()
    e.history.apply(addObject('static', box('fresh')))
    const cmd = setProperties(e.doc, 'crate', { color: '#123456' }, 'move spawn')
    e.history.apply(cmd!)
    e.socket.up()
    e.socket.grant('crate', 'Ada')

    await e.saveController.save()

    expect(e.savesSent()).toEqual([])
  })

  it('is taken back when a connected undo touches what a colleague holds', async () => {
    const e = editor()
    e.edit('crate', '#ff0000')
    e.socket.grant('crate', 'Ada')
    const before = e.history.state()

    expect(e.lockGate.undo()).toBe(false)

    expect(e.colorOf('crate')).toBe('#ff0000')
    expect(e.history.state()).toEqual(before)
    expect(e.messages.at(-1)).toContain('Ada')
    e.socket.letGo('crate')
    expect(e.lockGate.undo()).toBe(true)
    expect(e.colorOf('crate')).toBe('#ffffff')
    expect(e.lockGate.redo()).toBe(true)
    e.socket.grant('crate', 'Ada')
    expect(e.lockGate.undo()).toBe(false)
    expect(e.colorOf('crate')).toBe('#ff0000')
  })

  it('a connected redo is taken back the same way', () => {
    const e = editor()
    e.edit('crate', '#ff0000')
    e.lockGate.undo()
    e.socket.grant('crate', 'Ada')

    expect(e.lockGate.redo()).toBe(false)

    expect(e.colorOf('crate')).toBe('#ffffff')
    expect(e.history.redoDepth).toBe(1)
  })
})

describe('a lock granted while the masks upload', () => {
  it('stops the save before it is sent', async () => {
    // Review finding 4: the refusal was asked once, before the mask uploads,
    // and a lock granted to a colleague during them was published over.
    let e: ReturnType<typeof editor> | null = null
    const surfaces = {
      dirtySurfaces: () => [
        {
          ownerId: 'crate',
          surfaceId: 'top',
          mask: {
            toBlob: async () => {
              e!.socket.grant('crate', 'Ada')
              return null
            },
          },
        },
      ],
    } as unknown as Surfaces
    e = editor({ surfaces })
    e.socket.down()
    e.edit('crate', '#ff0000')
    e.socket.up()

    await e.saveController.save()

    expect(e.savesSent()).toEqual([])
    expect(e.messages.at(-1)).toContain('Ada')
  })
})
