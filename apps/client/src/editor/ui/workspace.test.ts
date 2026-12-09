import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYOUT, NARROW, loadLayout } from './workspace.js'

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
  it('NARROW is a phone or small tablet, under the 1100 px desktop cut', () => {
    expect(NARROW).toBeGreaterThanOrEqual(700)
    expect(NARROW).toBeLessThan(1100)
  })
})
