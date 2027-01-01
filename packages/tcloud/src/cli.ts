#!/usr/bin/env node

/**
 * tcloud CLI — Tangle AI Cloud command-line interface
 *
 * Uses the same TCloudClient as the SDK. Adds terminal UI, config file
 * management, device flow auth, and interactive chat mode.
 */

import { Command } from 'commander'
import { poll } from './client-service'
import type { DecisionAnswer, DecisionQuestion, SystemOneAnswer, SystemOneQuestion } from './decisions'
import { TCloud, TCloudError } from './index'
import { generateWallet, type ShieldedWallet } from './shielded'
import { TCloudSandbox, type TCloudSandboxTee } from './sandbox'
import { packageVersion } from './version'
import * as fs from 'fs'
import * as path from 'path'
import * as readline from 'readline'
import { spawn } from 'child_process'
import { Writable } from 'stream'

const CONFIG_DIR = path.join(process.env.HOME || '~', '.tcloud')
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json')
const WALLETS_FILE = path.join(CONFIG_DIR, 'wallets.json')

// ─── Config ──────────────────────────────────────────────────

interface CLIConfig {
  apiUrl: string
  sandboxUrl?: string
  apiKey?: string
  defaultModel: string
  chainId: number
}

function ensureDir() {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 })
}

function loadConfig(): CLIConfig {
  ensureDir()
  const fileConfig: CLIConfig = fs.existsSync(CONFIG_FILE)
    ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'))
    : { apiUrl: 'https://router.tangle.tools', defaultModel: 'gpt-4o-mini', chainId: 3799 }
  return {
    ...fileConfig,
    ...(process.env.TANGLE_ROUTER_URL ? { apiUrl: process.env.TANGLE_ROUTER_URL.replace(/\/v1\/?$/, '') } : {}),
    ...(process.env.TCLOUD_API_URL ? { apiUrl: process.env.TCLOUD_API_URL.replace(/\/v1\/?$/, '') } : {}),
    ...(process.env.TCLOUD_API_KEY ? { apiKey: process.env.TCLOUD_API_KEY } : {}),
    ...(process.env.TANGLE_API_KEY ? { apiKey: process.env.TANGLE_API_KEY } : {}),
  }
}

function saveConfig(c: CLIConfig) {
  ensureDir()
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 })
}

function loadWallets(): (ShieldedWallet & { label?: string; createdAt?: string })[] {
  ensureDir()
  if (fs.existsSync(WALLETS_FILE)) return JSON.parse(fs.readFileSync(WALLETS_FILE, 'utf-8'))
  return []
}

function saveWallets(w: ShieldedWallet[]) {
  ensureDir()
  fs.writeFileSync(WALLETS_FILE, JSON.stringify(w, null, 2), { mode: 0o600 })
}

function getClient(): TCloud {
  const config = loadConfig()
  return new TCloud({ baseURL: `${config.apiUrl}/v1`, apiKey: config.apiKey, model: config.defaultModel })
}

/** Pays from the first local wallet instead of an account. */
function getPrivateClient() {
  const [wallet] = loadWallets()
  if (!wallet) throw new Error('No shielded wallets. Run: tcloud wallet generate')
  return TCloud.shielded({ baseURL: `${loadConfig().apiUrl}/v1`, wallet })
}

function requireApiKey(config: CLIConfig): string {
  if (!config.apiKey) throw new Error('No API key. Run: tcloud login')
  return config.apiKey
}

