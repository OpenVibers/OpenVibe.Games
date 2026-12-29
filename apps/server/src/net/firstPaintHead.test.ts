import { describe, expect, it } from 'vitest'
import { firstPaintAssets, prependFirstPaint } from './firstPaintHead.js'

const legacy = '<script>/* old look */</script>'
const files = { isBrowserFile: (name: string) => name === 'theme-first.js' }
const serve = { url: (name: string) => `/shared/${name}?v=hash-${name}` }

describe('first paint head', () => {
  it('uses the installed asset addresses, first and in order, with no inline code', () => {
    const tag = firstPaintAssets(files, serve)!
    const page =
      '<!doctype html><html><head><link rel="stylesheet" href="/shared/kit.css"></head><body></body></html>'
    expect(prependFirstPaint(page, tag, legacy)).toBe(page.replace('<head>', `<head>${tag}`))
    expect(tag).toBe(
      '<link rel="stylesheet" href="/shared/theme-season.css?v=hash-theme-season.css"><script src="/shared/theme-first.js?v=hash-theme-first.js"></script>',
    )
    expect(prependFirstPaint(prependFirstPaint(page, tag, legacy), tag, legacy)).toBe(
      prependFirstPaint(page, tag, legacy),
    )
  })
  it('does not ask for missing files on the older pin', () => {
    const unavailable = { isBrowserFile: () => false }
    const absent = {
      url: () => {
        throw new Error('not available')
      },
    }
    expect(firstPaintAssets(unavailable, absent)).toBeNull()
    expect(firstPaintAssets(files, absent)).toBeNull()
    expect(firstPaintAssets(files, { url: (name) => `/shared/${name}` })).toBeNull()
    const page = '<!doctype html><head><title>x</title></head>'
    expect(prependFirstPaint(page, legacy, legacy)).toBe(page.replace('<head>', `<head>${legacy}`))
  })
  it('does not duplicate Shared’s own head or a legacy tag carried by a page', () => {
    const tag = firstPaintAssets(files, serve)!
    const shell = `<!doctype html><html><head>\n${tag}\n<link rel="stylesheet" href="/shared/kit.css"></head></html>`
    expect(prependFirstPaint(shell, tag, legacy)).toBe(shell)
    expect(
      prependFirstPaint(`<!doctype html><head>${legacy}<title>x</title></head>`, tag, legacy),
    ).toBe(`<!doctype html><head>${tag}<title>x</title></head>`)
    const implied = '<!doctype html><title>x</title><a href="/w?q=<head>">Go</a>'
    expect(prependFirstPaint(implied, tag, legacy)).toBe(
      `<!doctype html>${tag}${implied.slice(15)}`,
    )
  })
})
