import { describe, expect, it } from 'vitest'
import { rejectedMapMessage } from './saveController.js'

describe('rejectedMapMessage', () => {
  it("shows the server's words when a published world's save is refused for a spawn in the water", () => {
    const detail =
      'Not saved: this world is published and players would start in the water. Move the Spawn point onto ground, then save.'
    expect(rejectedMapMessage({ error: 'spawn_not_on_ground', detail })).toBe(`⛔ ${detail}`)
  })

  it('lists the first issues of an invalid map, as before', () => {
    expect(rejectedMapMessage({ error: 'map_invalid', issues: ['a', 'b', 'c'] })).toBe(
      '⛔ map rejected: a; b',
    )
    expect(rejectedMapMessage(null)).toBe('⛔ map rejected: invalid')
    expect(rejectedMapMessage({ detail: '' })).toBe('⛔ map rejected: invalid')
  })
})