function optionalNumber(value: unknown): number | undefined {
  if (value == null) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected a number, got ${String(value)}`)
  }
  return parsed
}

function teeType(value: string | undefined): TCloudSandboxTee | undefined {
  if (!value) return undefined
  return value.toLowerCase() as TCloudSandboxTee
}

/** Prints the one thing a person asked for, or with `--json`, or when that is missing, the whole answer. */
function print(opts: { json?: boolean }, answer: unknown, text?: string) {
  console.log(opts.json || !text ? JSON.stringify(answer, null, 2) : text)
}

function answerText(answer: DecisionAnswer | SystemOneAnswer): string {
  const percent = (value: number, digits: number) => `${(value * 100).toFixed(digits)}%`
  switch (answer.type) {
    case 'predicate': return `${percent(answer.probability, 1)} likely`
    case 'noul': return `${percent(answer.noul, 1)} likely`
    case 'choice': return `${answer.choice} (${percent(answer.confidence, 0)} confident)`
    case 'score': return `${answer.score} (confidence ${answer.confidence})`
    case 'refusal': return 'refused'
  }
}

/** The cost goes to stderr, so a pipe gets only the answers. */
function printDecision(answers: [name: string | null, answer: DecisionAnswer | SystemOneAnswer][], costUsd: number | null, inputTokens: number) {
  for (const [name, answer] of answers) console.log(`${name ? `${name}: ` : ''}${answerText(answer)}`)
  if (costUsd !== null) console.error(`cost: $${costUsd.toFixed(6)} (${inputTokens} input tokens)`)
}

// ─── CLI Setup ──────────────────────────────────────────────

const program = new Command()
program.name('tcloud').description('Tangle AI Cloud CLI').version(packageVersion())

// ── config ──

program.command('config')
  .description('View or update configuration')
  .option('--api-url <url>', 'API base URL')
  .option('--sandbox-url <url>', 'Sandbox API base URL')
  .option('--api-key <key>', 'API key')
  .option('--model <model>', 'Default model')
  .option('--chain <id>', 'Chain ID')
  .action((opts) => {
    const c = loadConfig()
    if (opts.apiUrl) c.apiUrl = opts.apiUrl
    if (opts.sandboxUrl) c.sandboxUrl = opts.sandboxUrl
    if (opts.apiKey) c.apiKey = opts.apiKey
    if (opts.model) c.defaultModel = opts.model
    if (opts.chain) c.chainId = parseInt(opts.chain)
    saveConfig(c)
    console.log(JSON.stringify(c, null, 2))
  })

// ── auth ──

const auth = program.command('auth').description('Authentication')

function openBrowser(url: string): boolean {
  if (process.env.NO_BROWSER || process.env.CI) return false
  if (!process.stdout.isTTY) return false
  try {
    const cmd = process.platform === 'darwin' ? 'open'
      : process.platform === 'win32' ? 'start'
      : 'xdg-open'
    const child = spawn(cmd, [url], { stdio: 'ignore', detached: true })
    child.unref()
    return true
  } catch { return false }
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

async function runDeviceFlow(mode: 'signup' | 'login'): Promise<void> {
  const config = loadConfig()

  const initRes = await fetch(`${config.apiUrl}/api/auth/device`, { method: 'POST' })
  if (!initRes.ok) throw new Error(`Auth server returned ${initRes.status}.`)
  const d = await initRes.json() as {
    device_code: string; user_code: string; verification_url: string; expires_in: number; interval: number
  }

  // Deep-link the code into the URL so one click authenticates.
  const urlWithCode = `${d.verification_url}?user_code=${encodeURIComponent(d.user_code)}`
  const opened = openBrowser(urlWithCode)

  // Turso-style presentation block
  const header = mode === 'signup' ? 'Creating your Tangle account' : 'Signing you in'
  console.log(`\n  ${header}\n`)
  console.log(`  ${opened ? 'Browser opened:' : 'Open this URL:'}`)
  console.log(`  ${urlWithCode}\n`)
  console.log(`  Verification code: ${d.user_code}\n`)

  const lifetimeMs = (d.expires_in || 600) * 1000
  const deadline = Date.now() + lifetimeMs
  let frame = 0
  const spinner = process.stdout.isTTY && !process.env.CI
    ? setInterval(() => {
      const remaining = Math.max(0, Math.round((deadline - Date.now()) / 1000))
      process.stdout.write(`\r  ${SPINNER_FRAMES[frame++ % SPINNER_FRAMES.length]} waiting for browser confirmation (${remaining}s remaining)  `)
    }, 100)
    : undefined

  let key: string | undefined
  try {
    key = await poll(async () => {
      // A network error must not end a sign-in that the browser may already have confirmed.
      const answer: { access_token?: string; error?: string } | null = await fetch(`${config.apiUrl}/api/auth/device/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_code: d.device_code }),
      }).then(res => res.json()).catch(() => null)
      if (answer?.error === 'expired_token') throw new Error(`Code expired. Run 'tcloud auth ${mode}' again.`)
      return answer?.access_token
    }, Math.max(2, d.interval || 5) * 1000, lifetimeMs)
  } finally {
    if (spinner) { clearInterval(spinner); process.stdout.write('\r' + ' '.repeat(80) + '\r') }
  }
  if (!key) throw new Error(`Timed out after ${Math.round(lifetimeMs / 60_000)} minutes.`)

  config.apiKey = key
  saveConfig(config)
  console.log(`  ✓ Authenticated`)
  console.log(`  ✓ API key saved to ${CONFIG_FILE}\n`)
  console.log(`  Try it:`)
  console.log(`    tcloud whoami`)
  console.log(`    tcloud chat "hello world"\n`)
}

