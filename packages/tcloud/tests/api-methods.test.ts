import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TCloudClient, TCloudError } from '../src/client'

function mockFetch(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: new Headers(),
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response)
}

describe('models()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('returns model list from data field', async () => {
    const models = [
      { id: 'gpt-4o', name: 'GPT-4o', context_length: 128000, pricing: { prompt: '0.005', completion: '0.015' } },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', context_length: 200000, pricing: { prompt: '0.003', completion: '0.015' } },
    ]
    globalThis.fetch = mockFetch({ data: models })
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.models()
    expect(result).toEqual(models)
    expect(result).toHaveLength(2)
  })

  it('calls GET /models', async () => {
    const fn = mockFetch({ data: [] })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.models()
    expect(fn.mock.calls[0][0]).toBe('https://router.tangle.tools/v1/models')
  })

  it('throws on error', async () => {
    globalThis.fetch = mockFetch({}, 500)
    const client = new TCloudClient({ apiKey: 'sk-tan-test', retry: false })
    await expect(client.models()).rejects.toThrow(TCloudError)
  })
})

describe('searchModels()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('filters models by query', async () => {
    const models = [
      { id: 'gpt-4o', name: 'GPT-4o', context_length: 128000, pricing: { prompt: '0.005', completion: '0.015' } },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet', context_length: 200000, pricing: { prompt: '0.003', completion: '0.015' } },
    ]
    globalThis.fetch = mockFetch({ data: models })
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.searchModels('claude')
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe('claude-sonnet-4-5')
  })

  it('is case-insensitive', async () => {
    const models = [
      { id: 'GPT-4o', name: 'GPT-4o', context_length: 128000, pricing: { prompt: '0.005', completion: '0.015' } },
    ]
    globalThis.fetch = mockFetch({ data: models })
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.searchModels('gpt')
    expect(result).toHaveLength(1)
  })
})

describe('estimateCost()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('prices input and output tokens from the catalog entry of the requested model', async () => {
    const fetch = mockFetch({ data: [
      { id: 'other-model', name: 'Other', context_length: 8_000, pricing: { prompt: '1', completion: '1' } },
      { id: 'priced-model', name: 'Priced', context_length: 8_000, pricing: { prompt: '0.000002', completion: '0.00001' } },
    ] })
    globalThis.fetch = fetch
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const cost = await client.estimateCost({ model: 'priced-model', inputTokens: 1_000, outputTokens: 500 })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://router.tangle.tools/v1/models'])
    expect(cost.inputCost).toBeCloseTo(0.002, 12)
    expect(cost.outputCost).toBeCloseTo(0.005, 12)
    expect(cost.total).toBeCloseTo(0.007, 12)
  })
})

describe('operators()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('calls /api/operators at root (not /v1)', async () => {
    const fn = mockFetch({ operators: [], stats: {} })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.operators()
    expect(fn.mock.calls[0][0]).toBe('https://router.tangle.tools/api/operators')
  })
})

describe('credits()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('calls id.tangle.tools /v1/billing/balance and unwraps { data }', async () => {
    const fn = mockFetch({ data: { balance: 100, transactions: [] } })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.credits()
    expect(result.balance).toBe(100)
    expect(fn.mock.calls[0][0]).toBe('https://id.tangle.tools/v1/billing/balance')
  })
})

describe('addCredits()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('posts amount to id.tangle.tools /v1/billing/topup and returns checkout URL', async () => {
    const fn = mockFetch({ data: { url: 'https://checkout.stripe.com/xyz' } })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.addCredits(50)
    expect(result.url).toBe('https://checkout.stripe.com/xyz')
    expect(fn.mock.calls[0][0]).toBe('https://id.tangle.tools/v1/billing/topup')
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.amount).toBe(50)
  })
})

describe('API key management', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('createKey() posts to id.tangle.tools /v1/keys and unwraps { data }', async () => {
    const fn = mockFetch({ data: { key: 'sk-tan-new', id: 'key-1' } })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.createKey({ name: 'sandbox-prod' })
    expect(result.key).toBe('sk-tan-new')
    expect(fn.mock.calls[0][0]).toBe('https://id.tangle.tools/v1/keys')
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.name).toBe('sandbox-prod')
  })

  it('keys() fetches id.tangle.tools /v1/keys and unwraps { data }', async () => {
    const fn = mockFetch({ data: [{ id: 'k1', name: 'test', prefix: 'sk-tan-te', createdAt: '2024-01-01', lastUsedAt: null }] })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    const result = await client.keys()
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('test')
    expect(fn.mock.calls[0][0]).toBe('https://id.tangle.tools/v1/keys')
  })

  it('revokeKey() deletes id.tangle.tools /v1/keys/:id', async () => {
    const fn = mockFetch({})
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.revokeKey('key-1')
    expect(fn.mock.calls[0][0]).toBe('https://id.tangle.tools/v1/keys/key-1')
    expect(fn.mock.calls[0][1].method).toBe('DELETE')
  })
})

