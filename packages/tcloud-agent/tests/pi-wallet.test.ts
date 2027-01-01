import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const commitment = `0x${'ab'.repeat(32)}`
const salt = `0x${'cd'.repeat(32)}`
const originalHome = process.env.HOME
let home: string, file: string

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'tcloud-pi-'))
  file = join(home, '.tcloud/wallets.json')
  await mkdir(join(home, '.tcloud'))
  process.env.HOME = home
})
afterAll(async () => {
  process.env.HOME = originalHome
  await rm(home, { recursive: true, force: true })
})

/** A Pi session with the extension, and its wallet tool. */
async function walletTool() {
  const { default: extension } = await import('../src/pi-extension')
  const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> }>()
  extension({ on: vi.fn(), registerTool: (tool: any) => tools.set(tool.name, tool) } as any)
  const ctx = { hasUI: false, sessionManager: { getSessionId: () => 'session-1' } }
  return async (action: string) => (await tools.get('tcloud_wallet')!.execute('call-1', { action }, undefined, undefined, ctx)).content[0]!.text
}

it.each([
  ['the CLI', { privateKey: '0x01', address: '0xC11', commitment, salt, label: 'work' }, '0xC11'],
  ['an earlier version of this extension', { spendingPrivateKey: '0x01', spendingAddress: '0x01D', commitment, salt }, '0x01D'],
])('uses a wallet that %s made', async (_maker, saved, address) => {
  await writeFile(file, JSON.stringify([saved]))
  expect(JSON.parse(await (await walletTool())('status')).wallet.address).toBe(address)
})

it('saves a new wallet under the names the CLI reads, next to the ones that are there', async () => {
  const first = { privateKey: '0x01', address: '0xC11', commitment, salt }
  await writeFile(file, JSON.stringify([first]))
  await (await walletTool())('create')
  const [kept, made] = JSON.parse(await readFile(file, 'utf-8'))
  expect(kept).toEqual(first)
  expect(Object.keys(made).sort()).toEqual(['address', 'commitment', 'privateKey', 'salt'])
})
