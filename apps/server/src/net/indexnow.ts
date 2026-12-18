import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type { Logger } from '@openvibe/shared'

/**
 * IndexNow (openvibe-shared/indexnow): the protocol by which a site tells search engines a URL
 * changed in one POST. Mounted once at boot; when INDEXNOW_KEY is unset nothing is served and
 * nothing is sent.
 *
 * The world routes queue the canonical public world page and sitemap after publication commits.
 * The HTTP server uses the same instance to serve the key file needed to trust the batch.
 */

export interface SharedIndexNow {
  keyFile(req: IncomingMessage, res: ServerResponse, next: () => void): unknown
  enabled: boolean
  pingSoon(urls: string[]): number
}
interface IndexNowFactory {
  createIndexNow(o: { host: string; key: string | null; log: (message: string) => void }): SharedIndexNow
}
const shared = createRequire(import.meta.url)('openvibe-shared/indexnow') as IndexNowFactory

/**
 * The IndexNow instance for this site. An unset or blank key leaves it disabled, which is the
 * whole "off" state: `enabled` is false and the key file is never mounted.
 */
export function createGamesIndexNow(host: string, key: string, log: Logger): SharedIndexNow {
  const trimmed = String(key ?? '').trim()
  const warn = (message: string) => log.warn(message)
  let client: SharedIndexNow
  try {
    client = shared.createIndexNow({ host, key: trimmed || null, log: warn })
  } catch {
    // A malformed optional key must not keep the game from starting. Never log the key value.
    warn('IndexNow disabled: INDEXNOW_KEY must be 8–128 alphanumeric characters')
    return shared.createIndexNow({ host, key: null, log: warn })
  }
  // The valid key file is still served when Shared silences pings in tests or drills.
  // pingSoon retains Shared's own guard; enabling the route cannot enable outbound pings.
  return trimmed && !client.enabled ? { ...client, enabled: true } : client
}

/**
 * Answers GET /<key>.txt — the IndexNow key file, which serves itself — for a site with a key.
 * Returns true when it handled the request. With no key nothing is mounted, so the request falls
 * through to the ordinary 404 rather than leaking whether a key is configured.
 */
export function indexnowHandler(
  indexnow: SharedIndexNow,
): (rq: IncomingMessage, res: ServerResponse) => boolean {
  return (rq, res) => {
    if (!indexnow.enabled) return false
    // The shared key file is itself a middleware: it calls next() for any URL that is not its own
    // key file. Anything it did not claim is this server's to route, so hand it back to the chain.
    let fellThrough = false
    indexnow.keyFile(rq, res, () => {
      fellThrough = true
    })
    return !fellThrough
  }
}
