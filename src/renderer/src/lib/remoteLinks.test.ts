// Remote render and outputs design §7.8: a path printed in a remote session is resolved on the Runtime, against the
// registered project that holds the session, and only by a Runtime that has the command.
import { describe, it, expect, vi } from 'vitest'
import { remoteLinkResolver } from './remoteLinks'

const caps = ['remote.files-link']

describe('remoteLinkResolver', () => {
  it('has no resolver without the capability or outside every project', () => {
    expect(remoteLinkResolver({ runtimeId: 'rt', capabilities: [], projectId: 'p1', cwd: '/w' })).toBeNull()
    expect(remoteLinkResolver({ runtimeId: 'rt', capabilities: undefined, projectId: 'p1', cwd: '/w' })).toBeNull()
    expect(remoteLinkResolver({ runtimeId: 'rt', capabilities: caps, projectId: null, cwd: '/w' })).toBeNull()
  })
  it('asks the Runtime with the folder, and without one when there is none', async () => {
    const call = vi.fn(async () => ({ status: 200, body: { rel: 'out/a.mp4' } }))
    expect(await remoteLinkResolver({ runtimeId: 'rt', capabilities: caps, projectId: 'p1', cwd: '/w/out', call })!('a.mp4')).toBe('out/a.mp4')
    expect(call).toHaveBeenLastCalledWith('rt', 'files-link', { root: 'p1', cwd: '/w/out', target: 'a.mp4' })
    await remoteLinkResolver({ runtimeId: 'rt', capabilities: caps, projectId: 'p1', cwd: null, call })!('a.mp4')
    expect(call).toHaveBeenLastCalledWith('rt', 'files-link', { root: 'p1', target: 'a.mp4' })
  })
  it('a null answer, a refusal and a failed call are all a miss', async () => {
    for (const call of [
      async () => ({ status: 200, body: { rel: null } }),
      async () => ({ status: 403, body: {} }),
      async () => ({ status: 200, body: null }),
      async () => ({ status: 200, body: { rel: 7 } }),
      async () => ({ status: 200, body: { rel: '' } }),
      async () => {
        throw new Error('x')
      }
    ])
      expect(await remoteLinkResolver({ runtimeId: 'rt', capabilities: caps, projectId: 'p1', cwd: null, call })!('a.mp4')).toBeNull()
  })
  it('an empty target is not asked about', async () => {
    const call = vi.fn(async () => ({ status: 200, body: { rel: 'x' } }))
    expect(await remoteLinkResolver({ runtimeId: 'rt', capabilities: caps, projectId: 'p1', cwd: null, call })!('')).toBeNull()
    expect(call).not.toHaveBeenCalled()
  })
})