function logout() {
  const c = loadConfig()
  delete c.apiKey
  saveConfig(c)
  console.log(`  ✓ Logged out. Config kept at ${CONFIG_FILE}.`)
}

/** One line from a person, which the terminal does not show, or from a pipe. Empty when they stop or nothing comes. */
function readKey(): Promise<string> {
  const { stdin, stderr } = process
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
  const rl = readline.createInterface({ input: stdin, output: silent, terminal: stdin.isTTY, historySize: 0 })
  // After the line above: from there on the terminal no longer shows what is typed.
  if (stdin.isTTY) stderr.write('  Paste your API key (it stays hidden), then press Enter: ')
  return new Promise((resolve) => {
    rl.once('line', (line) => { resolve(line); rl.close() })
    rl.once('close', () => { if (stdin.isTTY) stderr.write('\n'); resolve('') })
  })
}

auth.command('set-key').description('Save an API key. Without one it asks, and the key stays out of your shell history')
  .argument('[key]').action(async (given?: string) => {
    const key = (given ?? await readKey()).trim()
    if (!key) throw new Error('No key given. Nothing was changed.')
    const c = loadConfig(); c.apiKey = key; saveConfig(c); console.log('  ✓ API key saved.')
  })

auth.command('status').description('Show auth status').action(() => {
  const c = loadConfig()
  console.log(c.apiKey ? `  ✓ Authenticated: ${c.apiKey.slice(0, 15)}...${c.apiKey.slice(-4)}` : '  ✗ Not authenticated. Run: tcloud auth signup')
  const w = loadWallets()
  if (w.length) console.log(`  Shielded wallets: ${w.length}`)
})

async function whoami() {
  const { apiUrl, ...config } = loadConfig()
  if (!config.apiKey) throw new Error('Not authenticated. Run: tcloud auth signup')
  const { user, balance, subscription } = await getClient().userInfo().catch((e: unknown) => {
    if (e instanceof TCloudError && e.status === 401) throw new Error('Auth check failed (401). Your key may be revoked. Run: tcloud auth login')
    throw e
  })
  // The server sends null for what it could not read. That is not a free plan or an empty balance.
  console.log(`  Email:   ${user?.email ?? 'unknown'}`)
  console.log(`  User:    ${user?.name ?? user?.id ?? 'unknown'}`)
  console.log(`  Plan:    ${subscription?.plan ?? 'unknown'}`)
  console.log(`  Balance: ${balance == null ? 'unknown' : `$${Number(balance).toFixed(4)}`}`)
  console.log(`  Key:     ${config.apiKey.slice(0, 15)}...${config.apiKey.slice(-4)}`)
  console.log(`  API:     ${apiUrl}`)
}

// Each of these works with and without `auth`: `tcloud login` is `tcloud auth login`.
const accountCommands: [name: string, description: string, run: () => void | Promise<void>][] = [
  ['signup', 'Create an account via browser', () => runDeviceFlow('signup')],
  ['login', 'Log in via browser', () => runDeviceFlow('login')],
  ['logout', 'Remove stored credentials', logout],
  ['whoami', 'Show logged-in account details', whoami],
]
for (const [name, description, run] of accountCommands) {
  auth.command(name).description(description).action(run)
  program.command(name).description(`${description} (same as \`auth ${name}\`)`).action(run)
}

// ── wallet ──

const wallet = program.command('wallet').description('Shielded wallet management')

