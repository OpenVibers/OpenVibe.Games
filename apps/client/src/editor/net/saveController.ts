/**
 * Everything between the document and the server: save, revision conflicts,
 * remote adoption, drafts and asset uploads.
 *
 * Kept out of the composition root because it is the one part with real
 * sequencing — upload masks, then serialise, then If-Match, then interpret
 * the status — and because "did this overwrite someone else's work?" is
 * worth being able to read in one place.
 */
import {
  canonicalizeMapFile,
  describeDiff,
  diffMapFileV2,
  emptyMapV2,
  parseMapFile,
  type MapFileV2,
} from '@openvibe/content'
import type { EditorDocument } from '../document/editorDocument.js'
import type { CommandHistory } from '../history/commandHistory.js'
import type { PaintSurfaceRegistry } from '../materials/paintSurfaceRegistry.js'
import { surfaceDataFor, writeSurfaceData } from '../materials/paintController.js'
import { DraftStore, indexedDbDraftStorage } from '../recovery/draftStore.js'
import { editorToken } from './editorToken.js'
import { fetchMap, mapEndpoints, type MapEndpoints } from './mapEndpoints.js'

export interface SaveControllerOptions {
  doc: EditorDocument
  history: CommandHistory<EditorDocument>
  bootRevision: string
  /** Adopt a whole remote/imported/restored document. */
  onAdopt: (map: MapFileV2) => void
  /** Every live painted surface, keyed by (object, surface). */
  paintSurfaces: PaintSurfaceRegistry
  setMessage: (m: string) => void
  /** Where the map is read and saved (default: the place's own map). */
  endpoints?: MapEndpoints
  /** Asked before a save publishes, and told once one is stored. */
  gate?: SaveGate
}

/**
 * What the save asks before it publishes the whole document (the lock gate's
 * record of what nobody could arbitrate), and tells once a save is stored.
 */
export interface SaveGate {
  /**
   * Why this save may not go out yet, or null when it may. A reason means
   * nothing is sent and nothing local is marked saved.
   */
  refusal: () => string | null
  /** A mark for what the document serialised now contains. */
  checkpoint: () => number
  /** The save serialised at `checkpoint` was stored. */
  published: (checkpoint: number) => void
}

export interface SaveController {
  save: () => Promise<void>
  maskUploadCount: () => number
  pollRemote: () => Promise<void>
  isDirty: () => boolean
  revision: () => string
  serialize: () => MapFileV2
  exportMap: () => void
  importMap: (file: File) => Promise<void>
  conflict: () => { open: boolean; summary: string[] }
  resolveConflict: (choice: 'theirs' | 'mine' | 'export') => void
  restoreDraftIfAny: () => Promise<void>
  onChange: (fn: () => void) => void
}

/**
 * What the editor says when the server refuses a map (422): the first issues of an invalid map, or, for a refusal that
 * lists none (a published world whose players would start in the water), the server's own words on what to do.
 */
export function rejectedMapMessage(body: unknown): string {
  const j = (body && typeof body === 'object' ? body : {}) as { issues?: unknown; detail?: unknown }
  const issues = Array.isArray(j.issues) ? j.issues.map(String) : []
  if (!issues.length && typeof j.detail === 'string' && j.detail) return `⛔ ${j.detail}`
  return `⛔ map rejected: ${(issues.length ? issues : ['invalid']).slice(0, 2).join('; ')}`
}

