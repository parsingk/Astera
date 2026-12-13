import { describe, expect, it } from 'vitest'
import { modelProfilesCommand } from './modelProfiles'

const host = (answer: { status: number; body: unknown }) => {
  const sent: Array<{ cmd: string; args: Record<string, unknown>; request: string | undefined }> = []
  return {
    sent,
    run: (cmd: string, args: Record<string, unknown>) =>
      modelProfilesCommand({
        cmd,
        args,
        request: 'req_1',
        call: async (c, a, request) => {
          sent.push({ cmd: c, args: a, request })
          return answer
        }
      })
  }
}

describe('astera model-profiles', () => {
  it('lists with model-profiles-list', async () => {
    const h = host({ status: 200, body: { profiles: [], allowedEndpoints: [] } })
    expect(await h.run('model-profiles-list', {})).toEqual({ status: 200, body: { profiles: [], allowedEndpoints: [] } })
    expect(h.sent).toEqual([{ cmd: 'model-profiles-list', args: {}, request: 'req_1' }])
  })

  it('shows with model-profiles-get by id or name and prints the profile itself', async () => {
    const h = host({ status: 200, body: { profile: { id: 'mp_1', name: 'Qwen' } } })
    expect(await h.run('model-profiles-show', { id: 'qwen' })).toEqual({ status: 200, body: { id: 'mp_1', name: 'Qwen' } })
    expect(h.sent).toEqual([{ cmd: 'model-profiles-get', args: { id: 'qwen' }, request: 'req_1' }])
  })

  it('passes a refusal through and refuses a missing or bare --id before sending', async () => {
    const h = host({ status: 404, body: { error: 'no model profile x' } })
    expect(await h.run('model-profiles-show', { id: 'x' })).toEqual({ status: 404, body: { error: 'no model profile x' } })
    expect(await h.run('model-profiles-show', {})).toMatchObject({ status: 400 })
    expect(await h.run('model-profiles-show', { id: true })).toMatchObject({ status: 400 })
    expect(h.sent).toHaveLength(1)
  })
})
