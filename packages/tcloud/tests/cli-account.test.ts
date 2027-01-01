import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const KEY = 'sk-tan-example-0123456789'
const execFileAsync = promisify(execFile)
let server: Server, home: string, url: string

/** Runs the CLI against the local server and returns everything it printed. */
async function tcloud(args: string[], key = KEY) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'src/cli.ts', ...args], {
    env: { PATH: process.env.PATH, HOME: home, TCLOUD_API_URL: url, TANGLE_API_KEY: key },
    timeout: 20_000,
  })
  return stdout + stderr
}

// Each case starts the CLI under tsx, as in cli-version.test.ts.
describe.concurrent('tcloud account commands', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'tcloud-account-'))
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.headers.authorization !== `Bearer ${KEY}`) {
        res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid API key' } }))
      } else if (req.url === '/api/auth/userinfo') {
        res.end(JSON.stringify({ user: { id: 'user-1', email: 'ada@example.com', name: 'Ada' }, balance: 12.5, subscription: { plan: 'pro', status: 'active' } }))
      } else if (req.url === '/api/keys') {
        res.end(JSON.stringify({ keys: [] }))
      } else {
        res.writeHead(404).end('{}')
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
    const printed = await tcloud(args)
    for (const line of ['Email:   ada@example.com', 'User:    Ada', 'Plan:    pro', 'Balance: $12.5000', `API:     ${url}`]) expect(printed).toContain(line)
    expect(printed).not.toContain(KEY)
  })

  it('says that a refused key may be revoked', async () => {
    expect(await tcloud(['whoami'], 'sk-tan-revoked-0123456789')).toContain('Auth check failed (401)')
  })

  it('tells an account without keys from a key that was refused', async () => {
    expect(await tcloud(['keys', 'list'])).toContain('No keys.')
    const refused = await tcloud(['keys', 'list'], 'sk-tan-revoked-0123456789')
    expect(refused).toContain('Invalid API key')
    expect(refused).not.toContain('No keys.')
  })
})
