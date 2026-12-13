// Model profiles: the Host's model-profiles commands. The app changes them, any caller reads them, and only `models` and
// `check` reach an Ollama (a fake one on 127.0.0.1 here), through the endpoint policy.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeFixture } from '../../core/testFixtures'
import { readModelProfiles } from '../../core/modelProfiles/store'
import type { OllamaDeps } from '../../core/modelProfiles/ollama'
import { createHostModelProfiles } from './commands'

const dirs: string[] = []
const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()) })))
  for (const d of dirs.splice(0)) await removeFixture(d)
})

async function ollama(models: Array<{ name: string; tools: boolean }>): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: models.map((m) => ({ name: m.name })) }))
      const asked = (JSON.parse(body) as { model: string }).model
      res.end(JSON.stringify({ capabilities: models.find((m) => m.name === asked)?.tools ? ['completion', 'tools'] : ['completion'] }))
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

type Role = 'app' | 'cli' | 'mcp'

async function rig(deps?: OllamaDeps) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-host-mp-'))
  dirs.push(root)
  const profileDir = path.join(root, 'profile')
  let clock = Date.parse('2026-12-13T10:00:00.000Z')
  const hub = createHostModelProfiles({
    profileDir,
    now: () => new Date(clock).toISOString(),
    ollama: deps ?? { fetch, lookup: async () => ['127.0.0.1'], timeoutMs: 1000 },
    log: () => {}
  })
  const call = (cmd: string, args: Record<string, unknown> = {}, extra: { role?: Role; agentRefusal?: string } = {}) => {
    const marks = { effects: 0 }
    return hub.command({ cmd, args, role: extra.role ?? 'app', ...(extra.agentRefusal ? { agentRefusal: extra.agentRefusal } : {}), marks }).then((r) => ({ ...r, marks }))
  }
  return { profileDir, call, advance: (ms: number) => (clock += ms) }
}