export function createSaveController(opts: SaveControllerOptions): SaveController {
  const { doc, history, setMessage } = opts
  const endpoints = opts.endpoints ?? mapEndpoints('', location.origin)
  const who = endpoints.worldId ? 'you saved in another tab' : 'another admin saved'
  let baseRevision = opts.bootRevision
  let remoteDoc: MapFileV2 = doc.serialize()
  let nonHistoryDirt = false
  let conflictSummary: string[] = []
  let conflictOpen = false
  const listeners = new Set<() => void>()
  const notify = (): void => listeners.forEach((f) => f())

  const drafts = new DraftStore({
    storage: indexedDbDraftStorage(),
    mapKey: endpoints.draftKey,
  })

  const isDirty = (): boolean => nonHistoryDirt || history.isDirty()

  // The document owns model/texture metadata like everything else on the
  // wire, so serializing is just serializing. This used to overwrite
  // `models` and `textures` from two arrays held outside the document —
  // the last place two authorities described the same map.
  const serialize = (): MapFileV2 => doc.serialize()

  const tokenOf = editorToken

  /**
   * Masks stay canvases while editing and become content-addressed assets on
   * save — but only the ones that actually CHANGED.
   *
   * Uploading every mask each time and letting the server deduplicate still
   * costs a PNG encode and a round trip per painted surface, so a map with
   * thirty painted faces paid thirty of each to save a moved box. The
   * registry knows which masks a stroke has touched since their persisted
   * reference was written; the rest are skipped entirely.
   */
  let maskUploads = 0
  const uploadDirtyMasks = async (): Promise<void> => {
    const assets = endpoints.assets
    if (!assets) return
    for (const surface of opts.paintSurfaces.dirtySurfaces()) {
      const blob = await surface.mask.toBlob()
      if (!blob) continue
      try {
        const resp = await fetch(assets, {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenOf()}` },
          body: blob,
        })
        if (!resp.ok) continue
        maskUploads++
        const asset = (await resp.json()) as { url: string }
        const data = surfaceDataFor(doc, surface.ownerId, surface.surfaceId)
        writeSurfaceData(doc, surface.ownerId, surface.surfaceId, {
          ...data,
          paint: { ...(data.paint ?? { layers: [] }), mask: asset.url },
        })
        opts.paintSurfaces.markPersisted(surface.ownerId, surface.surfaceId, asset.url)
      } catch {
        // Offline: keep whatever the mask already had rather than losing it.
      }
    }
  }

  const save = async (): Promise<void> => {
    const gate = opts.gate
    const refusal = gate?.refusal() ?? null
    if (refusal) {
      setMessage(refusal)
      return
    }
    const token = tokenOf()
    setMessage('saving…')
    await uploadDirtyMasks()
    // The masks took round trips, and a colleague may have been granted a
    // lock (or the socket dropped) meanwhile: ask again, with nothing awaited
    // between this answer and the send.
    const late = gate?.refusal() ?? null
    if (late) {
      setMessage(late)
      return
    }
    const checkpoint = gate?.checkpoint()
    const file = serialize()
    let resp: Response
    try {
      resp = await fetch(endpoints.save, {
        method: endpoints.saveMethod,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          // The revision we last loaded: the server 409s a stale save rather
          // than letting it overwrite another admin's work.
          ...(baseRevision ? { 'if-match': baseRevision } : {}),
        },
        body: JSON.stringify(file),
      })
    } catch {
      setMessage('⛔ server unreachable — your work is kept locally')
      return
    }
    const served = resp.headers.get('etag')?.replace(/"/g, '')
    if (served) baseRevision = served
    if (resp.ok) {
      // What this save carried is published; a change made after it was
      // serialised is not, and stays with the gate.
      if (checkpoint !== undefined) gate?.published(checkpoint)
      history.markSaved()
      nonHistoryDirt = false
      remoteDoc = file
      void drafts.markSaved()
      setMessage(endpoints.worldId ? '✅ saved — live in your world' : '✅ saved — live in game')
      notify()
      return
    }
    if (resp.status === 409) {
      await openConflict()
      setMessage(`⚠ ${who} first — your revision is stale`)
      return
    }
    if (resp.status === 422) {
      setMessage(rejectedMapMessage(await resp.json().catch(() => null)))
      return
    }
    setMessage(
      resp.status === 403 || resp.status === 401
        ? endpoints.worldId
          ? "⛔ sign in as the world's owner to save"
          : '⛔ not authorized (admin token/key required)'
        : resp.status === 413
          ? '⛔ map too large'
          : `save failed (${resp.status})`,
    )
  }

  /**
   * A remote save landed. When the local copy is CLEAN the document is
   * adopted; when it is dirty nothing is touched and the conflict panel
   * opens — silently replacing unsaved work is never acceptable.
   */
  const pollRemote = async (): Promise<void> => {
    try {
      const resp = await fetchMap(endpoints)
      const served = resp.headers.get('etag')?.replace(/"/g, '')
      if (served && served === baseRevision) return
      const parsed = parseMapFile(await resp.json())
      if (!parsed.ok) return
      if (diffMapFileV2(remoteDoc, parsed.map).empty) return
      if (isDirty()) {
        remoteDoc = parsed.map
        await openConflict()
        setMessage(`⚠ ${who} while you have unsaved changes`)
        return
      }
      remoteDoc = parsed.map
      if (served) baseRevision = served
      opts.onAdopt(parsed.map)
      // NOT a merge: the local copy was clean, so it was REPLACED by the
      // remote one. Calling that "merged" would tell the user their edits
      // were combined with someone else's, which nothing here does.
      setMessage(
        endpoints.worldId ? '🔄 loaded the newer saved map' : "🔄 loaded another admin's saved map",
      )
      notify()
    } catch {
      // Offline poll; the next one will pick it up.
    }
  }

  const openConflict = async (): Promise<void> => {
    conflictOpen = true
    try {
      const resp = await fetchMap(endpoints)
      const parsed = parseMapFile(await resp.json())
      conflictSummary = parsed.ok
        ? describeDiff(diffMapFileV2(serialize(), parsed.map))
        : ['Could not read the remote map to compare.']
    } catch {
      conflictSummary = ['Could not fetch the remote map to compare.']
    }
    notify()
  }

  const download = (map: MapFileV2, name: string): void => {
    const blob = new Blob([JSON.stringify(map, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }

  const noteDraft = (): void => {
    if (isDirty()) drafts.noteChange(serialize(), baseRevision)
  }
  // Drafts follow BOTH the document and the history.
  //
  // A gesture mutates the document first and records its command on release,
  // so at document-change time the history is not yet dirty — watching only
  // the document meant a drag was never drafted at all.
  doc.subscribe(() => {
    noteDraft()
    notify()
  })
  history.onChange(() => {
    noteDraft()
    notify()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void drafts.flush()
  })
  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) e.preventDefault()
  })
  setInterval(() => void pollRemote(), 6000)

  return {
    save,
    /** How many mask uploads this session has performed (tests). */
    maskUploadCount: () => maskUploads,
    pollRemote,
    isDirty,
    revision: () => baseRevision,
    serialize,
    exportMap: () => download(serialize(), `openvibegames-map-${Date.now()}.json`),
    importMap: async (file) => {
      let raw: unknown
      try {
        raw = JSON.parse(await file.text())
      } catch {
        setMessage('⛔ that file is not JSON')
        return
      }
      // The document is validated BEFORE anything local is replaced.
      const parsed = parseMapFile(raw)
      if (!parsed.ok) {
        setMessage(`⛔ import rejected: ${parsed.issues.slice(0, 3).join('; ')}`)
        return
      }
      if (isDirty() && !confirm('Replace your unsaved work with the imported map?')) return
      opts.onAdopt(parsed.map)
      nonHistoryDirt = true
      setMessage('📥 imported — Save to publish')
      notify()
    },
    conflict: () => ({ open: conflictOpen, summary: conflictSummary }),
    resolveConflict: (choice) => {
      if (choice === 'export') {
        download(serialize(), `openvibegames-map-local-${Date.now()}.json`)
        return
      }
      conflictOpen = false
      if (choice === 'mine') {
        setMessage('keeping your version — Save stays refused until you reload')
        notify()
        return
      }
      nonHistoryDirt = false
      history.markSaved()
      remoteDoc = emptyMapV2()
      void drafts.discard()
      void pollRemote()
      notify()
    },
    restoreDraftIfAny: async () => {
      const draft = await drafts.pendingDraft(baseRevision)
      if (draft) {
        const age = Math.max(1, Math.round((Date.now() - draft.savedAt) / 60_000))
        if (
          confirm(
            `Unsaved local work found from ~${age} minute(s) ago.\n\n` +
              'OK: restore it (it is NOT published until you Save).\n' +
              'Cancel: discard it and keep the server version.',
          )
        ) {
          opts.onAdopt(draft.map)
          nonHistoryDirt = true
          setMessage('↩ restored your unsaved draft — Save to publish it')
          notify()
          return
        }
        await drafts.discard()
        return
      }
      const stale = await drafts.staleDraft(baseRevision)
      if (
        stale &&
        confirm(
          'An unsaved draft exists, but the map has been saved by someone else since.\n\n' +
            'OK: download the draft so nothing is lost.\nCancel: discard it.',
        )
      ) {
        download(stale.map, `openvibegames-map-draft-${stale.savedAt}.json`)
      }
      await drafts.discard()
    },
    onChange: (fn) => listeners.add(fn),
  }
}

export { canonicalizeMapFile }
