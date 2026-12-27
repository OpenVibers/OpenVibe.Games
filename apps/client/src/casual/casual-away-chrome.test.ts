// @vitest-environment node
/** Real casual entry point and CSS in Chrome, talking only to a synthetic, loopback save. */
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'
import { expect, test } from 'vitest'
import {
  apply,
  idlePending,
  newPlayer,
  packDigest,
  vibeHeroes,
  type PlayerState,
} from '@openvibe/casual'
import { createRng } from '@openvibe/shared'

const here = dirname(fileURLToPath(import.meta.url))
const client = join(here, '../..')
const NOW = Date.UTC(2026, 11, 26, 12)
const MIN = 60_000
const chrome = [
  process.env.CHROME_BIN,
  chromium.executablePath(),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p))
const run = chrome ? test : test.skip

run(
  'every away dismissal, reload, save failure and single claim work on mobile and desktop',
  async () => {
    const result = await build({
      root: client,
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        minify: false,
        cssCodeSplit: false,
        lib: { entry: join(here, 'main.ts'), formats: ['es'], fileName: 'fixture' },
      },
    })
    const output = (Array.isArray(result) ? result[0] : result) as {
      output: Array<{ type: string; code?: string; source?: string | Uint8Array; fileName: string }>
    }
    const js = output.output.find((x) => x.type === 'chunk')!.code!
    const css = output.output.find((x) => x.fileName.endsWith('.css'))!.source!
    let state: PlayerState = newPlayer(vibeHeroes, NOW - 60 * MIN).state
    let version = 1
    let claims = 0
    let requests = 0
    let failSave = false
    const results = new Map<string, unknown>()
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      if (req.url === '/fixture.js') {
        res.setHeader('Content-Type', 'text/javascript')
        res.end(js)
        return
      }
      if (req.url === '/fixture.css') {
        res.setHeader('Content-Type', 'text/css')
        res.end(css)
        return
      }
      if (req.url?.endsWith('/session')) {
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            state,
            version,
            created: false,
            now: NOW,
            digest: packDigest(vibeHeroes),
            player: { signedIn: false, name: null },
          }),
        )
        return
      }
      if (req.url?.endsWith('/actions')) {
        requests++
        let text = ''
        for await (const chunk of req) text += String(chunk)
        const body = JSON.parse(text)
        res.setHeader('Content-Type', 'application/json')
        if (failSave) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: 'write_failed', message: 'Synthetic save failed' }))
          return
        }
        if (results.has(body.key)) {
          res.end(JSON.stringify(results.get(body.key)))
          return
        }
        expect(body.action.t).toBe('collect')
        const out = apply(vibeHeroes, state, body.action, NOW, createRng(1))
        state = out.state
        version++
        claims++
        const answer = { state, version, result: out.result, now: NOW }
        results.set(body.key, answer)
        res.end(JSON.stringify(answer))
        return
      }
      if (req.url === '/before') {
        res.setHeader('Content-Type', 'text/html')
        res.end('<p>Before game</p>')
        return
      }
      res.setHeader('Content-Type', 'text/html')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
      )
      res.end(
        `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;background:#120c2a;color:#f4f1ff}.cg{max-width:480px;margin:auto;height:calc(100dvh - 56px);min-height:520px;display:flex;flex-direction:column}</style></head><body data-game="vibe-heroes"><main id="cg" class="cg"></main><script type="module" src="/fixture.js"></script></body></html>`,
      )
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const browser = await chromium.launch({
      executablePath: chrome!,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--renderer-process-limit=2',
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    })
    try {
      for (const width of [390, 1280]) {
        const reset = (minutes = 60) => {
          state = newPlayer(vibeHeroes, NOW - minutes * MIN).state
          version = 1
          claims = 0
          requests = 0
          failSave = false
          results.clear()
        }
        const freshPage = async (clockBehind = false) => {
          const context = await browser.newContext({
            viewport: { width, height: 844 },
            isMobile: width === 390,
            hasTouch: width === 390,
          })
          if (clockBehind)
            await context.addInitScript(() => {
              const real = Date.now.bind(Date)
              Date.now = () => real() - 2 * 3600_000
            })
          const page = await context.newPage()
          await page.goto(origin + '/before')
          await page.goto(origin + '/play/vibe-heroes')
          await page.locator('#cg.ready').waitFor()
          return { page, context, modal: page.getByRole('dialog', { name: 'While you were away' }) }
        }
        for (const way of ['x', 'Close', 'Escape', 'backdrop', 'Back']) {
          reset()
          const { page, context, modal } = await freshPage()
          await modal.waitFor()
          // The game itself is hidden under a blocking sheet, not a fake click target.
          expect(await page.locator('.sheet-back').count()).toBe(1)
          if (way === 'x') await modal.locator('.sheet-head button').click()
          if (way === 'Close')
            await modal
              .locator('.sheet-body')
              .getByRole('button', { name: 'Close', exact: true })
              .click()
          if (way === 'Escape') await page.keyboard.press('Escape')
          if (way === 'backdrop')
            await page.locator('.sheet-back').click({ position: { x: 40, y: 40 } })
          if (way === 'Back') await page.goBack({ waitUntil: 'commit' })
          await modal.waitFor({ state: 'detached' })
          expect(await page.locator('.sheet-back').count()).toBe(0)
          expect(new URL(page.url()).pathname).toBe('/play/vibe-heroes')
          expect(await page.evaluate(() => document.activeElement?.id)).toBe('cg')
          // A reload must not turn the same still-unclaimed absence into another popup.
          await page.reload()
          await page.locator('#cg.ready').waitFor()
          expect(await modal.count(), `${width}/${way} same absence`).toBe(0)
          expect(claims).toBe(0)
          expect(requests).toBe(0)
          expect(idlePending(vibeHeroes, state, NOW).minutes).toBe(60)
          expect(
            await page.locator('.idle').getByRole('button', { name: 'Collect' }).isEnabled(),
          ).toBe(true)
          // A different later cursor is a different absence, not a permanent opt-out.
          if (way === 'x') {
            state.idle.at = NOW - 31 * MIN
            await page.reload()
            await modal.waitFor()
          }
          await context.close()
          console.log(`away Chrome ${width}: ${way}, focus and reload passed`)
        }
        reset(20 * 60)
        {
          const { page, context, modal } = await freshPage(true) // even a slow device clock uses server direction
          await modal.waitFor()
          expect(await modal.textContent()).toContain('12h 00m (the chest is full)')
          const gold = state.wallet.gold
          const pending = idlePending(vibeHeroes, state, NOW)
          // Dispatch twice on the same retained button, even after its first click detached it.
          await modal.getByRole('button', { name: /^Collect/ }).evaluate((b: HTMLButtonElement) => {
            b.click()
            b.click()
          })
          expect(await modal.count()).toBe(0)
          await expect.poll(() => claims).toBe(1)
          expect(requests).toBe(1)
          expect(state.wallet.gold - gold).toBe(pending.gold)
          expect(state.idle.at).toBe(NOW)
          await page.reload()
          await page.locator('#cg.ready').waitFor()
          expect(await modal.count()).toBe(0)
          expect(claims).toBe(1)
          await context.close()
        }
        reset()
        {
          failSave = true
          const gold = state.wallet.gold
          const { page, context, modal } = await freshPage()
          await modal.waitFor()
          await modal.getByRole('button', { name: /^Collect/ }).click()
          expect(await modal.count()).toBe(0)
          await page.getByText('Synthetic save failed').waitFor()
          expect(requests).toBe(1)
          expect(claims).toBe(0)
          expect(state.wallet.gold).toBe(gold)
          await page.reload()
          await page.locator('#cg.ready').waitFor()
          expect(await modal.count()).toBe(0)
          expect(idlePending(vibeHeroes, state, NOW).minutes).toBe(60)
          failSave = false
          await page.locator('.idle').getByRole('button', { name: 'Collect' }).click()
          await expect.poll(() => claims).toBe(1)
          expect(state.wallet.gold - gold).toBe(60 * vibeHeroes.idle.goldPerMinBase)
          await context.close()
        }
        reset()
        {
          // A legacy timestamp string and no modern client dismissal marker: reward is still offered once.
          state.idle.at = String(state.idle.at) as unknown as number
          delete (state as Partial<PlayerState>).v
          const { page, context, modal } = await freshPage()
          await modal.waitFor()
          await page.keyboard.press('Escape')
          await modal.waitFor({ state: 'detached' })
          await page.reload()
          await page.locator('#cg.ready').waitFor()
          expect(await modal.count()).toBe(0)
          expect(requests).toBe(0)
          await context.close()
        }
        for (const malformed of ['behind', 'missing']) {
          reset()
          if (malformed === 'behind') state.idle.at = NOW + MIN
          else delete (state as Partial<PlayerState>).idle
          const { page, context, modal } = await freshPage()
          expect(await modal.count()).toBe(0)
          expect(
            await page.locator('.idle').getByRole('button', { name: 'Collect' }).isDisabled(),
          ).toBe(true)
          expect(requests).toBe(0)
          await context.close()
        }
      }
    } finally {
      await browser.close()
      server.close()
    }
  },
  60_000,
)
