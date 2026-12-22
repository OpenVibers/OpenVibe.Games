/**
 * Games #598: the address a sign-in or sign-out comes back to keeps the game/world/map pick and never authentication
 * state, and the address bar a ?ov_token= arrived in keeps the pick once the token is stored (main.ts).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { addressWithoutAuth, signInReturn, signOutReturn, withoutAuthParams } from './returnPath.js'

describe('return addresses', () => {
  it('sign-out keeps only the game, world or map', () => {
    expect(signOutReturn({ pathname: '/', search: '?game=salvage-rush&ov_token=t' })).toBe(
      '/?game=salvage-rush',
    )
    expect(
      signOutReturn({ pathname: '/editor', search: '?world=wabcdefghij&asset=a1&state=s' }),
    ).toBe('/editor?world=wabcdefghij')
    expect(signOutReturn({ pathname: '/surf/surf_lagoon', search: '?code=c' })).toBe(
      '/surf/surf_lagoon',
    )
    expect(signOutReturn({ pathname: '/worlds', search: '?join=invite-token-0123456789' })).toBe(
      '/worlds',
    )
  })
  it('sign-in drops only the authentication parameters', () => {
    expect(signInReturn({ pathname: '/', search: '?ov_token=t&game=salvage-rush' })).toBe(
      '/?game=salvage-rush',
    )
    expect(
      signInReturn({ pathname: '/worlds', search: '?join=invite-token-0123456789&error=x' }),
    ).toBe('/worlds?join=invite-token-0123456789')
    expect(withoutAuthParams('?ov_token=t&code=c&state=s&auth=a&token=t&silent=1&next=%2F')).toBe(
      '',
    )
  })
})

describe('a token that arrives in the address', () => {
  it('leaves the address and the pick stays', () => {
    expect(
      addressWithoutAuth({ pathname: '/', search: '?game=salvage-rush&ov_token=t', hash: '' }),
    ).toBe('/?game=salvage-rush')
    expect(
      addressWithoutAuth({
        pathname: '/play',
        search: '?ov_token=t&world=wabcdefghij',
        hash: '#x',
      }),
    ).toBe('/play?world=wabcdefghij#x')
    expect(addressWithoutAuth({ pathname: '/', search: '?ov_token=t', hash: '' })).toBe('/')
  })
  it('main.ts takes it out with addressWithoutAuth, not by dropping the query', () => {
    const main = readFileSync(fileURLToPath(new URL('../main.ts', import.meta.url)), 'utf8')
    const block = main.slice(main.indexOf("get('ov_token')"), main.indexOf('const ssoCookie'))
    expect(block).toContain("history.replaceState(null, '', addressWithoutAuth(location))")
    expect(block).not.toContain("history.replaceState(null, '', location.pathname)")
  })
})
