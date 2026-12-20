/**
 * Searched page titles (M6-1): the public pages carry the words people type into a search engine —
 * "game achievements", "leaderboards top players", "play free online" — in their <title>.
 * Descriptions are pinned separately by pageMeta.test.ts (120–160 chars) and are not touched here.
 * Server-built outputs (casual heads, JSON-LD, llms.txt, /updates) are asserted in the server
 * project (apps/server/src/net/seoTitles.test.ts): this project must not import server source.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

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
})