describe('embeddings()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends correct payload', async () => {
    const fn = mockFetch({ object: 'list', data: [{ object: 'embedding', embedding: [0.1, 0.2], index: 0 }], model: 'text-embedding-3-small', usage: { prompt_tokens: 5, total_tokens: 5 } })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.embeddings({ input: 'hello world' })
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.model).toBe('text-embedding-3-small')
    expect(body.input).toBe('hello world')
  })

  it('accepts array input', async () => {
    const fn = mockFetch({ object: 'list', data: [], model: 'text-embedding-3-small', usage: { prompt_tokens: 0, total_tokens: 0 } })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.embeddings({ input: ['a', 'b'], model: 'custom-embed' })
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.input).toEqual(['a', 'b'])
    expect(body.model).toBe('custom-embed')
  })
})

describe('imageGenerate()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends image generation request', async () => {
    const fn = mockFetch({ created: 1, data: [{ url: 'https://example.com/img.png' }] })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.imageGenerate({ prompt: 'a cat', size: '1024x1024', quality: 'hd' })
    const [url, init] = fn.mock.calls[0]
    expect(url).toBe('https://router.tangle.tools/v1/images/generations')
    const body = JSON.parse(init.body)
    expect(body.prompt).toBe('a cat')
    expect(body.size).toBe('1024x1024')
    expect(body.quality).toBe('hd')
  })
})

describe('imagesEdit()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends multipart image edit request', async () => {
    const fn = mockFetch({ created: 1, data: [{ url: 'https://example.com/edit.png' }] })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.imagesEdit({
      prompt: 'make it cinematic',
      image: { data: 'aGVsbG8=', mediaType: 'image/png', filename: 'input.png' },
      size: '1024x1024',
    })
    const [url, init] = fn.mock.calls[0]
    expect(url).toBe('https://router.tangle.tools/v1/images/edits')
    expect(init.body).toBeInstanceOf(FormData)
    const form = init.body as FormData
    expect(form.get('prompt')).toBe('make it cinematic')
    expect(form.get('model')).toBe('gpt-image-2')
    expect(form.get('size')).toBe('1024x1024')
    expect(form.getAll('image[]')).toHaveLength(1)
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })
})

describe('rerank()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends rerank request', async () => {
    const fn = mockFetch({ results: [{ index: 0, relevance_score: 0.95 }] })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.rerank({ query: 'best pizza', documents: ['pizza recipe', 'car manual'], top_n: 1 })
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.query).toBe('best pizza')
    expect(body.documents).toHaveLength(2)
    expect(body.top_n).toBe(1)
  })
})

describe('speech()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('calls /audio/speech', async () => {
    const fn = mockFetch({})
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.speech({ input: 'hello', voice: 'nova' })
    expect(fn.mock.calls[0][0]).toBe('https://router.tangle.tools/v1/audio/speech')
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.input).toBe('hello')
    expect(body.voice).toBe('nova')
  })
})

describe('search()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('calls /search with provider, recency, and domain filters', async () => {
    const response = {
      id: 'search_123',
      object: 'search.result',
      provider: 'exa',
      model: 'exa',
      query: 'rain docs',
      data: [{ title: 'Rain', url: 'https://docs.rain.xyz', snippet: 'Docs' }],
      citations: ['https://docs.rain.xyz'],
      usage: { billed_cost: 0.002 },
    }
    const fn = mockFetch(response)
    globalThis.fetch = fn
    const client = new TCloudClient({
      apiKey: 'sk-tan-test',
      baseURL: 'https://router.test/v1',
      retry: false,
    })

    const result = await client.search({
      query: 'rain docs',
      provider: 'exa',
      maxResults: 3,
      searchRecency: 'week',
      includeDomains: ['docs.rain.xyz'],
      excludeDomains: ['example.com'],
    })

    expect(result).toEqual(response)
    expect(fn.mock.calls[0][0]).toBe('https://router.test/v1/search')
    expect(fn.mock.calls[0][1].method).toBe('POST')
    expect(fn.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-tan-test')
    expect(JSON.parse(fn.mock.calls[0][1].body)).toEqual({
      query: 'rain docs',
      provider: 'exa',
      maxResults: 3,
      searchRecency: 'week',
      includeDomains: ['docs.rain.xyz'],
      excludeDomains: ['example.com'],
    })
  })
})