wallet.command('generate').description('Generate ephemeral wallet').option('-l, --label <name>').action((opts) => {
  const w = generateWallet()
  const wallets = loadWallets()
  wallets.push({ ...w, label: opts.label, createdAt: new Date().toISOString() })
  saveWallets(wallets)
  console.log(`Wallet generated:`)
  console.log(`  Address:    ${w.address}`)
  console.log(`  Commitment: ${w.commitment}`)
  console.log(`  Saved to:   ${WALLETS_FILE}`)
  console.log(`\nFund with: tcloud credits fund`)
})

wallet.command('list').description('List wallets').action(() => {
  const wallets = loadWallets()
  if (!wallets.length) { console.log('No wallets. Run: tcloud wallet generate'); return }
  wallets.forEach((w, i) => console.log(`  [${i}] ${(w.label || 'default').padEnd(15)} ${w.commitment.slice(0, 20)}...`))
})

// ── decisions / systemone / key scope ──

/** Splits `name=value` at the first equals sign; the value may hold more of them. */
function named(spec: string, usage: string): [name: string, value: string] {
  const eq = spec.indexOf('=')
  if (eq <= 0) throw new Error(usage)
  return [spec.slice(0, eq), spec.slice(eq + 1)]
}

program.command('decide')
  .description('Ask decision questions about an input (OpenAI Decisions wire)')
  .argument('<input>', 'The input to evaluate')
  .option('-m, --model <model>', 'Decision model', 'gpt-6-luna')
  .option('-p, --predicate <instructions...>', 'Predicate question(s): how likely is this true?')
  .option('-c, --choice <name=options...>', 'Choice question(s): name then 2+ comma-separated options')
  .action(async (input, opts) => {
    const client = getClient()
    const questions: DecisionQuestion[] = []
    for (const instructions of opts.predicate ?? []) {
      questions.push({ type: 'predicate', instructions })
    }
    // `--choice name=a,b`, also several times, or the older `--choice name a,b`
    const choices: string[] = opts.choice ?? []
    for (const spec of choices.length === 2 && !choices[0]!.includes('=') ? [choices.join('=')] : choices) {
      const [name, list] = named(spec, '--choice expects name=option,option')
      const options = list.split(',').map(value => value.trim()).filter(Boolean)
      if (options.length < 2) throw new Error('--choice expects name=option,option')
      questions.push({
        type: 'choice', name,
        instructions: `Choose the best option for: ${name}`,
        choices: options.map(value => ({ value })),
      })
    }
    if (questions.length === 0) throw new Error('Ask at least one question: --predicate "..." and/or --choice name=a,b')
    const { decision, receipts } = await client.decisions.create({ model: opts.model, input, questions })
    printDecision(decision.answers.map(answer => [answer.name, answer]), receipts.costUsd, decision.usage.input_tokens)
  })

program.command('systemone')
  .description('Evaluate System One decision questions (the fleet wire)')
  .argument('<state>', 'The state to evaluate')
  .option('-m, --model <model>', 'System One row', 'openai/gpt-6-luna')
  .option('-n, --noul <name=instructions...>', 'Noul question(s): name then instructions')
  .action(async (state, opts) => {
    const client = getClient()
    const questions: Record<string, SystemOneQuestion> = {}
    for (const spec of opts.noul ?? []) {
      const [name, instructions] = named(spec, '--noul expects name=instructions')
      questions[name] = { type: 'noul', instructions }
    }
    if (Object.keys(questions).length === 0) throw new Error('Ask at least one question: --noul name=instructions')
    const { result, receipts } = await client.systemone({ model: opts.model, state, questions })
    printDecision(Object.entries(result.answers), receipts.costUsd, result.usage.input_tokens)
  })

program.command('key-info')
  .description("This key's own scope: allow-list, budgets, rate limit, expiry")
  .action(async () => print({ json: true }, await getClient().keyInfo()))

