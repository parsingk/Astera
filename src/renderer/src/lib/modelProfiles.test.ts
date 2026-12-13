import { afterEach, describe, expect, it, vi } from 'vitest'
import { modelProfilesSnapshot, reloadModelProfiles } from './modelProfiles'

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

// Fix round 2: whether the list has been read yet, so a form can tell a profile deleted since from a list not read yet
describe('the model profiles cache: loaded', () => {
  it('is false until the first read that succeeds, and stays true after a failed one', async () => {
    vi.resetModules()
    const fresh = await import('./modelProfiles')
    expect(fresh.modelProfilesSnapshot().loaded).toBe(false)
    withApi(async () => ({ ok: false, code: 'HOST_NOT_RUNNING', message: 'x' }))
    await fresh.reloadModelProfiles()
    expect(fresh.modelProfilesSnapshot().loaded).toBe(false)
    withApi(async () => ({ ok: true, body: { profiles: [], allowedEndpoints: [] } }))
    await fresh.reloadModelProfiles()
    expect(fresh.modelProfilesSnapshot()).toEqual({ profiles: [], allowedEndpoints: [], loaded: true })
    withApi(async () => {
      throw new Error('ipc')
    })
    await fresh.reloadModelProfiles()
    expect(fresh.modelProfilesSnapshot().loaded).toBe(true)
  })

  it('is true once a screen hands over what it read', async () => {
    vi.resetModules()
    const fresh = await import('./modelProfiles')
    fresh.publishModelProfiles({ profiles: [], allowedEndpoints: [] })
    expect(fresh.modelProfilesSnapshot().loaded).toBe(true)
    expect(modelProfilesSnapshot).toBeTypeOf('function')
  })
})