describe('research()', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('calls /research with provider, effort, and output schema', async () => {
    const outputSchema = { type: 'object', properties: { answer: { type: 'string' } } }
    const response = {
      id: 'research_123',
      object: 'research.result',
      provider: 'you',
      query: 'state of WebGPU',
      answer: 'WebGPU shipped in Chrome 113.',
      results: [{ title: 'WebGPU', url: 'https://gpuweb.github.io' }],
      citations: ['https://gpuweb.github.io'],
      usage: { billed_cost: 0.05 },
    }
    const fn = mockFetch(response)
    globalThis.fetch = fn
    const client = new TCloudClient({
      apiKey: 'sk-tan-test',
      baseURL: 'https://router.test/v1',
      retry: false,
    })

    const result = await client.research({
      query: 'state of WebGPU',
      provider: 'you',
      effort: 'deep',
      outputSchema,
    })

    expect(result).toEqual(response)
    expect(fn.mock.calls[0][0]).toBe('https://router.test/v1/research')
    expect(fn.mock.calls[0][1].method).toBe('POST')
    expect(fn.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-tan-test')
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.query).toBe('state of WebGPU')
    expect(body.provider).toBe('you')
    expect(body.effort).toBe('deep')
    expect(body.outputSchema).toEqual(outputSchema)
  })
})

describe('video generation', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('sends provider-specific video parameters', async () => {
    const fn = mockFetch({ id: 'orv_job', status: 'pending' })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.videoGenerate({
      provider: 'kling',
      model: 'kling-v2-master',
      prompt: 'product reveal',
      duration: 5,
      resolution: '720p',
      aspect_ratio: '16:9',
      image_url: 'https://cdn.example.com/frame.png',
      generate_audio: true,
    })

    expect(fn.mock.calls[0][0]).toBe('https://router.tangle.tools/v1/videos')
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body).toMatchObject({
      provider: 'kling',
      model: 'kling-v2-master',
      prompt: 'product reveal',
      duration: 5,
      resolution: '720p',
      aspect_ratio: '16:9',
      image_url: 'https://cdn.example.com/frame.png',
      generate_audio: true,
    })
  })

  it('polls video jobs by path id', async () => {
    const fn = mockFetch({ id: 'orv_job', status: 'completed' })
    globalThis.fetch = fn
    const client = new TCloudClient({ apiKey: 'sk-tan-test' })
    await client.videoStatus('orv_job')
    expect(fn.mock.calls[0][0]).toBe('https://router.tangle.tools/v1/videos/orv_job')
  })
})

describe('API key env fallback', () => {
  let originalFetch: typeof globalThis.fetch
  const originalTangle = process.env.TANGLE_API_KEY
  const originalTcloud = process.env.TCLOUD_API_KEY

  beforeEach(() => {
    originalFetch = globalThis.fetch
    delete process.env.TANGLE_API_KEY
    delete process.env.TCLOUD_API_KEY
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    if (originalTangle !== undefined) process.env.TANGLE_API_KEY = originalTangle
    else delete process.env.TANGLE_API_KEY
    if (originalTcloud !== undefined) process.env.TCLOUD_API_KEY = originalTcloud
    else delete process.env.TCLOUD_API_KEY
  })

  it('reads apiKey from TANGLE_API_KEY env (canonical)', async () => {
    process.env.TANGLE_API_KEY = 'sk-tan-from-tangle-env'
    const fn = mockFetch({ data: [] })
    globalThis.fetch = fn
    const client = new TCloudClient({})
    await client.models()
    const headers = fn.mock.calls[0][1]?.headers
    expect(headers?.['Authorization']).toBe('Bearer sk-tan-from-tangle-env')
  })

  it('falls back to TCLOUD_API_KEY for backwards compatibility', async () => {
    process.env.TCLOUD_API_KEY = 'sk-tan-from-tcloud-env'
    const fn = mockFetch({ data: [] })
    globalThis.fetch = fn
    const client = new TCloudClient({})
    await client.models()
    const headers = fn.mock.calls[0][1]?.headers
    expect(headers?.['Authorization']).toBe('Bearer sk-tan-from-tcloud-env')
  })

  it('prefers TANGLE_API_KEY when both are set', async () => {
    process.env.TANGLE_API_KEY = 'sk-tan-canonical'
    process.env.TCLOUD_API_KEY = 'sk-tan-legacy'
    const fn = mockFetch({ data: [] })
    globalThis.fetch = fn
    const client = new TCloudClient({})
    await client.models()
    const headers = fn.mock.calls[0][1]?.headers
    expect(headers?.['Authorization']).toBe('Bearer sk-tan-canonical')
  })
})
