// Server markdown preview design: a server file's pictures come from its Runtime (files-image), never from this computer,
// and a picture that cannot be had shows its alt text without asking again on every render.
import { describe, expect, it, vi } from 'vitest'
import type { ServerAnswer, ServerImage, ServerSource } from './serverSource'
import { serverImages } from './serverImages'
import type { RemoteRoot } from './workspaceRoot'

const repo: RemoteRoot = { kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const failure = (status: number, code: string, offline = false): ServerAnswer<ServerImage> => ({ ok: false, failure: { status, code, message: '', offline } })

function setup(answer: ServerAnswer<ServerImage>, down = false) {
  const image = vi.fn(async (_rel: string) => answer)
  const source = { image } as unknown as ServerSource
  const images = serverImages(source, repo, 'linux', () => ({ down, lastReadAt: null, hostOff: false, disconnected: false }))
  return { image, images }
}

describe('server pictures', () => {
  it('serverImages asks files-image once and rejects on a 501, an offline link or an outside path, and asks nothing while the link is down', async () => {
    const ok = setup({ ok: true, value: { mime: 'image/png', size: 2, base64: 'AA' } })
    expect(ok.images.key('/srv/repo/docs/a.png')).toBe('server:rt_box:p1:docs/a.png')
    expect(await ok.images.load('/srv/repo/docs/a.png')).toBe('data:image/png;base64,AA')
    expect(ok.image).toHaveBeenCalledTimes(1)
    expect(ok.image).toHaveBeenCalledWith('docs/a.png')

    const old = setup(failure(501, 'RUNTIME_CAPABILITY_MISSING'))
    await expect(old.images.load('/srv/repo/a.png')).rejects.toThrow()
    expect(old.image).toHaveBeenCalledTimes(1)

    const off = setup(failure(0, 'OFFLINE', true))
    await expect(off.images.load('/srv/repo/a.png')).rejects.toThrow()

    const out = setup({ ok: true, value: { mime: 'image/png', size: 2, base64: 'AA' } })
    await expect(out.images.load('/srv/other/a.png')).rejects.toThrow()
    expect(out.image).not.toHaveBeenCalled()
    // an outside picture never shares a key with a project one
    expect(out.images.key('/srv/other/a.png')).not.toBe(out.images.key('/srv/repo/a.png'))

    const down = setup({ ok: true, value: { mime: 'image/png', size: 2, base64: 'AA' } }, true)
    await expect(down.images.load('/srv/repo/a.png')).rejects.toThrow()
    expect(down.image).not.toHaveBeenCalled()
  })
  // Deferred minor, now fixed: the Runtime's mime went into the data URL as it came, past the allowlist the local preview
  // keeps (imageMime) so that no arbitrary type rides into one
  it('a picture whose type is not on the preview allowlist is refused, and one in odd case is taken as the table names it', async () => {
    const html = setup({ ok: true, value: { mime: 'text/html', size: 2, base64: 'AA' } })
    await expect(html.images.load('/srv/repo/a.png')).rejects.toThrow()
    const odd = setup({ ok: true, value: { mime: 'IMAGE/PNG', size: 2, base64: 'AA' } })
    expect(await odd.images.load('/srv/repo/a.png')).toBe('data:image/png;base64,AA')
  })
  it('an answer the link is down for is marked as passing, so the preview asks again once the link is back', async () => {
    const down = setup({ ok: true, value: { mime: 'image/png', size: 2, base64: 'AA' } }, true)
    await expect(down.images.load('/srv/repo/a.png')).rejects.toMatchObject({ passing: true })
    const off = setup(failure(0, 'OFFLINE', true))
    await expect(off.images.load('/srv/repo/a.png')).rejects.toMatchObject({ passing: true })
    const old = setup(failure(501, 'RUNTIME_CAPABILITY_MISSING'))
    await expect(old.images.load('/srv/repo/a.png')).rejects.not.toMatchObject({ passing: true })
  })
})
