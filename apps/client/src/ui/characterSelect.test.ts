// @vitest-environment jsdom
/**
 * The character screen names its game (12-09, UI note #299: /play?game=salvage-rush opened on "CHOOSE YOUR SCRAPPER").
 */
import { describe, expect, it } from 'vitest'
import { authHref, characterSelect } from './characterSelect.js'
import { gameBrand } from './gameBrand.js'

const heading = (brand?: ReturnType<typeof gameBrand>): string => {
  const root = document.createElement('div')
  void characterSelect(root, [], false, brand)
  return root.querySelector('h1')?.innerHTML ?? ''
}

describe('characterSelect', () => {
  it('names Salvage Rush on its screen', () => {
    expect(heading(gameBrand('salvage-rush'))).toBe('SALVAGE RUSH')
  })
  it('keeps Scraplandia its own heading, with or without a brand', () => {
    expect(heading(gameBrand('scraplandia'))).toBe('CHOOSE YOUR SCRAPPER')
    expect(heading()).toBe('CHOOSE YOUR SCRAPPER')
  })
  it('shows a creator world its title, escaped', () => {
    expect(heading(gameBrand(null, 'Moon <b>Base</b>'))).toBe('Moon &lt;b&gt;Base&lt;/b&gt;')
  })
})

// Plan 160 (Games #506/#507): the query picks the game, and a bare / on the play host is Scraplandia. A guest who signs in
// or out from Salvage Rush on the character screen comes back to Salvage Rush.
describe('sign-in and sign-out keep the game', () => {
  it('the character screen sends the path and its query as next', () => {
    const rush = { pathname: '/', search: '?game=salvage-rush' }
    expect(authHref('login', rush)).toBe('/auth/login?next=%2F%3Fgame%3Dsalvage-rush')
    expect(authHref('logout', rush)).toBe('/auth/logout?next=%2F%3Fgame%3Dsalvage-rush')
    expect(authHref('login', { pathname: '/play', search: '' })).toBe('/auth/login?next=%2Fplay')
  })
})
