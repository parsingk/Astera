import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { checkOllamaProfile, listOllamaModels, ollamaFailureSentence, type OllamaDeps } from './ollama'

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
const servers: http.Server[] = []
const seen: string[] = []

async function serve(handler: Handler): Promise<string> {
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => handler(req, res, body))
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const json = (res: http.ServerResponse, v: unknown, status = 200): void => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(v))
}

const deps: OllamaDeps = { fetch, lookup: async () => ['127.0.0.1'], timeoutMs: 1000 }
const profile = (baseUrl: string, modelId: string) => ({ modelId, endpoint: { baseUrl }, modelProviderId: 'ollama' })

afterEach(async () => {
  seen.length = 0
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()) })))
})

describe('listOllamaModels', () => {
  it('lists the models of /api/tags', async () => {
    const url = await serve((_q, res) => json(res, { models: [{ name: 'gpt-oss:20b' }, { name: 'qwen3:4b' }] }))
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: true, models: ['gpt-oss:20b', 'qwen3:4b'] })
    expect(seen).toEqual(['GET /api/tags'])
  })

  it('treats a 302 as a redirect and does not request the Location', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/api/tags') { res.writeHead(302, { location: '/elsewhere' }); res.end() } else json(res, {})
    })
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'redirect' })
    expect(seen).toEqual(['GET /api/tags'])
  })

  it('gives unreachable for a closed port', async () => {
    const url = await serve(() => undefined)
    await new Promise<void>((r) => servers.pop()!.close(() => r()))
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('gives unreachable when the server does not answer in time', async () => {
    const url = await serve(() => undefined)
    expect(await listOllamaModels(url, [], { ...deps, timeoutMs: 150 })).toEqual({ ok: false, reason: 'unreachable' })
  })

  it('gives bad-answer for non-JSON, a wrong shape and a non-2xx status', async () => {
    let mode = 0
    const url = await serve((_q, res) => {
      if (mode === 0) { res.writeHead(200); res.end('<html>') }
      else if (mode === 1) json(res, { models: 'x' })
      else json(res, { error: 'boom' }, 500)
    })
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'bad-answer' })
    mode = 1
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'bad-answer' })
    mode = 2
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'bad-answer' })
  })

  // Final review M4: the Host reads at most 2 MiB of an answer; a larger one is a failure of its own, never buffered whole
  it('gives too-large for an answer over 2 MiB, with or without its length, and reads one just under it', async () => {
    const MiB = 1024 * 1024
    /** A /api/tags answer of about `bytes`, its padding in one model's name. */
    const tags = (bytes: number): string => JSON.stringify({ models: [{ name: 'x'.repeat(bytes - 24) }] })
    let mode = 0
    const url = await serve((_q, res) => {
      const body = tags(mode === 2 ? 2 * MiB - 64 : 2 * MiB + 64)
      if (mode === 0) { res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }); res.end(body) }
      else if (mode === 1) {
        // No length: sent in chunks, as a stream
        res.writeHead(200, { 'content-type': 'application/json' })
        for (let i = 0; i < body.length; i += 64 * 1024) res.write(body.slice(i, i + 64 * 1024))
        res.end()
      } else json(res, JSON.parse(body))
    })
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'too-large' })
    mode = 1
    expect(await listOllamaModels(url, [], deps)).toEqual({ ok: false, reason: 'too-large' })
    mode = 2
    const under = await listOllamaModels(url, [], deps)
    expect(under.ok && under.models[0].length).toBeGreaterThan(MiB)
    expect(ollamaFailureSentence('too-large')).toBe("the Ollama's answer was larger than Astera reads")
  })

  it('returns the refusal and makes no request for a refused endpoint', async () => {
    const url = await serve((_q, res) => json(res, { models: [] }))
    const port = new URL(url).port
    const meta = await listOllamaModels(`http://169.254.169.254:${port}`, [], deps)
    expect(meta).toEqual({ ok: false, reason: 'link-local' })
    const pub = await listOllamaModels(`http://x.example:${port}`, [], { ...deps, lookup: async () => ['8.8.8.8'] })
    expect(pub).toEqual({ ok: false, reason: 'not-allowed' })
    expect(seen).toEqual([])
  })
})

describe('checkOllamaProfile', () => {
  const tags = { models: [{ name: 'llama3:latest' }, { name: 'gpt-oss:20b' }] }

  it('gives model-missing when the id is not listed', async () => {
    const url = await serve((_q, res) => json(res, tags))
    expect(await checkOllamaProfile(profile(url, 'nope'), [], deps)).toEqual({ ok: false, reason: 'model-missing' })
    expect(await checkOllamaProfile(profile(url, 'gpt-oss'), [], deps)).toEqual({ ok: false, reason: 'model-missing' })
  })

  it('matches an id without a tag to name:latest and shows that name', async () => {
    let shown = ''
    const url = await serve((req, res, body) => {
      if (req.url === '/api/tags') json(res, tags)
      else { shown = body; json(res, { capabilities: ['completion', 'tools'] }) }
    })
    expect(await checkOllamaProfile(profile(url, 'llama3'), [], deps)).toEqual({ ok: true })
    expect(JSON.parse(shown)).toEqual({ model: 'llama3:latest' })
  })

  it('gives no-tools without the tools capability, ok with it', async () => {
    let caps = ['completion']
    const url = await serve((req, res) => (req.url === '/api/tags' ? json(res, tags) : json(res, { capabilities: caps })))
    expect(await checkOllamaProfile(profile(url, 'gpt-oss:20b'), [], deps)).toEqual({ ok: false, reason: 'no-tools' })
    caps = ['completion', 'tools']
    expect(await checkOllamaProfile(profile(url, 'gpt-oss:20b'), [], deps)).toEqual({ ok: true })
  })

  it('gives too-large when /api/show answers over 2 MiB', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/api/tags') json(res, { models: [{ name: 'gpt-oss:20b' }] })
      else json(res, { capabilities: ['tools'], license: 'x'.repeat(2 * 1024 * 1024) })
    })
    expect(await checkOllamaProfile(profile(url, 'gpt-oss:20b'), [], deps)).toEqual({ ok: false, reason: 'too-large' })
  })

  it('returns the refusal with no request for a refused endpoint', async () => {
    const url = await serve((_q, res) => json(res, tags))
    const port = new URL(url).port
    expect(await checkOllamaProfile(profile(`http://169.254.169.254:${port}`, 'llama3'), [], deps)).toEqual({ ok: false, reason: 'link-local' })
    expect(seen).toEqual([])
  })
})
