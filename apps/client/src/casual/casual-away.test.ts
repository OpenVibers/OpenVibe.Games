// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sheet } from './dom.js'

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('casual sheets', () => {
  it('removes the blocking panel and backdrop synchronously, even when dismissed twice', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<main id="cg"><button id="game">Game</button></main>'
    const game = document.querySelector<HTMLButtonElement>('#game')!
    game.focus()
    const onClose = vi.fn()
    const modal = sheet('While you were away', { onClose })
    const x = modal.el.querySelector<HTMLButtonElement>('[aria-label="Close"]')!
    x.click()
    expect(document.querySelector('.sheet-back')).toBeNull()
    expect(modal.el.isConnected).toBe(false)
    x.click()
    modal.close()
    vi.advanceTimersByTime(1000)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(game)
  })
  it('restores the game focus and removes blockers even if the callback throws', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<main id="cg"></main>'
    const modal = sheet('While you were away', {
      onClose: () => {
        throw Error('save failed')
      },
    })
    expect(() => modal.close()).toThrow('save failed')
    expect(document.querySelector('.sheet-back')).toBeNull()
    expect(modal.el.isConnected).toBe(false)
    expect(document.activeElement?.id).toBe('cg')
    expect(modal.close()).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(document.activeElement?.id).toBe('cg')
  })
})
