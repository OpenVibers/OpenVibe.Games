/**
 * The home's Play buttons breathe on the compositor (2026-11-28). Each button's own box-shadow changed every frame, and
 * six of them repainted the whole page while it sat still (idle at 4x CPU: 6.0 s of every 8 s on the main thread, 0.14 s
 * now). The bigger glow is a layer of its own whose opacity alone changes.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8')

describe('home Play buttons', () => {
  it('the button itself does not animate; its ::after glow does', () => {
    const button = /\.play-cta \{[^}]*\}/.exec(html)?.[0] ?? ''
    expect(button).not.toMatch(/animation/)
    expect(html).toMatch(/\.play-cta::after \{[^}]*animation: pulse 2\.6s ease-in-out infinite;/)
  })
  it('the pulse changes only opacity', () => {
    const frames = /@keyframes pulse \{([\s\S]*?)\n {6}\}/.exec(html)?.[1] ?? ''
    expect(frames).toMatch(/opacity/)
    expect(frames).not.toMatch(/box-shadow|transform: (?!none)|width|height/)
  })
  it('uses the soft theme shadow in light themes, not the accent glow', () => {
    expect(html).toMatch(/:root\[data-theme-mode="light"\] \.play-cta,\s*:root\[data-theme-mode="light"\] \.play-cta::after \{\s*box-shadow: var\(--shadow-lg, 0 8px 32px rgba\(0, 0, 0, 0\.12\)\);\s*\}/)
  })
})

describe('home landmarks', () => {
  it('puts the hero and game sections in main#main for the shared skip link', () => {
    const main = html.indexOf('<main id="main">')
    expect(main).toBeGreaterThan(-1)
    expect(main).toBeLessThan(html.indexOf('<header>'))
    expect(html.indexOf('</main>')).toBeGreaterThan(html.indexOf('<details class="gm-fold-block"'))
    expect(html.indexOf('</main>')).toBeLessThan(html.indexOf('<footer id="ov-footer"'))
  })
})
