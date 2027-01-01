import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { TCloudClient } from '@tangle-network/tcloud'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TangleToolProvider } from '../src/tool-provider'

let server: Server, tools: TangleToolProvider

// The prompt names how the job ends. Every job is still running when it is accepted.
describe('video and avatar jobs of the Tangle tool', () => {
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = raw ? JSON.parse(raw) : {}
      const answer = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const status = req.url!.split('/').at(-1)!
      if (req.method === 'POST' && req.url === '/v1/videos') return answer({ id: body.prompt, status: 'processing' })
      if (req.method === 'POST' && req.url === '/v1/avatar/generate') return answer({ job_id: body.avatar_id, status: 'queued' })
      if (req.url!.startsWith('/v1/videos/')) return answer({ id: status, status, url: status === 'completed' ? 'https://cdn.example/v.mp4' : undefined, error: status === 'failed' ? 'The model refused the prompt' : undefined })
      if (req.url!.startsWith('/v1/avatar/jobs/')) return answer({ job_id: status, status, result: status === 'completed' ? { video_url: 'https://cdn.example/a.mp4', duration_seconds: 4, format: 'mp4' } : undefined })
      res.writeHead(404).end('{}')
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    tools = new TangleToolProvider(new TCloudClient({ baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: 'sk-tan-example' }))
  })
  afterAll(() => { server.close() })

  it('waits for the finished file', async () => {
    expect(await tools.execute('video', { prompt: 'completed' })).toEqual({ type: 'video', data: { id: 'completed', status: 'completed', url: 'https://cdn.example/v.mp4' } })
    expect(await tools.execute('avatar', { avatar_id: 'completed', audio_url: 'https://cdn.example/a.mp3' })).toEqual({ type: 'avatar', data: { video_url: 'https://cdn.example/a.mp4', duration: 4, format: 'mp4' } })
  })

  it('passes on why a job failed', async () => {
    await expect(tools.execute('video', { prompt: 'failed' })).rejects.toThrow('The model refused the prompt')
  })

  // These two states used to be asked about for five minutes and then called a timeout.
  it.each(['cancelled', 'expired'])('stops at once when a job is %s', async (state) => {
    await expect(tools.execute('video', { prompt: state })).rejects.toThrow(`Video job ${state} ${state}`)
  })
})
