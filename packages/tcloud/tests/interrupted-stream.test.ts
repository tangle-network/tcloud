import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TCloudClient, TCloudError } from '../src/client'

/** What the local server does with one request: it writes events and ends, breaks or keeps the connection. */
type Turn = (res: ServerResponse) => void

const say = (res: ServerResponse, content: string, finish_reason: string | null = null) =>
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`)

let server: Server, url: string, turns: Turn[]
let requests: { session: unknown; message: string }[]

async function read(stream: AsyncIterable<string>): Promise<{ text: string; error?: unknown }> {
  let text = ''
  try {
    for await (const part of stream) text += part
    return { text }
  } catch (error) {
    return { text, error }
  }
}

describe('a streamed answer over a real connection', () => {
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let body = ''
      for await (const part of req) body += part
      const { session_id, messages } = JSON.parse(body)
      requests.push({ session: session_id, message: messages.at(-1).content })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      turns.shift()!(res)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  beforeEach(() => { turns = []; requests = [] })
  afterAll(() => { server.closeAllConnections(); server.close() })

  const client = () => TCloudClient.fromCliBridge({ url, bearer: 'test' })
  const session = () => client().bridge({ harness: 'claude-code', resume: 'ticket-7' })

  it('reports a broken connection, keeps what arrived, and continues the same session', async () => {
    turns = [
      (res) => { say(res, 'one '); say(res, 'two '); setTimeout(() => res.socket!.destroy(), 50) },
      (res) => { say(res, 'three', 'stop'); res.end('data: [DONE]\n\n') },
    ]
    const conversation = session()

    const cut = await read(conversation.stream('count to three'))
    expect(cut.text).toBe('one two ')
    expect(cut.error).toBeInstanceOf(TCloudError)
    expect(cut.error).toMatchObject({ status: 502, message: 'The connection broke before the stream ended' })
    // A half answer is never asked for again behind the caller's back.
    expect(requests).toHaveLength(1)

    expect(await read(conversation.stream('go on'))).toEqual({ text: 'three' })
    expect(requests).toEqual([
      { session: 'ticket-7', message: 'count to three' },
      { session: 'ticket-7', message: 'go on' },
    ])
  })

  it('does not take an answer that just stops for a whole one', async () => {
    turns = [(res) => { say(res, 'The total is '); res.end() }]
    const { text, error } = await read(client().askStream('add it up'))
    expect(text).toBe('The total is ')
    expect(error).toMatchObject({ name: 'TCloudError', status: 502, message: 'The answer stopped before the model finished' })
  })

  it.each([
    ['its own status', { message: 'Out of credit', code: 402 }, 402],
    ['no status', { message: 'Out of credit', code: 'stream_incomplete' }, 502],
  ])('throws the error the server sends inside the stream, with %s', async (_name, sent, status) => {
    turns = [(res) => { say(res, 'Hel'); res.end(`data: ${JSON.stringify({ error: sent })}\n\ndata: [DONE]\n\n`) }]
    const { text, error } = await read(client().askStream('hi'))
    expect(text).toBe('Hel')
    expect(error).toMatchObject({ name: 'TCloudError', status, message: 'Out of credit' })
  })

  // The Router and cli-bridge end a failed run this way when they have no reason to report.
  it.each([
    ['error', 502, 'The model stream failed'],
    ['timeout', 504, 'The model ran out of time'],
  ])('takes the finish reason "%s" for a failure, and keeps the text that came with it', async (reason, status, message) => {
    turns = [(res) => { say(res, 'half '); say(res, 'of it', reason); res.end('data: [DONE]\n\n') }]
    const { text, error } = await read(client().askStream('hi'))
    expect(text).toBe('half of it')
    expect(error).toMatchObject({ name: 'TCloudError', status, message })
  })

  it.each([
    ['[DONE] without a finish reason', (res: ServerResponse) => { say(res, 'whole'); res.end('data: [DONE]') }],
    ['a finish reason without [DONE]', (res: ServerResponse) => { say(res, 'whole', 'stop'); res.end() }],
  ])('accepts %s as the end', async (_name, turn) => {
    turns = [turn]
    expect(await read(client().askStream('hi'))).toEqual({ text: 'whole' })
  })

  it('closes the connection when the caller stops reading', async () => {
    let closed!: () => void
    const connectionClosed = new Promise<void>((done) => { closed = done })
    turns = [(res) => { res.on('close', closed); say(res, 'first ') }]
    for await (const part of client().askStream('a long story')) {
      expect(part).toBe('first ')
      break
    }
    await connectionClosed
  })
})
