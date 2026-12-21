// Server markdown preview design: the preview takes its picture loader, so a server file's pictures come from its
// Runtime under their own cache keys while a local file's still come from this computer, as before.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarkdownPreview, invalidateImagesWhere, loadPreviewImage, type PreviewImages } from './MarkdownPreview'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const images = (prefix: string, load: PreviewImages['load']): PreviewImages & { load: ReturnType<typeof vi.fn> } =>
  ({ load: vi.fn(load), key: (p: string) => `${prefix}${p}` }) as never

describe('preview pictures', () => {
  it('a picture is asked through the given loader under the given key, once per key while in flight', async () => {
    let land: (url: string) => void = () => {}
    const im = images('server:rt_a:p1:', () => new Promise<string>((r) => (land = r)))
    const a = loadPreviewImage(im, '/srv/repo/a.png')
    const b = loadPreviewImage(im, '/srv/repo/a.png')
    expect(im.load).toHaveBeenCalledTimes(1)
    land('data:image/png;base64,AA')
    expect(await a).toBe('data:image/png;base64,AA')
    expect(await b).toBe('data:image/png;base64,AA')
    // kept under its key: asked again, it is not loaded again, and the preview draws it at once
    expect(await loadPreviewImage(im, '/srv/repo/a.png')).toBe('data:image/png;base64,AA')
    expect(im.load).toHaveBeenCalledTimes(1)
    const html = renderToStaticMarkup(
      React.createElement(MarkdownPreview, { text: '![a](a.png)', docPath: '/srv/repo/README.md', onOpenFile: () => {}, onSave: () => {}, scrollRef: null, images: im })
    )
    expect(html).toContain('<img src="data:image/png;base64,AA"')
  })

  it('invalidateImagesWhere drops only matching keys', async () => {
    const one = images('server:rt_1:p1:', async () => 'data:1')
    const two = images('server:rt_2:p1:', async () => 'data:2')
    await loadPreviewImage(one, '/a.png')
    await loadPreviewImage(two, '/a.png')
    invalidateImagesWhere((k) => k.startsWith('server:rt_1:'))
    await loadPreviewImage(one, '/a.png')
    await loadPreviewImage(two, '/a.png')
    expect(one.load).toHaveBeenCalledTimes(2)
    expect(two.load).toHaveBeenCalledTimes(1)
  })

  it('an answer that lands after its key was dropped is not kept', async () => {
    let land: (url: string) => void = () => {}
    const im = images('server:rt_3:p1:', () => new Promise<string>((r) => (land = r)))
    const first = loadPreviewImage(im, '/b.png')
    invalidateImagesWhere((k) => k.startsWith('server:rt_3:'))
    land('data:old')
    await first
    im.load.mockImplementation(async () => 'data:new')
    expect(await loadPreviewImage(im, '/b.png')).toBe('data:new')
  })

  it('the preview hands its images to the picture, with the path written in the document resolved', () => {
    const key = vi.fn((p: string) => `server:rt_4:p1:${p}`)
    const im: PreviewImages = { load: vi.fn(async () => 'data:x'), key }
    const html = renderToStaticMarkup(
      React.createElement(MarkdownPreview, {
        text: '![pic](./img/a%20b.png?raw=1#part)',
        docPath: '/srv/repo/docs/README.md',
        onOpenFile: () => {},
        onSave: () => {},
        scrollRef: null,
        images: im
      })
    )
    expect(key).toHaveBeenCalledWith('/srv/repo/docs/img/a b.png')
    expect(html).toContain('md-img-loading')
    expect(im.load).not.toHaveBeenCalled()
  })
})
