import { afterEach, describe, expect, it, vi } from 'vitest'
import { reloadModelProfiles } from './modelProfiles'

type Api = { modelProfiles: { list: () => Promise<unknown> } }
const withApi = (list: () => Promise<unknown>): void => {
  ;(globalThis as unknown as { window: { api: Api } }).window = { api: { modelProfiles: { list } } } as never
}

afterEach(() => vi.restoreAllMocks())

describe('the model profiles cache', () => {
  it('reads once for callers that ask at the same time', async () => {
    const list = vi.fn(async () => ({ ok: true, body: { profiles: [{ id: 'mp_1' }], allowedEndpoints: ['http://a.lan:11434'] } }))
    withApi(list)
    await Promise.all([reloadModelProfiles(), reloadModelProfiles()])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('keeps the last list when a read fails', async () => {
    withApi(async () => ({ ok: true, body: { profiles: [{ id: 'mp_1' }], allowedEndpoints: [] } }))
    await reloadModelProfiles()
    withApi(async () => ({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }))
    await expect(reloadModelProfiles()).resolves.toBeUndefined()
    withApi(async () => {
      throw new Error('ipc')
    })
    await expect(reloadModelProfiles()).resolves.toBeUndefined()
  })
})
