/** The same id the portal's game card uses, for the built-in play shell only. */
export function playGameOf(
  path: string,
  playHost: boolean,
  query: URLSearchParams,
  surf: boolean,
): string | null {
  if (surf || (path !== '/play' && !(playHost && path === '/'))) return null
  return query.get('game') === 'salvage-rush' ? 'salvage-rush' : 'scraplandia'
}

/** One declarative open per page; the pinned navbar loads ov-views.js for the mark. */
export function gameViewHtml(html: string, id: string | null, query: URLSearchParams): string {
  if (!id || query.has('world') || query.has('embed')) return html
  // id is a built-in slug or a validated casual game id, never a raw query value.
  return html.replace(/<body(?=[\s>])/i, `<body data-ov-view-open="games:game:${id}"`)
}
