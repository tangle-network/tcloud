import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const KEY = 'sk-tan-example-0123456789'
const UNREAD_KEY = 'sk-tan-unread-0123456789'
let server: Server, home: string, url: string, preload: string
let tokenRequests = 0

/** Runs the CLI with both Tangle addresses on the local server. */
function tcloud(args: string[], key: string | null = KEY, at = home) {
  return new Promise<{ code: number; printed: string }>((done) => {
    execFile(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'src/cli.ts', ...args], {
      env: { PATH: process.env.PATH, HOME: at, CI: '1', TCLOUD_API_URL: url, LOCAL_URL: url, NODE_OPTIONS: `--import=${preload}`, ...(key && { TANGLE_API_KEY: key }) },
      timeout: 20_000,
    }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, printed: stdout + stderr }))
  })
}

async function read(req: IncomingMessage) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  return raw ? JSON.parse(raw) : undefined
}

const account = { user: { id: 'user-1', email: 'ada@example.com', name: 'Ada' }, balance: 12.5, subscription: { plan: 'pro', status: 'active' } }

// Each case starts the CLI under tsx, as in cli-version.test.ts.
describe.concurrent('tcloud account commands', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'tcloud-account-'))
    // The account service has a fixed address, so the CLI's requests to it are led here.
    await writeFile(join(home, 'local.mjs'), `const real = globalThis.fetch
globalThis.fetch = (url, init) => real(String(url).replace('https://id.tangle.tools', process.env.LOCAL_URL + '/account'), init)\n`)
    preload = pathToFileURL(join(home, 'local.mjs')).href

    server = createServer(async (req, res) => {
      const body = await read(req)
      const answer = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const route = `${req.method} ${req.url}`

      if (route === 'POST /api/auth/device') {
        return answer(200, { device_code: 'device-1', user_code: 'ABCD-1234', verification_url: `${url}/device`, expires_in: 60, interval: 2 })
      }
      if (route === 'POST /api/auth/device/token') {
        // The first question loses its connection, as on a laptop that changes networks.
        if (++tokenRequests === 1) return req.socket.destroy()
        return answer(200, { access_token: body.device_code === 'device-1' ? 'sk-tan-signed-in-0123456789' : 'wrong device' })
      }

      const key = req.headers.authorization?.replace('Bearer ', '')
      if (key !== KEY && key !== UNREAD_KEY) return answer(401, { error: { message: 'Invalid API key' } })
      switch (route) {
        case 'GET /api/auth/userinfo':
          return answer(200, key === UNREAD_KEY ? { ...account, balance: null, subscription: null } : account)
        // The Router keeps this address for a signed-in browser and refuses every API key.
        case 'GET /api/keys':
        case 'POST /api/keys':
          return answer(403, { error: { message: 'API keys cannot be managed with API-key auth.' } })
        case 'GET /account/v1/keys':
          return answer(200, { success: true, data: key === UNREAD_KEY ? [] : [{ id: 'key-7', name: 'ci', keyPrefix: 'sk-tan-ci' }] })
        case 'POST /account/v1/keys':
          return answer(201, { success: true, data: { id: 'key-8', name: body.name, key: `sk-tan-new-${body.name}`, prefix: 'sk-tan-new' } })
        case 'GET /account/v1/billing/balance':
          return answer(200, { success: true, data: { balance: 12.5 } })
        case 'GET /account/v1/billing/transactions?limit=5':
          return answer(200, { success: true, data: { total: 2, limit: 5, offset: 0, items: [
            { id: 't-2', amount: -0.25, type: 'usage', product: 'router', description: null, createdAt: '2027-01-01' },
            { id: 't-1', amount: 20, type: 'purchase', product: null, description: 'Credits', createdAt: '2026-12-31' },
          ] } })
        case 'POST /v1/decisions':
          return answer(200, {
            id: 'd-1', object: 'decision', model: body.model, usage: { input_tokens: 9, output_tokens: 0, total_tokens: 9 },
            answers: body.questions.map((q: { type: string; name?: string; choices: { value: string }[] }) => ({ type: 'choice', name: q.name, choice: q.choices.at(-1)!.value, confidence: 0.9 })),
          })
        case 'POST /v1/chat/completions':
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          return res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Half an ans' } }] })}\n\n`)
        default:
          return answer(404, { error: { message: `No route ${route}` } })
      }
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    server.close()
    await rm(home, { recursive: true, force: true })
  })

  it.each([[['whoami']], [['auth', 'whoami']]])('%j shows the whole account', async (args) => {
    const { code, printed } = await tcloud(args)
    for (const line of ['Email:   ada@example.com', 'User:    Ada', 'Plan:    pro', 'Balance: $12.5000', `API:     ${url}`]) expect(printed).toContain(line)
    expect(printed).not.toContain(KEY)
    expect(code).toBe(0)
  })

  it('does not call an account free or empty when the server could not read it', async () => {
    const { printed } = await tcloud(['whoami'], UNREAD_KEY)
    expect(printed).toContain('Plan:    unknown')
    expect(printed).toContain('Balance: unknown')
  })

  it('says that a refused key may be revoked', async () => {
    const { code, printed } = await tcloud(['whoami'], 'sk-tan-revoked-0123456789')
    expect(printed).toContain('Auth check failed (401)')
    expect(code).toBe(1)
  })

  it('lists and creates keys with the key it is logged in with', async () => {
    const list = await tcloud(['keys', 'list'])
    expect(list.printed).toMatch(/key-7 +ci +sk-tan-ci/)
    expect(list.code).toBe(0)

    const create = await tcloud(['keys', 'create', 'deploy'])
    expect(create.printed).toContain('Key created: sk-tan-new-deploy')
    expect(create.code).toBe(0)
  })

  it('tells an account without keys from a key that was refused', async () => {
    expect((await tcloud(['keys', 'list'], UNREAD_KEY)).printed).toContain('No keys.')
    const refused = await tcloud(['keys', 'list'], 'sk-tan-revoked-0123456789')
    expect(refused.printed).toContain('Invalid API key')
    expect(refused.printed).not.toContain('No keys.')
    expect(refused.code).toBe(1)
  })

  it('shows the balance with the latest transactions', async () => {
    const { code, printed } = await tcloud(['credits', 'balance'])
    expect(printed).toContain('Balance: $12.5000')
    expect(printed).toMatch(/-\$0\.2500 +usage/)
    expect(printed).toMatch(/\+\$20\.0000 +Credits/)
    expect(code).toBe(0)
  })

  it('finishes a browser sign-in after a lost connection', async () => {
    const own = join(home, 'sign-in')
    const { code, printed } = await tcloud(['login'], null, own)
    expect(printed).toContain('Authenticated')
    expect(code).toBe(0)
    expect(tokenRequests).toBe(2)
    expect(JSON.parse(await readFile(join(own, '.tcloud/config.json'), 'utf-8')).apiKey).toBe('sk-tan-signed-in-0123456789')
  })

  it('asks a choice question as the README writes it', async () => {
    const { code, printed } = await tcloud(['decide', 'Two dead units', '--choice', 'action=refund,replacement,deny'])
    expect(printed).toContain('action: deny (90% confident)')
    expect(code).toBe(0)
  })

  it('asks every choice question with all its options, and refuses one option alone', async () => {
    const asked = await tcloud(['decide', 'A shirt', '--choice', 'size=a=1,b=2', '--choice', 'color=red,blue'])
    expect(asked.printed).toContain('size: b=2 (90% confident)')
    expect(asked.printed).toContain('color: blue (90% confident)')
    expect(asked.code).toBe(0)

    const refused = await tcloud(['decide', 'A shirt', '--choice', 'size=small'])
    expect(refused.printed).toContain('--choice expects name=option,option')
    expect(refused.code).toBe(1)
  })

  it('fails when a chat answer was cut off', async () => {
    const { code, printed } = await tcloud(['chat', 'Hello'])
    expect(printed).toContain('Half an ans')
    expect(printed).toContain('Error: ')
    expect(code).toBe(1)
  })
})
