// The preview's rules (PE-01): Mermaid's strict settings, the size limit checked before Mermaid ever sees a source, the
// error a render throws read for its line, the order renders finish in, and the zoom.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { preview } = loadUi(['lib/preview.js'])

describe('the preview’s rules', () => {
  it('renders with the strict settings the design pins', () => {
    expect(preview.MERMAID_CONFIG).toEqual({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      maxTextSize: 50000,
      maxEdges: 500,
      theme: 'dark',
      suppressErrorRendering: true
    })
    expect(preview.MAX_SOURCE).toBe(50000)
    expect(preview.RENDER_DELAY_MS).toBe(300)
  })

  it('checks a source before Mermaid sees it', () => {
    expect(preview.checkSource('')).toEqual({ ok: false, reason: 'empty' })
    expect(preview.checkSource(' \n')).toEqual({ ok: false, reason: 'empty' })
    expect(preview.checkSource('x'.repeat(50000))).toEqual({ ok: true })
    expect(preview.checkSource('x'.repeat(50001))).toEqual({ ok: false, reason: 'too-long' })
  })

  it('errorOf reads the line of a parse error and keeps its first lines', () => {
    const message = 'Parse error on line 3:\nA -->\n----^\nExpecting X'
    expect(preview.errorOf(new Error(message))).toEqual({ reason: 'parse', line: 3, message })
    const long = Array.from({ length: 10 }, (_, i) => `line ${i + 1} of it`).join('\n')
    const kept = preview.errorOf(new Error(long))
    expect(kept.message.split('\n')).toHaveLength(6)
    expect(kept.line).toBe(1)
    expect(preview.errorOf(new Error('x'.repeat(2000))).message).toHaveLength(600)
    expect(preview.errorOf('bad')).toEqual({ reason: 'parse', line: null, message: 'bad' })
    expect(preview.errorOf(new Error('Expecting token at LINE 7, column 2')).line).toBe(7)
  })

  // PE-F final review: Mermaid numbers its lines after taking out front matter, directives, %% comment lines and the
  // blank lines they leave at the top, so its line is mapped back to the source's
  it('maps the line Mermaid names back to the source line', () => {
    expect(preview.fileLineOf('a\nb\nc\n', 2)).toBe(2)
    expect(preview.fileLineOf('graph TD\n%% one\n%% two\nA --> B\nB -->> C\n', 3)).toBe(5)
    expect(preview.fileLineOf('\n\ngraph TD\nA --> B\nB -->> C\n', 3)).toBe(5)
    expect(preview.fileLineOf('---\ntitle: x\n---\ngraph TD\nA --> B\nB -->> C\n', 3)).toBe(6)
    expect(preview.fileLineOf('%%{init: {"theme": "dark"}}%%\ngraph TD\nA -->> B\n', 2)).toBe(3)
    expect(preview.fileLineOf('%%{init: {\n"theme": "dark"\n}}%%\ngraph TD\nA -->> B\n', 2)).toBe(5)
    // A %% line with nothing after it, and an indented comment, as Mermaid's own pattern reads them
    expect(preview.fileLineOf('graph TD\n%%\n  %% c\nA -->> B\n', 3)).toBe(4)
    // One past the end (Mermaid's report for a last line left open) is the last line
    expect(preview.fileLineOf('graph TD\nA -->\n', 3)).toBe(2)
  })

  it('errorOf names the edge limit', () => {
    expect(preview.errorOf(new Error('Edge limit exceeded. 501 edges found, but the limit is 500.\nInitialize mermaid with maxEdges'))).toEqual({
      reason: 'edges'
    })
  })

  // Review Focus 1: a slow render that finishes after a newer one must not replace it
  it('only the newest render is the latest', () => {
    const l = preview.createLatest()
    const a = l.next()
    const b = l.next()
    expect(l.isLatest(a)).toBe(false)
    expect(l.isLatest(b)).toBe(true)
    l.next()
    expect(l.isLatest(b)).toBe(false)
  })

  it('zooms by steps from 50% to 400%', () => {
    expect(preview.zoomStep(1, 1)).toBe(1.1)
    expect(preview.zoomStep(4, 1)).toBe(4)
    expect(preview.zoomStep(0.5, -1)).toBe(0.5)
    expect(preview.zoomStep(1.3, 1)).toBe(1.5)
    expect(preview.zoomStep(1.3, -1)).toBe(1.25)
    expect(preview.ZOOM_STEPS[0]).toBe(0.5)
    expect(preview.ZOOM_STEPS.at(-1)).toBe(4)
  })

  it('fits a diagram to its box within the zoom range', () => {
    expect(preview.fitScale({ width: 1000, height: 500 }, { width: 500, height: 500 })).toBe(0.5)
    expect(preview.fitScale({ width: 100, height: 100 }, { width: 1000, height: 800 })).toBe(4)
    expect(preview.fitScale({ width: 10000, height: 100 }, { width: 500, height: 500 })).toBe(0.5)
    expect(preview.fitScale({ width: 0, height: 0 }, { width: 500, height: 500 })).toBe(1)
    expect(preview.fitScale({ width: 400, height: 200 }, { width: 600, height: 600 })).toBe(1.5)
  })
})

// Plugin panel theme design: the diagram draws in the panel's theme, from the variables Astera hands the page
describe('the diagram in the theme', () => {
  const UMBRA: Record<string, string> = {
    '--astera-bg': '#0a0a0a',
    '--astera-elevated': '#262626',
    '--astera-text': '#fafafa',
    '--astera-text-dim': '#a1a1a1',
    '--astera-text-faint': '#7c7c7c',
    '--astera-line-soft': 'rgba(255,255,255,.07)',
    '--astera-font-sans': "'Geist', 'Malgun Gothic', sans-serif"
  }
  it('solidColor blends rgba over the background', () => {
    expect(preview.solidColor('rgba(255,255,255,.07)', '#0a0a0a')).toBe('#1b1b1b')
    expect(preview.solidColor('rgba(255, 0, 0, 0.5)', '#000000')).toBe('#800000')
  })
  it('solidColor passes hex', () => {
    expect(preview.solidColor('#4C7EF3', '#000000')).toBe('#4c7ef3')
    expect(preview.solidColor('#abc', '#000000')).toBe('#aabbcc')
  })
  it('solidColor falls back to the background for what it cannot read', () => {
    expect(preview.solidColor('', '#0a0a0a')).toBe('#0a0a0a')
    expect(preview.solidColor('red', '#0a0a0a')).toBe('#0a0a0a')
  })
  it('themeConfig is base with the panel’s colours', () => {
    const c = preview.themeConfig((name: string) => UMBRA[name] ?? '')
    expect(c.theme).toBe('base')
    expect(c.themeVariables).toMatchObject({
      background: '#0a0a0a',
      primaryColor: '#262626',
      secondaryColor: '#262626',
      tertiaryColor: '#262626',
      primaryBorderColor: '#7c7c7c',
      primaryTextColor: '#fafafa',
      textColor: '#fafafa',
      lineColor: '#a1a1a1',
      fontFamily: "'Geist', 'Malgun Gothic', sans-serif"
    })
  })
  it('the strict security settings are kept', () => {
    const c = preview.themeConfig(() => '')
    for (const [k, v] of Object.entries(preview.MERMAID_CONFIG)) if (k !== 'theme') expect(c[k], k).toEqual(v)
    // A page without the variables (a browser, a test) draws on Umbra's colours
    expect(c.themeVariables.background).toBe('#0a0a0a')
    expect(c.themeVariables.primaryTextColor).toBe('#fafafa')
  })
})