program.command('chat')
  .description('Chat with a model')
  .argument('[message]', 'Message (or interactive if omitted)')
  .option('-m, --model <model>', 'Model')
  .option('--private', 'Use shielded credits (anonymous)')
  .option('--stream', 'Stream output', true)
  .action(async (message, opts) => {
    const client = opts.private ? getPrivateClient() : getClient()
    const model = opts.model || loadConfig().defaultModel
    const answer = async (question: string) => {
      for await (const chunk of client.askStream(question, { model })) process.stdout.write(chunk)
      process.stdout.write('\n')
    }
    if (message) return answer(message)

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    console.log(`tcloud chat — ${model}${opts.private ? ' (private)' : ''}\nCtrl+C to exit.\n`)
    const ask = () => rl.question('> ', async (input) => {
      if (input.trim()) await answer(input.trim()).catch(reportError)
      ask()
    })
    ask()
  })

// ── models ──

program.command('models')
  .description('List available models')
  .option('-s, --search <query>', 'Search')
  .action(async (opts) => {
    const client = getClient()
    let models = await client.models()
    if (opts.search) {
      const q = opts.search.toLowerCase()
      models = models.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
    }
    console.log(`${models.length} models:`)
    models.slice(0, 30).forEach(m => console.log(`  ${m.id.padEnd(40)} ${m.name || ''}`))
    if (models.length > 30) console.log(`  ... +${models.length - 30} more`)
  })

// ── search ──

program.command('search')
  .description('Search the web')
  .argument('<query>', 'Search query')
  .option('--provider <provider>', 'Search provider: perplexity, exa, you, parallel, tavily, brave')
  .option('-n, --max-results <n>', 'Maximum results')
  .option('--recency <period>', 'day, week, month, or year')
  .option('--include-domain <domain...>', 'Restrict to domains')
  .option('--exclude-domain <domain...>', 'Exclude domains')
  .option('--json', 'Print raw JSON response')
  .action(async (query, opts) => {
    const client = getClient()
    const resp = await client.search({
      query,
      provider: opts.provider,
      maxResults: optionalNumber(opts.maxResults),
      searchRecency: opts.recency,
      includeDomains: opts.includeDomain,
      excludeDomains: opts.excludeDomain,
    })
    print(opts, resp, [
      `${resp.provider} results for "${resp.query}":`,
      ...resp.data.map((hit, index) => `${index + 1}. ${hit.title}\n   ${hit.url}${hit.snippet ? `\n   ${hit.snippet}` : ''}`),
      ...(resp.usage?.billed_cost != null ? [`  \u21B3 $${resp.usage.billed_cost.toFixed(6)} billed`] : []),
    ].join('\n'))
  })

// ── MCP server (expose Tangle tools to any agent/harness) ──

program.command('mcp')
  .description('Run a Model Context Protocol (stdio) server exposing Tangle tools (web_search, deep_research). Mount with: { "command": ["tcloud", "mcp"] }')
  .action(async () => {
    const { runMcpServer } = await import('./mcp')
    const client = getClient()
    await runMcpServer(client)
  })

// ── media generation ──

program.command('image-generate')
  .description('Generate an image')
  .requiredOption('-p, --prompt <prompt>', 'Prompt')
  .option('-m, --model <model>', 'Image model')
  .option('--size <size>', 'Output size')
  .option('--quality <quality>', 'Output quality')
  .option('-n, --count <n>', 'Number of images')
  .option('--response-format <format>', 'url or b64_json')
  .option('--json', 'Print raw JSON response')
  .action(async (opts) => {
    const client = getClient()
    const resp = await client.imageGenerate({
      prompt: opts.prompt,
      model: opts.model,
      size: opts.size,
      quality: opts.quality,
      n: optionalNumber(opts.count),
      response_format: opts.responseFormat,
    })
    print(opts, resp, resp.data?.[0]?.url ?? resp.data?.[0]?.b64_json)
  })

program.command('video-generate')
  .description('Generate a video')
  .requiredOption('-p, --prompt <prompt>', 'Prompt')
  .option('-m, --model <model>', 'Video model/provider')
  .option('--provider <provider>', 'Video provider, e.g. kling or runway')
  .option('--duration <seconds>', 'Duration in seconds')
  .option('--resolution <resolution>', 'Output resolution, e.g. 720p or 1080p')
  .option('--aspect-ratio <ratio>', 'Output aspect ratio, e.g. 16:9 or 9:16')
  .option('--size <size>', 'Exact output size, e.g. 1280x720')
  .option('--image-url <url>', 'Reference image URL')
  .option('--generate-audio', 'Generate audio when the model supports it')
  .option('--seed <seed>', 'Deterministic seed')
  .option('--callback-url <url>', 'Webhook callback URL')
  .option('--json', 'Print raw JSON response')
  .action(async (opts) => {
    const client = getClient()
    const resp = await client.videoGenerate({
      prompt: opts.prompt,
      model: opts.model,
      provider: opts.provider,
      duration: optionalNumber(opts.duration),
      resolution: opts.resolution,
      aspect_ratio: opts.aspectRatio,
      size: opts.size,
      image_url: opts.imageUrl,
      generate_audio: opts.generateAudio,
      seed: optionalNumber(opts.seed),
      callback_url: opts.callbackUrl,
    })
    print(opts, resp, resp.url ?? resp.id)
  })

