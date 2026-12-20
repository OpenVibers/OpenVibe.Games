/**
 * Searched titles (M6-1): the public pages carry the words people type into a search engine —
 * "game achievements", "leaderboards top players", "play free online" — in their <title>, the
 * casual game pages say the same, and the home JSON-LD games carry a truthful feature list.
 * Descriptions are pinned separately by pageMeta.test.ts (120–160 chars) and are not touched here.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { casualHead } from '../../../server/src/casual/page.js'
import { homeJsonLd } from '../../../server/src/net/discovery.js'

const client = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url))
const titleOf = (page: string) => /<title>([^<]*)<\/title>/.exec(readFileSync(client(page), 'utf8'))?.[1] ?? ''

describe('searched page titles', () => {
  it.each([
    ['achievements.html', 'Game Achievements & Trophies'],
    ['leaderboards.html', 'Game Leaderboards & Top Players'],
    ['worlds.html', 'Play Creator-Made 3D Worlds'],
    ['play.html', 'Play Free in Your Browser'],
  ])('%s title says what people search for', (page, phrase) => {
    expect(titleOf(page)).toContain(phrase)
    expect(titleOf(page).length).toBeLessThanOrEqual(60)
  })

  it('developers.html og:title mirrors its title', () => {
    const doc = readFileSync(client('developers.html'), 'utf8')
    const og = /<meta property="og:title" content="([^"]*)" \/>/.exec(doc)?.[1] ?? ''
    expect(og).toBe(titleOf('developers.html').replace(/ · OpenVibe\.Games$/, ''))
  })

  it('a casual game head title says play free online', () => {
    const head = casualHead('vibe-heroes')
    expect(head).toContain('<title>Play Vibe Heroes Free Online in Your Browser</title>')
    expect(head).toContain('name="description"')
  })

  it('home JSON-LD games carry feature lists', () => {
    const nodes = homeJsonLd() as Record<string, unknown>[]
    const scraplandia = nodes.find((n) => n['name'] === 'Scraplandia')
    expect(scraplandia?.['featureList']).toContain('Persistent multiplayer world you can build in with a physgun')
    const casual = nodes.find((n) => n['name'] === 'Vibe Heroes')
    const features = (casual?.['featureList'] as string[]) ?? []
    expect(features.join(' ').toLowerCase()).toContain('nothing to install')
  })
})
