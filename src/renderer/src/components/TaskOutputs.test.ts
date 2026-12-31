// Mobile outputs design §6, mockup board "PC의 Astera: 결과 파일": the videos and images a chosen Task made.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TaskMedia } from '../../../core/remote/outputs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}(${Object.entries(p).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key) })
}))
const { TaskOutputsView } = await import('./TaskOutputs')

const noop = (): void => {}
const here: TaskMedia = {
  total: 2,
  cut: false,
  files: [
    { rel: 'out/intro.mp4', kind: 'video', size: 50_331_648, mtimeMs: 1, facts: { durationMs: 30_000, width: 1920, height: 1080 }, dir: '/wt/a' },
    { rel: 'cover.png', kind: 'image', size: 290_816, mtimeMs: 2, facts: { width: 1280, height: 720 }, dir: '/wt/a' }
  ]
}
const draw = (view: { media: TaskMedia } | { said: string } | 'reading', computer?: string): string =>
  renderToStaticMarkup(React.createElement(TaskOutputsView, { view, ...(computer ? { computer } : {}), onOpen: noop, onReveal: noop }))
const count = (html: string, needle: string): number => html.split(needle).length - 1

describe('TaskOutputsView', () => {
  it('a Task’s files are listed with what they are', () => {
    const html = draw({ media: here })
    expect(html).toMatch(/run-outputs-title[^>]*>jobs\.outputs\.title</)
    expect(html).toMatch(/run-outputs-name[^>]*>intro\.mp4</)
    expect(html).toMatch(/run-outputs-folder[^>]*>out</)
    expect(html).toMatch(/run-outputs-facts[^>]*>0:30 · 1920×1080 · 48\.0 MB</)
    expect(html).toMatch(/run-outputs-name[^>]*>cover\.png</)
    expect(count(html, '>workspace.server.menu.open<')).toBe(2)
    expect(count(html, '>workspace.server.download.openFolder<')).toBe(2)
    expect(html).not.toContain('jobs.outputs.kept')
    expect(html).not.toContain('run.outputs.more')
  })
  it('a file of another computer is named with it, and has no folder to open here', () => {
    const html = draw({ media: { total: 1, cut: false, files: [{ rel: 'out/a.mp4', kind: 'video', size: 9, mtimeMs: 1 }] } }, 'build-box')
    expect(html).toContain('build-box')
    expect(count(html, '>workspace.server.menu.open<')).toBe(1)
    expect(html).not.toContain('openFolder')
  })
  it('kept files say so and when they go, and how many went with the folder', () => {
    const kept = draw({ media: { ...here, left: 4, files: here.files.map((f) => ({ ...f, kept: true as const })) } })
    expect(kept).toContain('jobs.outputs.kept')
    expect(kept).toContain('jobs.outputs.left(count=4)')
  })
  it('says how many more there are than it lists', () => {
    expect(draw({ media: { ...here, total: 31 } })).toContain('run.outputs.more(count=29)')
  })
  it('nothing is drawn for a Task that made none', () => {
    expect(draw({ media: { total: 0, cut: false, files: [] } })).toBe('')
    // All of them went with the folder: that is said
    expect(draw({ media: { total: 0, cut: false, left: 2, files: [] } })).toContain('jobs.outputs.left(count=2)')
  })
  it('says why there is no list, and that it is being read', () => {
    expect(draw({ said: 'why not' }, 'build-box')).toContain('why not')
    expect(draw('reading', 'build-box')).toContain('files.editor.loading')
  })
})
