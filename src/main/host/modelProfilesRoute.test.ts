import { describe, it, expect } from 'vitest'
import { createModelProfilesRoute } from './modelProfilesRoute'

type Sent = { cmd: string; args: Record<string, unknown>; sessionId: string; timeoutMs?: number }

const host = () => {
  const sent: Sent[] = []
  const route = createModelProfilesRoute({
    call: async (m) => {
      sent.push(m)
      return { status: 200, body: {} }
    }
  })
  return { route, sent }
}

describe('the model profiles route', () => {
  it('sends each method as its Host command, as the app with no session', async () => {
    const { route, sent } = host()
    await route.list()
    await route.create({ name: 'Qwen', modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434', allowInCollaboration: true })
    await route.update('mp_1', { modelId: 'qwen3:8b' })
    await route.archive('mp_1')
    await route.restore('mp_1')
    await route.models('http://127.0.0.1:11434')
    await route.check({ id: 'mp_1' })
    await route.check({ baseUrl: 'http://127.0.0.1:11434', modelId: 'qwen3:4b' })
    await route.setEndpoints(['http://gpu.lan:11434'])
    expect(sent.map(({ cmd, args, sessionId }) => ({ cmd, args, sessionId }))).toEqual([
      { cmd: 'model-profiles-list', args: {}, sessionId: '' },
      { cmd: 'model-profiles-create', args: { name: 'Qwen', modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434', allowInCollaboration: true }, sessionId: '' },
      { cmd: 'model-profiles-update', args: { id: 'mp_1', modelId: 'qwen3:8b' }, sessionId: '' },
      { cmd: 'model-profiles-archive', args: { id: 'mp_1' }, sessionId: '' },
      { cmd: 'model-profiles-restore', args: { id: 'mp_1' }, sessionId: '' },
      { cmd: 'model-profiles-models', args: { baseUrl: 'http://127.0.0.1:11434' }, sessionId: '' },
      { cmd: 'model-profiles-check', args: { id: 'mp_1' }, sessionId: '' },
      { cmd: 'model-profiles-check', args: { baseUrl: 'http://127.0.0.1:11434', modelId: 'qwen3:4b' }, sessionId: '' },
      { cmd: 'model-profiles-endpoints-set', args: { endpoints: ['http://gpu.lan:11434'] }, sessionId: '' }
    ])
  })

  it('returns what the Host answered', async () => {
    const route = createModelProfilesRoute({ call: async () => ({ status: 424, body: { code: 'MODEL_PROFILE_CHECK_FAILED' } }) })
    expect(await route.models('http://x')).toMatchObject({ ok: false, code: 'MODEL_PROFILE_CHECK_FAILED' })
  })
})
