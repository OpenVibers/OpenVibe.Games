import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js'
import type { Scene } from '@babylonjs/core/scene.js'
import { EDITOR_CAMERA_HZ, EDITOR_HEARTBEAT_MS } from '@openvibe/protocol'
import { createEditorConnection } from './editorConnection.js'

/**
 * The server closes an editor socket (4001 hello_first) that sends anything
 * but `hello` before it has authorized it, and the editor only reconnects four
 * seconds later. Authorization waits on an HTTP call to Network, so it can
 * easily take longer than the first camera tick. These tests hold the client
 * to "hello, then nothing until the welcome".
 */
class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static all: FakeSocket[] = []

  readyState = FakeSocket.CONNECTING
  readonly sent: { t: string; [k: string]: unknown }[] = []
  private readonly listeners = new Map<string, ((e: { data?: unknown }) => void)[]>()

  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }

  addEventListener(type: string, fn: (e: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }

  send(raw: string): void {
    if (this.readyState !== FakeSocket.OPEN) throw new Error('send on a socket that is not open')
    this.sent.push(JSON.parse(raw) as { t: string })
  }

  close(): void {
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    this.emit('close')
  }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.emit('open')
  }

  receive(msg: unknown): void {
    this.emit('message', { data: JSON.stringify(msg) })
  }

  private emit(type: string, e: { data?: unknown } = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(e)
  }
}

function setup() {
  const camera = { position: { x: 0, y: 2, z: 0 }, rotation: { x: 0, y: 0 } }
  const onReady = vi.fn()
  const connection = createEditorConnection({
    scene: {} as Scene,
    peersEl: {} as HTMLElement,
    camera: camera as unknown as FreeCamera,
    keyOf: () => 'token',
    nameOf: () => 'Ada',
    onRemoteSaved: () => undefined,
    onChange: () => undefined,
    onLockLost: () => undefined,
    onLockDenied: () => undefined,
    onReady,
  })
  connection.connect()
  return { connection, camera, onReady, socket: FakeSocket.all.at(-1)! }
}

const kinds = (s: FakeSocket): string[] => s.sent.map((m) => m.t)

beforeEach(() => {
  FakeSocket.all = []
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'editor.test' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('editor connection: nothing overtakes the hello', () => {
  it('sends only hello while the server is still authorizing, and is not connected yet', () => {
    const { connection, camera, socket } = setup()
    socket.open()
    // The camera moves and the timers run well past their first ticks...
    camera.position.x = 5
    vi.advanceTimersByTime(EDITOR_HEARTBEAT_MS + 1000)
    // ...and the editor selects something and asks for its lock.
    connection.sendSelection(['s1'])
    expect(connection.acquire(['s1'])).toBe(false)

    expect(kinds(socket)).toEqual(['hello'])
    expect(socket.sent[0]).toMatchObject({ auth: 'token', name: 'Ada' })
    // Edits gate on this: an unwelcomed socket has nobody to arbitrate yet.
    expect(connection.connected()).toBe(false)
  })

  it('after the welcome it is connected, says it is ready, and the traffic flows', () => {
    const { connection, camera, onReady, socket } = setup()
    socket.open()
    socket.receive({ t: 'welcome', peerId: 7, color: '#ff8800' })

    expect(connection.connected()).toBe(true)
    expect(connection.myPeerId()).toBe(7)
    expect(onReady).toHaveBeenCalledTimes(1)

    camera.position.x = 5
    vi.advanceTimersByTime(1000 / EDITOR_CAMERA_HZ + 1)
    connection.sendSelection(['s1'])
    connection.acquire(['s1'])
    expect(kinds(socket)).toEqual(['hello', 'camera', 'selection', 'lockRequest'])

    socket.receive({ t: 'lockResult', granted: true, ids: ['s1'] })
    expect(connection.ownsAll(['s1'])).toBe(true)
  })

  it('a reconnect starts over: hello only until its own welcome, then ready again', () => {
    const { connection, camera, onReady, socket } = setup()
    socket.open()
    socket.receive({ t: 'welcome', peerId: 7, color: '#ff8800' })
    socket.receive({ t: 'lockResult', granted: true, ids: ['s1'] })

    socket.close()
    expect(connection.connected()).toBe(false)
    expect(connection.ownsAll(['s1'])).toBe(false)

    vi.advanceTimersByTime(4000)
    const again = FakeSocket.all.at(-1)!
    expect(again).not.toBe(socket)
    again.open()
    camera.position.x = 9
    vi.advanceTimersByTime(EDITOR_HEARTBEAT_MS + 1000)
    connection.acquire(['s1'])
    expect(kinds(again)).toEqual(['hello'])

    again.receive({ t: 'welcome', peerId: 8, color: '#00ff88' })
    expect(connection.connected()).toBe(true)
    expect(onReady).toHaveBeenCalledTimes(2)
  })
})
