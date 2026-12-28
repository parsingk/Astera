// Remote render and outputs design §7.4, mockup board "실행 결과": under a finished remote run's console, the videos and
// images it made, each with its folder, its facts and two buttons.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RunOutputs as Outputs } from '../../../core/remote/outputs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}(${Object.entries(p).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key), tm: (m: unknown) => String(m) })
}))
const { RunOutputs } = await import('./RunOutputs')

const noop = (): void => {}
const two: Outputs = {
  total: 2,
  cut: false,
  files: [
    { rel: 'out/launch.mp4', kind: 'video', size: 13_002_342, mtimeMs: 1, facts: { durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264' } },
    { rel: 'out/poster.png', kind: 'image', size: 290_816, mtimeMs: 2, facts: { width: 1920, height: 1080 } }
  ]
}
const draw = (outputs: Outputs, incomplete = false): string =>
  renderToStaticMarkup(React.createElement(RunOutputs, { outputs, incomplete, onOpen: noop, onDownload: noop }))
const count = (html: string, needle: string): number => html.split(needle).length - 1

describe('RunOutputs', () => {
  it('heads the strip with the count and lists a row per file with its folder and facts', () => {
    const html = draw(two)
    expect(html).toMatch(/run-outputs-title[^>]*>run\.outputs\.title\(count=2\)</)
    expect(html).toMatch(/run-outputs-name[^>]*>launch\.mp4</)
    expect(html).toMatch(/run-outputs-folder[^>]*>out</)
    expect(html).toMatch(/run-outputs-facts[^>]*>0:42 · 1920×1080 · H\.264 · 12\.4 MB</)
    expect(html).toMatch(/run-outputs-name[^>]*>poster\.png</)
    expect(html).toMatch(/run-outputs-facts[^>]*>1920×1080 · 284 KB</)
    expect(count(html, 'run-outputs-row')).toBe(2)
    expect(count(html, '>workspace.server.menu.open<')).toBe(2)
    expect(count(html, '>workspace.server.download.start<')).toBe(2)
    expect(html).not.toContain('run.outputs.incomplete')
    expect(html).not.toContain('run.outputs.more')
  })
  it('a video has the film glyph and an image the picture glyph', () => {
    const html = draw(two)
    expect(count(html, 'lucide-film')).toBe(1)
    expect(count(html, 'lucide-image')).toBe(1)
  })
  it('says the outputs may be incomplete, in the warning colour', () =>
    expect(draw(two, true)).toMatch(/class="run-outputs-warn"[^>]*>run\.outputs\.incomplete</))
  it('says how many more there are past the rows shown', () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ rel: `frames/f${i}.png`, kind: 'image' as const, size: 10, mtimeMs: i }))
    const html = draw({ total: 300, cut: false, files })
    expect(html).toMatch(/run-outputs-title[^>]*>run\.outputs\.title\(count=300\)</)
    expect(count(html, 'run-outputs-row')).toBe(20)
    expect(html).toMatch(/run-outputs-more[^>]*>run\.outputs\.more\(count=280\)</)
  })
  it('a file at the project root shows no folder', () =>
    expect(draw({ total: 1, cut: false, files: [{ rel: 'a.mp4', kind: 'video', size: 9, mtimeMs: 1 }] })).toMatch(/run-outputs-folder[^>]*><\/span>/))
  it('a file with nothing known but its size says the size', () =>
    expect(draw({ total: 1, cut: false, files: [{ rel: 'a.mp4', kind: 'video', size: 2048, mtimeMs: 1 }] })).toMatch(/run-outputs-facts[^>]*>2 KB</))
  it('its buttons name the file they act on', () => {
    const opened: string[] = []
    const el = RunOutputs({ outputs: two, incomplete: false, onOpen: (rel) => opened.push(`open ${rel}`), onDownload: (rel) => opened.push(`get ${rel}`) })
    const buttons: Array<{ props: { onClick(): void } }> = []
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk)
      if (typeof n !== 'object' || n === null) return
      const e = n as { type?: unknown; props?: { children?: unknown; onClick?: () => void } }
      if (e.type === 'button' && e.props?.onClick) buttons.push(e as never)
      walk(e.props?.children)
    }
    walk(el)
    for (const b of buttons) b.props.onClick()
    expect(opened).toEqual(['open out/launch.mp4', 'get out/launch.mp4', 'open out/poster.png', 'get out/poster.png'])
  })
})
