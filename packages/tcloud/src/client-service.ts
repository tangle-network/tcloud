import type { TCloudClient } from './client'
import type { ChatCompletionChunk } from './types'

export class TCloudError extends Error {
  constructor(public status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'TCloudError'
  }
}

/** The three shapes in which the services say what went wrong. */
export interface ErrorBody {
  error?: string | { message?: string; status?: unknown; code?: unknown }
  message?: string
}

export function serverError(status: number, body: ErrorBody | null, fallback: string): TCloudError {
  const said = typeof body?.error === 'string' ? body.error : body?.error?.message
  return new TCloudError(status, said || body?.message || fallback)
}

/** A failure inside a stream. The HTTP status was 200 by then, so the event itself may name the real one. */
function streamError(error: NonNullable<ErrorBody['error']>): TCloudError {
  const status = typeof error === 'string' ? NaN : Number(error.status ?? error.code)
  return serverError(status >= 400 && status <= 599 ? status : 502, { error }, 'The model stream failed')
}

/** Ask every `intervalMs` until there is an answer, or undefined when `timeoutMs` is over. */
export async function poll<T>(ask: () => Promise<T | undefined>, intervalMs: number, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const answer = await ask()
    if (answer !== undefined) return answer
    await new Promise(done => setTimeout(done, intervalMs))
  }
  return undefined
}

const MAX_SSE_LINE = 1_048_576

/**
 * The payload of every `data:` line of an event stream, `[DONE]` included.
 * A caller that stops early closes the connection, so the server can stop too.
 */
export async function* serverEvents(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buf += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true })
      if (buf.length > MAX_SSE_LINE) throw new TCloudError(502, 'SSE buffer overflow — server sent >1MB without newline')

      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const line of lines) {
        if (line.startsWith('data:')) yield line.slice(5).trim()
      }
      if (done) return
    }
  } catch (e) {
    // fetch reports a connection that broke in the middle as a TypeError.
    if (e instanceof TypeError) throw new TCloudError(502, 'The connection broke before the stream ended', { cause: e })
    throw e
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** The JSON of one event, or undefined when it holds none. */
export function eventJson<T>(data: string): T | undefined {
  try {
    return JSON.parse(data) as T
  } catch {
    return undefined
  }
}

/**
 * The chunks of a streamed chat answer. `[DONE]` or a `finish_reason` marks a whole answer;
 * an error event, a broken connection or an end without either throws. So do the finish reasons
 * `error` and `timeout`, which the Router and cli-bridge can send before `[DONE]` without an error event.
 */
export async function* chatChunks(res: Response): AsyncGenerator<ChatCompletionChunk> {
  let finished = false
  for await (const data of serverEvents(res)) {
    if (data === '[DONE]') return
    const chunk = eventJson<ChatCompletionChunk & ErrorBody>(data)
    if (!chunk) continue
    if (chunk.error) throw streamError(chunk.error)
    yield chunk
    const reasons = chunk.choices?.map(choice => choice.finish_reason) ?? []
    if (reasons.includes('error')) throw streamError({})
    if (reasons.includes('timeout')) throw streamError({ message: 'The model ran out of time', status: 504 })
    finished ||= reasons.some(reason => reason != null)
  }
  if (!finished) throw new TCloudError(502, 'The answer stopped before the model finished')
}

// The service methods run on the client itself. Derive their internal receiver
// from the implementation so transport helpers stay private on the public SDK.
type ServiceContext = Pick<TCloudClient, 'baseURL' | 'platformURL'> & {
  headers: TCloudClient['headers']
  _request: TCloudClient['_request']
  _fetch: TCloudClient['_fetch']
  _requestWithResponse: TCloudClient['_requestWithResponse']
  _requestMultipart: TCloudClient['_requestMultipart']
  _proxiedFetch: TCloudClient['_proxiedFetch']
}

export function defineService<T>(methods: T & ThisType<ServiceContext & T>): T {
  return methods
}
