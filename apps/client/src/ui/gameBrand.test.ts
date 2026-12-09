import { describe, expect, it } from 'vitest'
import { gameBrand } from './gameBrand.js'

describe('gameBrand', () => {
  it('names Salvage Rush on its own character screen, not Scraplandia', () => {
    expect(gameBrand('salvage-rush')).toEqual({ title: 'SALVAGE RUSH', enter: 'Enter the arena' })
  })
  it('keeps Scraplandia for Scraplandia and for no game', () => {
    expect(gameBrand('scraplandia')).toEqual({ title: 'SCRAPLANDIA', enter: 'Enter the Yard' })
    expect(gameBrand(null)).toEqual({ title: 'SCRAPLANDIA', enter: 'Enter the Yard' })
  })
  it('shows a creator world its own title, escaped', () => {
    expect(gameBrand(null, 'Moon <b>Base</b>')).toEqual({ title: 'Moon &lt;b&gt;Base&lt;/b&gt;', enter: 'Enter the world' })
    expect(gameBrand(null, '   ')).toEqual({ title: 'SCRAPLANDIA', enter: 'Enter the Yard' })
  })
})