program.command('speech')
  .description('Generate speech audio')
  .requiredOption('-i, --input <text>', 'Input text')
  .option('-m, --model <model>', 'Speech model')
  .option('--voice <voice>', 'Voice')
  .option('-o, --output <file>', 'Output file', 'speech.mp3')
  .option('--json', 'Print JSON metadata')
  .action(async (opts) => {
    const client = getClient()
    const audio = await client.speech({
      input: opts.input,
      model: opts.model,
      voice: opts.voice,
    })
    fs.writeFileSync(opts.output, Buffer.from(audio))
    print(opts, { output: opts.output, bytes: audio.byteLength }, opts.output)
  })

program.command('transcribe')
  .description('Transcribe an audio file')
  .argument('<file>', 'Audio file')
  .option('-m, --model <model>', 'Transcription model')
  .option('--language <language>', 'Language hint')
  .option('--prompt <prompt>', 'Prompt hint')
  .option('--json', 'Print raw JSON response')
  .action(async (file, opts) => {
    const client = getClient()
    const blob = new Blob([new Uint8Array(fs.readFileSync(file))])
    const resp = await client.transcribe(blob, {
      model: opts.model,
      language: opts.language,
      prompt: opts.prompt,
    })
    print(opts, resp, resp.text)
  })

program.command('avatar-generate')
  .description('Generate an avatar video')
  .requiredOption('--audio-url <url>', 'Narration audio URL')
  .option('--image-url <url>', 'Face image URL')
  .option('--avatar-id <id>', 'Preset avatar ID')
  .option('--duration <seconds>', 'Target duration in seconds')
  .option('--output-format <format>', 'Output format')
  .option('--json', 'Print raw JSON response')
  .action(async (opts) => {
    const client = getClient()
    const resp = await client.avatarGenerate({
      audio_url: opts.audioUrl,
      image_url: opts.imageUrl,
      avatar_id: opts.avatarId,
      duration_seconds: optionalNumber(opts.duration),
      output_format: opts.outputFormat,
    })
    print(opts, resp, resp.result?.video_url ?? resp.job_id)
  })

// ── operators ──

program.command('operators')
  .description('List active operators')
  .action(async () => {
    const client = getClient()
    const { operators, stats } = await client.operators()
    console.log(`${stats.activeOperators} operators, ${stats.totalModels} models:\n`)
    operators.forEach((o: any) =>
      console.log(`  ${o.slug.padEnd(20)} ${o.status.padEnd(10)} ${String(o.models.length).padEnd(3)} models  ${o.reputationScore}% rep  ${o.avgLatencyMs}ms`)
    )
  })

// ── sandbox ──

const sandbox = program.command('sandbox').description('Sandbox workflows')