const profileOf = (r: { body: unknown }) => (r.body as { profile: Record<string, unknown> }).profile
const input = { name: 'Qwen', modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434' }

describe('the model profiles commands', () => {
  it('creates, lists and gets a profile by id and by name', async () => {
    const h = await rig()
    const made = await h.call('model-profiles-create', input)
    expect(made.status).toBe(200)
    expect(made.marks.effects).toBe(1)
    const p = profileOf(made)
    expect(p).toMatchObject({ name: 'Qwen', modelId: 'qwen3:4b', revision: 1, status: 'active', endpoint: { baseUrl: 'http://127.0.0.1:11434' } })
    expect(String(p.id)).toMatch(/^mp_[0-9a-f]{12}$/)
    const list = await h.call('model-profiles-list')
    expect(list.body).toEqual({ profiles: [p], allowedEndpoints: [] })
    expect(list.marks.effects).toBe(0)
    expect(profileOf(await h.call('model-profiles-get', { id: p.id }))).toEqual(p)
    expect(profileOf(await h.call('model-profiles-get', { id: 'qWEN' }))).toEqual(p)
    expect((await h.call('model-profiles-get', { id: 'nope' })).status).toBe(404)
    expect((await readModelProfiles(h.profileDir)).profiles).toEqual([p])
  })

  it('refuses a rejected input with 400 and its reason', async () => {
    const h = await rig()
    await h.call('model-profiles-create', input)
    const dup = await h.call('model-profiles-create', { ...input, name: 'qwen' })
    expect(dup.status).toBe(400)
    expect(dup.body).toMatchObject({ reason: 'name-taken' })
    expect((await h.call('model-profiles-create', { ...input, name: 'x', baseUrl: 'ftp://x' })).body).toMatchObject({ reason: 'url-invalid' })
    expect((await h.call('model-profiles-create', { name: 'x' })).status).toBe(400)
    expect((await h.call('model-profiles-create', { ...input, name: 7 })).status).toBe(400)
  })

  it('updates over the current fields, and the revision moves only when the model or endpoint does', async () => {
    const h = await rig()
    const p = profileOf(await h.call('model-profiles-create', input))
    h.advance(1000)
    const renamed = profileOf(await h.call('model-profiles-update', { id: 'Qwen', name: 'Qwen small' }))
    expect(renamed).toMatchObject({ id: p.id, name: 'Qwen small', modelId: 'qwen3:4b', revision: 1, createdAt: p.createdAt, updatedAt: '2026-12-13T10:00:01.000Z' })
    const moved = profileOf(await h.call('model-profiles-update', { id: p.id, modelId: 'qwen3:8b', allowInCollaboration: true }))
    expect(moved).toMatchObject({ revision: 2, modelId: 'qwen3:8b', allowInCollaboration: true, name: 'Qwen small' })
    const sameName = await h.call('model-profiles-update', { id: p.id, name: 'qwen small' })
    expect(sameName.status).toBe(200)
    await h.call('model-profiles-create', { ...input, name: 'Other' })
    const taken = await h.call('model-profiles-update', { id: p.id, name: 'other' })
    expect(taken.status).toBe(400)
    expect(taken.body).toMatchObject({ reason: 'name-taken' })
    expect((await h.call('model-profiles-update', { id: 'mp_000000000000', name: 'z' })).status).toBe(404)
  })

  it('archives and restores, keeping the revision', async () => {
    const h = await rig()
    const p = profileOf(await h.call('model-profiles-create', input))
    h.advance(1000)
    const archived = profileOf(await h.call('model-profiles-archive', { id: p.id }))
    expect(archived).toMatchObject({ status: 'archived', archivedAt: '2026-12-13T10:00:01.000Z', updatedAt: '2026-12-13T10:00:01.000Z', revision: 1 })
    h.advance(1000)
    const again = await h.call('model-profiles-archive', { id: p.id })
    expect(profileOf(again)).toEqual(archived)
    const restored = profileOf(await h.call('model-profiles-restore', { id: p.id }))
    expect(restored).toMatchObject({ status: 'active', updatedAt: '2026-12-13T10:00:02.000Z', revision: 1 })
    expect(restored).not.toHaveProperty('archivedAt')
    expect(profileOf(await h.call('model-profiles-restore', { id: p.id }))).toEqual(restored)
    expect((await h.call('model-profiles-archive', { id: 'nope' })).status).toBe(404)
  })

  it('keeps the allowed endpoints normalized', async () => {
    const h = await rig()
    const set = await h.call('model-profiles-endpoints-set', { endpoints: ['HTTP://Gpu.Lan:11434/', 'http://gpu.lan:11434'] })
    expect(set.status).toBe(200)
    expect((await h.call('model-profiles-list')).body).toMatchObject({ allowedEndpoints: ['http://gpu.lan:11434'] })
    const badOne = await h.call('model-profiles-endpoints-set', { endpoints: ['http://ok.lan', 'ftp://x'] })
    expect(badOne.status).toBe(400)
    expect(badOne.body).toMatchObject({ reason: 'url-invalid' })
    expect((await h.call('model-profiles-list')).body).toMatchObject({ allowedEndpoints: ['http://gpu.lan:11434'] })
    expect((await h.call('model-profiles-endpoints-set', { endpoints: 'x' })).status).toBe(400)
  })

  it('refuses changes and network commands to anyone but the app, and lets every caller read', async () => {
    const h = await rig()
    const p = profileOf(await h.call('model-profiles-create', input))
    for (const role of ['cli', 'mcp'] as const) {
      for (const cmd of ['model-profiles-create', 'model-profiles-update', 'model-profiles-archive', 'model-profiles-restore', 'model-profiles-endpoints-set', 'model-profiles-models', 'model-profiles-check']) {
        const r = await h.call(cmd, { ...input, id: p.id, endpoints: [] }, { role })
        expect(r.status, `${role} ${cmd}`).toBe(403)
        expect(r.marks.effects).toBe(0)
      }
      expect((await h.call('model-profiles-list', {}, { role })).status).toBe(200)
      expect((await h.call('model-profiles-get', { id: p.id }, { role })).status).toBe(200)
    }
    const shell = await h.call('model-profiles-create', { ...input, name: 'Agent' }, { role: 'cli', agentRefusal: 'an agent shell cannot' })
    expect(shell).toMatchObject({ status: 403, body: { error: 'an agent shell cannot' } })
    expect((await readModelProfiles(h.profileDir)).profiles).toHaveLength(1)
  })

  it('lists models and checks a profile through the injected Ollama', async () => {
    const url = await ollama([{ name: 'qwen3:4b', tools: true }, { name: 'plain:1b', tools: false }])
    const h = await rig()
    expect((await h.call('model-profiles-models', { baseUrl: url + '/' })).body).toEqual({ models: ['qwen3:4b', 'plain:1b'] })
    expect((await h.call('model-profiles-check', { baseUrl: url, modelId: 'qwen3:4b' })).body).toEqual({ ok: true })
    const noTools = await h.call('model-profiles-check', { baseUrl: url, modelId: 'plain:1b' })
    expect(noTools).toMatchObject({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'no-tools' } })
    expect(typeof (noTools.body as { error: unknown }).error).toBe('string')
    expect((await h.call('model-profiles-check', { baseUrl: url, modelId: 'gone:1b' })).body).toMatchObject({ reason: 'model-missing' })
    const p = profileOf(await h.call('model-profiles-create', { name: 'Q', modelId: 'qwen3:4b', baseUrl: url }))
    expect((await h.call('model-profiles-check', { id: p.id })).body).toEqual({ ok: true })
    expect((await h.call('model-profiles-check', { id: 'nope' })).status).toBe(404)
    expect((await h.call('model-profiles-models', { baseUrl: 'ftp://x' })).body).toMatchObject({ reason: 'url-invalid' })
    expect((await h.call('model-profiles-check', { baseUrl: 'nonsense', modelId: 'a' })).status).toBe(400)
  })

  it('answers 424 with the reason for an endpoint the policy refuses, without a request', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}'))
    const h = await rig({ fetch: fetchSpy as unknown as typeof fetch, lookup: async () => ['169.254.169.254'], timeoutMs: 500 })
    const r = await h.call('model-profiles-models', { baseUrl: 'http://metadata.example:11434' })
    expect(r).toMatchObject({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'link-local' } })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('never touches the Ollama deps to save, list or get', async () => {
    const boom = vi.fn(async () => {
      throw new Error('network')
    })
    const lookup = vi.fn(async () => ['127.0.0.1'])
    const h = await rig({ fetch: boom as unknown as typeof fetch, lookup, timeoutMs: 500 })
    const p = profileOf(await h.call('model-profiles-create', input))
    await h.call('model-profiles-update', { id: p.id, modelId: 'other:1b' })
    await h.call('model-profiles-list')
    await h.call('model-profiles-get', { id: p.id })
    await h.call('model-profiles-archive', { id: p.id })
    await h.call('model-profiles-endpoints-set', { endpoints: ['http://a.lan'] })
    expect(boom).not.toHaveBeenCalled()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('runs changes one at a time', async () => {
    const h = await rig()
    const made = await Promise.all(['A', 'B', 'C', 'D'].map((name) => h.call('model-profiles-create', { ...input, name })))
    expect(made.every((r) => r.status === 200)).toBe(true)
    expect((await readModelProfiles(h.profileDir)).profiles.map((p) => p.name)).toEqual(['A', 'B', 'C', 'D'])
  })
})
