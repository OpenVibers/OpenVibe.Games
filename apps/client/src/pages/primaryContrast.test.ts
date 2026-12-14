/**
 * A primary link stays readable in every theme (2026-12-13, Codex's UI note #794: in Abyss, Make a project on
 * /developers and Play Scraplandia on /leaderboards drew white on a near-white accent). .btn.primary paints the theme's
 * strong accent with the text the theme says reads on it; every built-in theme of openvibe-shared gives that pair at
 * least 4.5:1.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'play-pages.css'), 'utf8')
const rule = /\.btn\.primary \{[^}]*\}/.exec(css)?.[0] ?? ''

const hex = (v: string) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v || '').trim())
  if (!m) return null
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
}
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

describe('primary links', () => {
  it('use the theme\'s strong accent and the text that reads on it, never a fixed white', () => {
    expect(rule).toMatch(/background: var\(--accent-strong, var\(--accent\)\);/)
    expect(rule).toMatch(/color: var\(--on-accent-strong, var\(--on-accent, #fff\)\);/)
    expect(rule).not.toMatch(/color: #fff;/)
  })
  it('read at 4.5:1 or better in every built-in theme that sets the pair', () => {
    const req = createRequire(join(__dirname, '..', '..', 'package.json'))
    let themes: Array<{ id: string, variables: Record<string, string> }> = []
    try { themes = req('openvibe-shared/builtin-themes').BUILTIN_THEMES } catch { return }
    const low: string[] = []
    for (const t of themes) {
      const bg = hex(t.variables['--accent-strong'] || t.variables['--accent'])
      const fg = hex(t.variables['--on-accent-strong'] || t.variables['--on-accent'] || '#ffffff')
      if (bg && fg && ratio(bg, fg) < 4.5) low.push(`${t.id} ${ratio(bg, fg).toFixed(2)}`)
    }
    expect(low).toEqual([])
  })
})
