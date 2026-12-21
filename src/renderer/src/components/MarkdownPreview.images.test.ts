// Server markdown preview design: the preview takes its picture loader, so a server file's pictures come from its
// Runtime under their own cache keys while a local file's still come from this computer, as before.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IMAGE_FAILURE_MS, MarkdownPreview, imageCacheChars, invalidateImagesWhere, loadPreviewImage, setImageCacheMaxCharsForTest, type PreviewImages } from './MarkdownPreview'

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
  // Deferred ruling, now fixed: the preview keys its elements by position, so an edit above a broken picture remounts it,
  // and every remount asked again (over SSH for a server picture). A failure is remembered for a while
  it('a picture that failed is drawn as failed at once and not asked again for a while; invalidation or time asks again', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const im = images('server:rt_5:p1:', async () => {
        throw new Error('gone')
      })
      await expect(loadPreviewImage(im, '/c.png')).rejects.toThrow()
      await expect(loadPreviewImage(im, '/c.png')).rejects.toThrow()
      expect(im.load).toHaveBeenCalledTimes(1)
      const html = renderToStaticMarkup(
        React.createElement(MarkdownPreview, { text: '![c](c.png)', docPath: '/c.md', onOpenFile: () => {}, onSave: () => {}, scrollRef: null, images: im })
      )
      expect(html).toContain('md-img-failed')
      invalidateImagesWhere((k) => k.startsWith('server:rt_5:'))
      await expect(loadPreviewImage(im, '/c.png')).rejects.toThrow()
      expect(im.load).toHaveBeenCalledTimes(2)
      now.mockReturnValue(1_000_000 + IMAGE_FAILURE_MS + 1)
      await expect(loadPreviewImage(im, '/c.png')).rejects.toThrow()
      expect(im.load).toHaveBeenCalledTimes(3)
    } finally {
      now.mockRestore()
    }
  })

  // Deferred ruling, now fixed: 64 entries of up to 5 MB each could hold about 430 MB; the cache now has a size budget too
  it('the cache keeps its pictures within a size budget, letting the oldest go first', async () => {
    setImageCacheMaxCharsForTest(100)
    try {
      const im = images('server:rt_6:p1:', async (p) => (p === '/big.png' ? 'x'.repeat(60) : 'y'.repeat(30)))
      await loadPreviewImage(im, '/one.png')
      await loadPreviewImage(im, '/two.png')
      expect(imageCacheChars()).toBeLessThanOrEqual(100)
      await loadPreviewImage(im, '/big.png')
      expect(imageCacheChars()).toBeLessThanOrEqual(100)
      // the oldest went, the newest stayed
      await loadPreviewImage(im, '/big.png')
      await loadPreviewImage(im, '/one.png')
      expect(im.load.mock.calls.map((c) => c[0])).toEqual(['/one.png', '/two.png', '/big.png', '/one.png'])
    } finally {
      setImageCacheMaxCharsForTest(null)
    }
  })
  it("a picture or link written from the project root resolves under the root the preview is given", () => {
    const key = vi.fn((p: string) => `server:rt_7:p1:${p}`)
    const im: PreviewImages = { load: vi.fn(async () => 'data:x'), key }
    const opened: string[] = []
    renderToStaticMarkup(
      React.createElement(MarkdownPreview, {
        text: '![pic](/img/a.png)\n\n<img src="/img/b.png">',
        docPath: '/srv/repo/docs/README.md',
        rootPath: '/srv/repo',
        onOpenFile: (p: string) => opened.push(p),
        onSave: () => {},
        scrollRef: null,
        images: im
      })
    )
    expect(key).toHaveBeenCalledWith('/srv/repo/img/a.png')
    expect(key).toHaveBeenCalledWith('/srv/repo/img/b.png')
    expect(key).not.toHaveBeenCalledWith('/srv/repo/docs/img/a.png')
  })
  // Final review m4: a failure that cost nothing to find (the link is down, checked before any request) is not remembered,
  // so the picture comes back as soon as the link does
  it('a failure the loader marks as passing is not remembered', async () => {
    let down = true
    const im = images('server:rt_8:p1:', async () => {
      if (down) throw Object.assign(new Error('OFFLINE'), { passing: true })
      return 'data:ok'
    })
    await expect(loadPreviewImage(im, '/d.png')).rejects.toThrow()
    down = false
    expect(await loadPreviewImage(im, '/d.png')).toBe('data:ok')
  })

  // Final review m5: eviction went by insertion order, so a document over the budget threw out the pictures it was showing
  it('a picture asked again is kept over one not asked since', async () => {
    setImageCacheMaxCharsForTest(100)
    try {
      const im = images('server:rt_9:p1:', async (p) => (p === '/c.png' ? 'z'.repeat(40) : 'w'.repeat(40)))
      await loadPreviewImage(im, '/a.png')
      await loadPreviewImage(im, '/b.png')
      await loadPreviewImage(im, '/a.png')
      await loadPreviewImage(im, '/c.png')
      await loadPreviewImage(im, '/a.png')
      expect(im.load.mock.calls.map((c) => c[0])).toEqual(['/a.png', '/b.png', '/c.png'])
    } finally {
      setImageCacheMaxCharsForTest(null)
    }
  })
})
