import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const KEY = 'sk-tan-example-0123456789'
const cli = [process.execPath, resolve('node_modules/tsx/dist/cli.mjs'), 'src/cli.ts', 'auth', 'set-key']
let home: string

/** Runs a command, answers `input` once `after` was printed, and returns everything it printed. */
function run([command, ...args]: string[], input: string, after?: string) {
  return new Promise<{ code: number | null; printed: string }>((done, fail) => {
    const child = spawn(command!, args, { cwd: resolve('.'), env: { PATH: process.env.PATH, HOME: home }, timeout: 20_000 })
    let printed = '', answered = false
    const answer = () => {
      if (answered || (after && !printed.includes(after))) return
      answered = true
      // A terminal stays open. A pipe ends.
      if (after) child.stdin.write(input)
      else child.stdin.end(input)
    }
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { printed += chunk; answer() })
    child.on('error', fail)
    child.on('close', code => done({ code, printed }))
    answer()
  })
}
const saved = async () => JSON.parse(await readFile(join(home, '.tcloud/config.json'), 'utf-8')).apiKey

// Each case starts the CLI under tsx, as in cli-version.test.ts.
describe('tcloud auth set-key', { timeout: 30_000 }, () => {
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'tcloud-set-key-')) })
  afterEach(() => rm(home, { recursive: true, force: true }))

  // `script` gives the command a real terminal, which shows what is typed unless the command turns that off.
  it.runIf(process.platform === 'linux')('asks for the key in a terminal and never shows it', async () => {
    const { code, printed } = await run(['script', '-qec', cli.join(' '), '/dev/null'], KEY + '\r', 'then press Enter: ')

    expect(printed).toContain('API key saved.')
    expect(printed).not.toContain(KEY)
    expect(code).toBe(0)
    expect(await saved()).toBe(KEY)
  })

  it('reads the key from a pipe without asking', async () => {
    const { code, printed } = await run(cli, KEY + '\n')

    expect({ code, printed: printed.trim() }).toEqual({ code: 0, printed: '✓ API key saved.' })
    expect(await saved()).toBe(KEY)
  })

  it('still takes the key as an argument, and keeps it when the next answer is empty', async () => {
    expect((await run([...cli, KEY], '')).code).toBe(0)
    const { code, printed } = await run(cli, '\n')

    expect(code).toBe(1)
    expect(printed).toContain('No key given. Nothing was changed.')
    expect(await saved()).toBe(KEY)
  })
})
