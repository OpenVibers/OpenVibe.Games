import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYOUT, NARROW, capSize, layoutKey, loadLayout } from './workspace.js'

// Codex's UI note #79 (12-08): at 320 px the map editor's canvas column was zero wide, the outliner and inspector
// taking 560 px between them. A first visit on a phone opens with the side panels folded; a saved layout is kept.
describe('the workspace layout on a phone', () => {
  it('a first visit narrower than NARROW folds the outliner and the inspector, not the dock', () => {
    const l = loadLayout(null, 320)
    expect(l.collapsed).toEqual({ outliner: true, inspector: true, dock: false })
    expect(l.outliner).toBe(DEFAULT_LAYOUT.outliner)
  })
  it('a desktop first visit opens everything, as before', () => {
    expect(loadLayout(null, 1440).collapsed).toEqual({ outliner: false, inspector: false, dock: false })
    expect(loadLayout(null).collapsed).toEqual(DEFAULT_LAYOUT.collapsed)
  })
  it('a saved layout is the person\'s, whatever the width', () => {
    const saved = JSON.stringify({ ...DEFAULT_LAYOUT, collapsed: { outliner: false, inspector: true, dock: false } })
    expect(loadLayout(saved, 320).collapsed).toEqual({ outliner: false, inspector: true, dock: false })
  })
  it('a phone keeps its layout apart from a desktop\'s (UI notes #1448/#1449)', () => {
    expect(layoutKey(320)).toBe('openvibe.editor.workspace.narrow')
    expect(layoutKey(NARROW - 1)).toBe('openvibe.editor.workspace.narrow')
    expect(layoutKey(NARROW)).toBe('openvibe.editor.workspace')
    expect(layoutKey(1440)).toBe('openvibe.editor.workspace')
  })
  it('NARROW is a phone or small tablet, under the 1100 px desktop cut', () => {
    expect(NARROW).toBeGreaterThanOrEqual(700)
    expect(NARROW).toBeLessThan(1100)
  })
})

describe('a panel never takes the canvas\'s room', () => {
  it('the dock is capped at 30 % of the height (320x480: 2 px of canvas before)', () => {
    expect(capSize(200, 300)).toBe(90)
    expect(capSize(200, 900)).toBe(200)
  })
  it('a side panel at 30 % of the width', () => {
    expect(capSize(260, 320)).toBe(96)
    expect(capSize(260, 1440)).toBe(260)
  })
  it('nothing measured yet: the size as it is (applied again after layout and on resize)', () => {
    expect(capSize(260, 0)).toBe(260)
  })
})

// UI note #241 (12-09): at 320x480 the map was 16 px tall: the wrapped toolbar took three rows and the site's footer
// about 165 px. On a phone the toolbar is one sideways-scrolling row and the footer goes (229 px of map, measured).
describe('the map keeps its room on a short phone', () => {
  it('the phone toolbar scrolls sideways instead of wrapping, and the footer goes on a phone or a short window', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../editor.css', import.meta.url), 'utf8')
    const phone = css.slice(css.indexOf('@media (max-width: 700px) {'))
    expect(phone).toMatch(/\.toolbar \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;[^}]*overflow-y: hidden;/)
    expect(css).toMatch(/@media \(max-width: 700px\), \(max-height: 560px\) \{\s*#ov-footer \{\s*display: none;/)
  })

  // UI note #292, Codex 12-09: at 390 Save map, Export, Import and Settings began at x453, past the edge of the
  // scrolling row. They stay pinned at its right end on a phone, their words folded to Save and the glyphs.
  it('Save, Export, Import and Settings stay in sight at the right end of the phone toolbar', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../editor.css', import.meta.url), 'utf8')
    const phone = css.slice(css.indexOf('@media (max-width: 700px) {'))
    expect(phone).toMatch(/\.toolbar-right \{[^}]*position: sticky;[^}]*right: -8px;[^}]*background: var\(--panel-bg\);/)
    expect(phone).toMatch(/\.toolbar-right \.tb-word \{\s*display: none;/)
    expect(css).toMatch(/@media \(min-width: 701px\) \{\s*\.toolbar-right \.tb-short \{\s*display: none;/)
    const shell = readFileSync(new URL('./editorShell.ts', import.meta.url), 'utf8')
    expect(shell).toMatch(/export function setSaveLabel\(btn: HTMLElement, dirty: boolean\)/)
  })
})
