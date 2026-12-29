/** The two first-paint files are optional until this site's Shared pin has them. */
interface FirstPaintFiles {
  isBrowserFile(name: string): boolean
}
interface FirstPaintServe {
  url(name: string): string
}

export function firstPaintAssets(files: FirstPaintFiles, serve: FirstPaintServe): string | null {
  if (!files.isBrowserFile('theme-first.js')) return null
  try {
    const season = serve.url('theme-season.css')
    const first = serve.url('theme-first.js')
    if (
      !/^\/shared\/theme-season\.css\?v=[a-z0-9._-]+$/i.test(season) ||
      !/^\/shared\/theme-first\.js\?v=[a-z0-9._-]+$/i.test(first)
    )
      return null
    return `<link rel="stylesheet" href="${season}"><script src="${first}"></script>`
  } catch {
    return null
  }
}

// Only the opening head counts, never head-like text in a page's body.
const HEAD_OPEN = /^\s*(?:<!doctype html>\s*)?(?:<html(?:\s[^>]*)?>\s*)?<head(?:\s[^>]*)?>/i
const DOCTYPE = /^\s*<!doctype html>/i
const SEASON = /<link\b[^>]*\bhref=["']\/shared\/theme-season\.css(?:\?[^"']*)?["'][^>]*>/i
const FIRST = /<script\b[^>]*\bsrc=["']\/shared\/theme-first\.js(?:\?[^"']*)?["'][^>]*><\/script>/i

/** Apply the current tag once. Shared's own shell may already have its first-paint files. */
export function prependFirstPaint(html: string, tag: string, legacy: string): string {
  const head = HEAD_OPEN.exec(html)
  const doctype = head ? null : DOCTYPE.exec(html)
  const at = head ? head[0].length : doctype ? doctype[0].length : -1
  if (at < 0 || html.startsWith(tag, at)) return html
  const end = head ? html.indexOf('</head>', at) : -1
  const contents = end < 0 ? '' : html.slice(at, end)
  if (tag !== legacy && SEASON.test(contents) && FIRST.test(contents)) return html
  const rest = html.startsWith(legacy, at) ? html.slice(at + legacy.length) : html.slice(at)
  return html.slice(0, at) + tag + rest
}
