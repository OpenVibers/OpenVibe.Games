// Offline Source sidecar probe. "send" writes a signed envelope to stdout; only the
// separate "compare" process has to trust a particular independently supplied public key.
import { Buffer } from 'node:buffer'
import console from 'node:console'
import process from 'node:process'
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { encodeSurfTrack } from '../../../packages/gameplay/src/surf/ghost.ts'
import {
  canonicalJson,
  SURF_BROWSER_RUNTIME,
  SURF_RECEIPT_KIND,
  surfRunReceipt,
} from '../src/game/surfReceipt.ts'

const KIND = 'openvibe.games/synthetic-source-surf@1'
const SOURCE = 'openvibe-source'

// Accept one complete server log event, not a substring in chat or an entire server log.
// Only the named synthetic fixture is supported; this is not a native record importer.
const event =
  /^(?:L \d{2}\/\d{2}\/\d{4} - \d{2}:\d{2}:\d{2}: )?\[OV\] SURF_SYNTHETIC_V1 (surf_lagoon) (64) (100) (0) (50) (100)$/
function send(line, key) {
  const fields = event.exec(line)
  if (!fields) throw new Error('expected one synthetic Source server event')
  const [, mapId, rate, start, ...positions] = fields
  const tickRate = Number(rate)
  const track = positions.map((x, i) => ({
    tick: Number(start) + i,
    x: Number(x) / 100,
    y: 0,
    z: 0,
    yaw: 0,
  }))
  const timeMs = Math.round(((track.length - 1) * 1000) / tickRate)
  const receipt = surfRunReceipt(
    {
      id: 'source-synthetic-lagoon',
      mapId,
      timeMs,
      splits: [timeMs],
      createdAt: 0,
      isPb: false,
      runtime: SOURCE,
      mapDigest: null,
      tickRate,
      samples: track.length,
      track: gzipSync(encodeSurfTrack(track, tickRate, Number(start))),
    },
    'OpenVibe',
  )
  const payload = { kind: KIND, receipt }
  return {
    ...payload,
    signature: sign(null, Buffer.from(canonicalJson(payload)), key).toString('base64'),
  }
}

function intact(receipt, runtime) {
  if (
    !receipt ||
    receipt.kind !== SURF_RECEIPT_KIND ||
    receipt.runtime?.id !== runtime ||
    receipt.runtime.timedBy !== 'server' ||
    !receipt.map?.id ||
    receipt.run?.map !== receipt.map.id
  )
    return false
  const { sha256, ...data } = receipt
  return createHash('sha256').update(canonicalJson(data)).digest('hex') === sha256
}

function compare(proof, browser, key) {
  const { kind, receipt: source, signature } = proof
  if (
    kind !== KIND ||
    typeof signature !== 'string' ||
    !verify(
      null,
      Buffer.from(canonicalJson({ kind, receipt: source })),
      key,
      Buffer.from(signature, 'base64'),
    )
  ) {
    throw new Error('synthetic Source signature did not verify')
  }
  if (!intact(source, SOURCE) || !intact(browser, SURF_BROWSER_RUNTIME))
    throw new Error('invalid surf receipt')
  if (source.map.id !== browser.map.id) throw new Error('the receipts describe different maps')
  console.log(`Same map: ${source.map.id}; different runtimes, not ranked together.`)
  // Print both full receipt digests: they can be matched directly to the supplied JSON.
  console.table(
    Object.fromEntries(
      [
        ['Run', (r) => r.run.id],
        ['Runtime', (r) => r.runtime.id],
        ['Time (ms)', (r) => r.run.timeMs],
        ['Splits (ms)', (r) => r.run.splits.join(', ')],
        ['Personal best', (r) => r.run.personalBest],
        ['Created (epoch ms)', (r) => r.run.createdAt],
        ['Ticks/sec', (r) => r.runtime.tickRate],
        ['Map digest', (r) => r.map.digest ?? 'unknown'],
        ['Track samples', (r) => r.track.samples],
        ['Track SHA-256', (r) => r.track.sha256],
        ['Comparable key', (r) => r.comparable ?? 'none'],
        ['Receipt SHA-256', (r) => r.sha256],
      ].map(([label, value]) => [
        label,
        { 'Native (synthetic)': value(source), Browser: value(browser) },
      ]),
    ),
  )
}

try {
  const [mode, pem, browserFile, ...extra] = process.argv.slice(2)
  if (
    extra.length ||
    !pem ||
    (mode !== 'send' && mode !== 'compare') ||
    (mode === 'send' ? browserFile : !browserFile)
  )
    throw new Error(
      'usage: send TEST-PRIVATE-KEY < event | compare TEST-PUBLIC-KEY BROWSER-RECEIPT < envelope',
    )
  const key = (mode === 'send' ? createPrivateKey : createPublicKey)(readFileSync(pem))
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('expected an Ed25519 test key')
  const input = readFileSync(0, 'utf8').trim()
  if (mode === 'send') console.log(JSON.stringify(send(input, key)))
  else compare(JSON.parse(input), JSON.parse(readFileSync(browserFile, 'utf8')), key)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'could not read the synthetic run')
  process.exitCode = 1
}
