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

const hex = (v: string | undefined): [number, number, number] | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v ?? '').trim())
  const body = m?.[1]
  if (!body) return null
  const h = body.length === 3 ? body.split('').map((c) => c + c).join('') : body
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
const channel = (c: number): number => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
const lum = (rgb: [number, number, number]): number => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
const ratio = (a: [number, number, number], b: [number, number, number]): number => {
  const la = lum(a), lb = lum(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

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

// The home's Play now buttons (12-13, UI note #946: white on Abyss's silver gradient, 2.4:1 to 3.9:1) wear the same pair.
const home = readFileSync(join(__dirname, '..', '..', 'index.html'), 'utf8')
const cta = /\n      \.play-cta \{[^}]*\}/.exec(home)?.[0] ?? ''
const ctaGradient = /@supports \(color: oklch\(from red l c h\)\) \{\s*\.play-cta \{[^}]*\}/.exec(home)?.[0] ?? ''

describe('Play now buttons', () => {
  it('wear the strong accent and its ink, never a fixed white', () => {
    expect(cta).toMatch(/color: var\(--on-accent-strong, var\(--on-accent, #fff\)\);/)
    expect(cta).toMatch(/background: var\(--accent-strong, var\(--accent\)\);/)
    expect(cta).not.toMatch(/color: #fff;/)
  })
  it('keep a gradient whose far end moves away from the ink', () => {
    expect(ctaGradient).toMatch(/linear-gradient\(120deg, var\(--accent-strong, var\(--accent\)\), color-mix\(in oklab, var\(--accent-strong, var\(--accent\)\) 78%, oklch\(from var\(--on-accent-strong, var\(--on-accent, #fff\)\) calc\(1 - l\) 0 h\)\)\)/)
  })
})
