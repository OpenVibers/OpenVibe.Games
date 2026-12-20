/**
 * Searched titles and served structured data (M6-1, server project): the casual game heads say
 * "play free online", the home and casual JSON-LD games carry truthful feature lists (the casual
 * ones through casualJsonLdTag, the exact string the casual page route serves), /llms.txt links the
 * neighbouring OpenVibe sites descriptively, and /updates serves its changelog title and description.
 * Static page titles live in the client project (apps/client/src/pages/seoTitles.test.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { casualHead, casualTwinHtml } from '../casual/page.js'
import { casualJsonLdTag, homeJsonLd, llmsBody } from './discovery.js'
import { updatesHandler } from './updatesPage.js'

describe('casual game heads and JSON-LD', () => {
  it('a casual game head title says play free online', () => {
    const head = casualHead('vibe-heroes')
    expect(head).toContain('<title>Play Vibe Heroes Free Online in Your Browser</title>')
    expect(head).toContain('property="og:title" content="Play Vibe Heroes Free Online in Your Browser"')
    expect(head).toContain('name="twitter:title" content="Play Vibe Heroes Free Online in Your Browser"')
    expect(head).toContain('name="description"')
  })

  it('the Markdown twin carries the same title as HTML, OG and X', () => {
    const twin = casualTwinHtml('vibe-heroes') ?? ''
    expect(twin).toContain('<title>Play Vibe Heroes Free Online in Your Browser</title>')
    expect(twin).not.toContain('Vibe Heroes · OpenVibe.Games</title>')
  })

  it('the served casual JSON-LD carries the feature list', () => {
    const tag = casualJsonLdTag('vibe-heroes')
    expect(tag).toContain('"featureList"')
    expect(tag.toLowerCase()).toContain('nothing to install')
    expect(tag).toContain('Vibe Heroes')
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

describe('llms.txt cross-site links', () => {
  it('links Live, Chat and Network with descriptive titles', () => {
    const body = llmsBody()
    expect(body).toContain('https://openvibe.live')
    expect(body).toContain('stream your own gameplay')
    expect(body).toContain('https://openvibe.chat')
    expect(body).toContain('talk with other players')
    expect(body).toContain('https://openvibe.network')
    expect(body).toContain('one free account')
  })
})

describe('/updates served metadata', () => {
  it('serves the changelog title and its description', () => {
    const handler = updatesHandler()
    let body = ''
    const res = {
      writeHead: () => {},
      end: (b?: string) => {
        body = b ?? ''
      },
    } as unknown as ServerResponse
    const handled = handler({ url: '/updates', method: 'GET' } as IncomingMessage, res)
    expect(handled).toBe(true)
    expect(body).toContain('<title>OpenVibe.Games Changelog — What Shipped</title>')
    expect(body).toContain('Every change shipped on OpenVibe.Games, newest first')
    expect(body).toContain('<h1>What shipped on OpenVibe.Games</h1>')
  })
})
