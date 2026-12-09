/**
 * The character screen's title and its button, per game (12-09, Codex's walk: Salvage Rush opened on a screen titled
 * SCRAPLANDIA with "Enter the Yard"). Scraplandia keeps its own; Salvage Rush names itself; a creator world shows its
 * title, escaped, since a person wrote it.
 */
export interface GameBrand {
  /** HTML-safe title text. */
  title: string
  /** The join button's words. */
  enter: string
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

export function gameBrand(game: string | null | undefined, worldTitle?: string | null): GameBrand {
  if (game === 'salvage-rush') return { title: 'SALVAGE RUSH', enter: 'Enter the arena' }
  const title = typeof worldTitle === 'string' ? worldTitle.trim().slice(0, 60) : ''
  if (title) return { title: escapeHtml(title), enter: 'Enter the world' }
  return { title: 'SCRAPLANDIA', enter: 'Enter the Yard' }
}