sandbox.command('create')
  .description('Create a sandbox')
  .option('--name <name>', 'Sandbox name')
  .option('--image <image>', 'Sandbox image or environment')
  .option('--environment <environment>', 'Sandbox environment')
  .option('--ssh', 'Enable SSH')
  .option('--cpu <cores>', 'CPU cores')
  .option('--memory <mb>', 'Memory in MB')
  .option('--disk <gb>', 'Disk in GB')
  .option('--git-url <url>', 'Git repository URL')
  .option('--git-ref <ref>', 'Git ref')
  .option('--backend <type>', 'Agent backend')
  .option('--tee <type>', 'Require a TEE backend: any, tdx, nitro, sev-snp, phala-dstack, gcp, azure. sandbox.tangle.tools refuses it; only an install you run yourself with the Tangle driver can accept it')
  .option('--sealed', 'Require sealed secret support')
  .option('--attestation-nonce <hex|auto>', 'Attach a caller challenge nonce')
  .option('--verify', 'Verify returned attestation evidence (default when --tee is set)')
  .option('--allow-unverified-hardware', 'Allow structural attestation checks before vendor-root verification is available')
  .option('--sandbox-url <url>', 'Sandbox API base URL')
  .option('--json', 'Print JSON')
  .action(async (opts) => {
    const config = loadConfig()
    const client = new TCloudSandbox({
      apiKey: requireApiKey(config),
      baseUrl: opts.sandboxUrl ?? config.sandboxUrl,
    })
    const result = await client.create({
      name: opts.name,
      image: opts.image,
      environment: opts.environment,
      ssh: Boolean(opts.ssh),
      cpu: optionalNumber(opts.cpu),
      memoryMb: optionalNumber(opts.memory),
      diskGb: optionalNumber(opts.disk),
      gitUrl: opts.gitUrl,
      gitRef: opts.gitRef,
      backend: opts.backend,
      tee: teeType(opts.tee),
      sealed: Boolean(opts.sealed),
      attestationNonce: opts.attestationNonce,
      verify: Boolean(opts.verify || opts.tee),
      attestationPolicy: {
        allowUnverifiedHardware: Boolean(opts.allowUnverifiedHardware),
      },
    })

    const box = result.sandbox as { id?: string; status?: string }
    const attestation = result.attestationStatus
    print(opts, result, [
      `Sandbox created: ${box.id ?? 'unknown'}`,
      ...(box.status ? [`Status: ${box.status}`] : []),
      ...(opts.tee ? [
        `TEE: ${opts.tee}`,
        `Attestation: ${attestation.verified ? 'verified' : attestation.evidenceReturned ? 'unverified' : 'not returned'}`,
        `Nonce bound: ${attestation.nonceBound ? 'yes' : 'no'}`,
      ] : []),
      ...(result.attestationNonce ? [`Attestation nonce: ${result.attestationNonce}`] : []),
    ].join('\n'))
  })

// ── credits ──

const credits = program.command('credits').description('Credit management')

credits.command('balance').description('Check balance').action(async () => {
  const client = getClient()
  const [{ balance }, transactions] = await Promise.all([client.credits(), client.transactions(5)])
  console.log(`Balance: $${balance.toFixed(4)}`)
  if (transactions.length) console.log('\nRecent transactions:')
  for (const { amount, description, type } of transactions) {
    console.log(`  ${amount > 0 ? '+' : '-'}$${Math.abs(amount).toFixed(4).padEnd(10)} ${description ?? type}`)
  }
})

credits.command('add').description('Add credits').argument('<amount>').action(async (amount) => {
  const client = getClient()
  const data = await client.addCredits(parseFloat(amount))
  if (data.url) {
    console.log(`Checkout URL: ${data.url}`)
    console.log('Complete payment to add credits.')
  }
})

credits.command('fund').description('Fund shielded credits from pool').action(() => {
  console.log('Shielded credit funding requires integration with the VAnchor pool.')
  console.log('See: https://docs.tangle.tools/privacy/funding')
})

// ── keys ──

const keys = program.command('keys').description('API key management')

// The account service keeps the keys. A key manages only the keys made with it, not the whole account.
keys.command('create').description('Create an API key under the one you are logged in with').argument('<name>').action(async (name) => {
  const { key } = await getClient().createKey({ name })
  console.log(`Key created: ${key}\nSave this — shown once only.`)
})

keys.command('list').description('List the keys made with the one you are logged in with').action(async () => {
  const made = await getClient().keys()
  for (const key of made) console.log(`  ${key.id}  ${key.name.padEnd(20)} ${key.keyPrefix}`)
  if (!made.length) console.log('No keys.')
})

function reportError(e: unknown) {
  console.error('Error:', e instanceof Error ? e.message : e)
  if (e instanceof TCloudError && e.status === 402) console.error('Add credits: tcloud credits add <amount>')
}

// Every command fails here, so a script can rely on the exit code.
program.parseAsync().catch((e: unknown) => {
  reportError(e)
  process.exitCode = 1
})
