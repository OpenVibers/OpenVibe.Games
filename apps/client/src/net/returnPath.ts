/**
 * Where sign-in and sign-out come back to (plan 160, Games #506/#507/#598). The query picks the game, world or surf
 * map, and on play.openvibe.games a bare `/` is Scraplandia, so both keep that pick; neither carries authentication
 * state in the address it comes back to.
 *
 * - Sign-out keeps only the pick (`game`, `world`, `map`): anything else in the address may be a token or an invite,
 *   and a stale `?ov_token=` there would put the session back the moment the page loads (main.ts stores it).
 * - Sign-in keeps the rest of the query (a /worlds?join= invite is what the person signs in for) but never the
 *   authentication parameters.
 *
 * public/frame.js keeps the same two rules in plain ES5 (it is not bundled); playPages.test.ts runs it to hold them.
 */

/** The query parameters that pick what is played: a built-in game, a creator world, a surf map. */
export const SELECTION_PARAMS: readonly string[] = ['game', 'world', 'map']

/** Query parameters that carry or answer authentication: never part of a return address. */
export const AUTH_PARAMS: readonly string[] = [
  'ov_token',
  'token',
  'auth',
  'access_token',
  'id_token',
  'refresh_token',
  'code',
  'state',
  'session_state',
  'iss',
  'error',
  'error_description',
  'error_uri',
  'silent',
  'next',
]

type Where = Pick<Location, 'pathname' | 'search'>

const query = (params: URLSearchParams): string => {
  const s = params.toString()
  return s ? `?${s}` : ''
}

/** `search` without its authentication parameters, as `?…` or ''. */
export function withoutAuthParams(search: string): string {
  const params = new URLSearchParams(search)
  for (const key of AUTH_PARAMS) params.delete(key)
  return query(params)
}

/**
 * The address bar once a token that arrived in it (`?ov_token=`) is stored: the same page, its pick and the rest of
 * its query and hash, without the authentication parameters. It used to drop the whole query, so a sign-in back to
 * /?game=salvage-rush showed Salvage Rush's address as bare `/` (Scraplandia).
 */
export function addressWithoutAuth(where: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
  return where.pathname + withoutAuthParams(where.search) + where.hash
}

/** The address sign-in comes back to: this page, its query without authentication parameters. */
export function signInReturn(where: Where): string {
  return where.pathname + withoutAuthParams(where.search)
}

/** The address sign-out comes back to: this page and only its game/world/map pick. */
export function signOutReturn(where: Where): string {
  const params = new URLSearchParams(where.search)
  const kept = new URLSearchParams()
  for (const key of SELECTION_PARAMS) {
    const value = params.get(key)
    if (value !== null) kept.set(key, value)
  }
  return where.pathname + query(kept)
}
