// The preview's rules (PE-01): Mermaid's strict settings, the size limit checked before Mermaid ever sees a source, the
// error a render throws read for its line, the order renders finish in, and the zoom.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
      darkMode: true,
      background: '#0a0a0a',
      primaryColor: '#262626',
      secondaryColor: '#171717',
      tertiaryColor: '#171717',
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

// The final review: from a few node colours, Mermaid's base theme derived ER rows, notes, pie slices, git branches and
// timeline sections that were unreadable or invisible on a dark ground. Every one is now given, and read here.
const hexRgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const luminance = (hex: string): number => {
  const [r, g, b] = hexRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
const THEMES: Record<string, Record<string, string>> = {
  umbra: { '--astera-bg': '#0a0a0a', '--astera-panel': '#171717', '--astera-elevated': '#262626', '--astera-text': '#fafafa', '--astera-text-dim': '#a1a1a1', '--astera-text-faint': '#7c7c7c', '--astera-accent': '#4c7ef3' },
  // Sirius's accent is nearly white, and its lines are rgba
  sirius: { '--astera-bg': '#0f0f0e', '--astera-panel': '#1a1918', '--astera-elevated': '#282826', '--astera-text': '#fafaf9', '--astera-text-dim': '#a1a19e', '--astera-text-faint': '#737371', '--astera-accent': '#e5e5e4' },
  quasar: { '--astera-bg': '#0b0b0d', '--astera-panel': '#121216', '--astera-elevated': '#1e1e24', '--astera-text': '#e8e8ee', '--astera-text-dim': '#9b9baa', '--astera-text-faint': '#7d7d8c', '--astera-accent': '#79c98f' },
  // A plugin theme may set light colours over a base
  light: { '--astera-bg': '#ffffff', '--astera-panel': '#f7f7f7', '--astera-elevated': '#efefef', '--astera-text': '#1a1a1a', '--astera-text-dim': '#555555', '--astera-text-faint': '#777777', '--astera-accent': '#2f6fde' }
}
const varsOf = (theme: string) => preview.themeConfig((n: string) => THEMES[theme][n] ?? '').themeVariables
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('every colour a diagram kind uses, given from the theme', () => {
  for (const theme of Object.keys(THEMES)) {
    it(`${theme}: dark mode as the ground is, readable text on rows, notes and edge labels`, () => {
      const v = varsOf(theme)
      expect(v.darkMode).toBe(theme !== 'light')
      for (const k of ['rowOdd', 'rowEven', 'attributeBackgroundColorOdd', 'attributeBackgroundColorEven', 'edgeLabelBackground', 'relationLabelBackground']) expect(contrast(v.textColor, v[k]), k).toBeGreaterThanOrEqual(4.5)
      expect(contrast(v.noteTextColor, v.noteBkgColor)).toBeGreaterThanOrEqual(4.5)
    })

    it(`${theme}: twelve pie slices and timeline sections, each its own colour, their labels readable`, () => {
      const v = varsOf(theme)
      const pies = range(1, 12).map((i) => v[`pie${i}`])
      expect(new Set(pies).size).toBe(12)
      for (const p of pies) expect(contrast(v.pieSectionTextColor, p), p).toBeGreaterThanOrEqual(3)
      expect(v.pieOpacity).toBe('1')
      const scales = range(0, 11).map((i) => v[`cScale${i}`])
      expect(new Set(scales).size).toBe(12)
      for (const i of range(0, 11)) expect(contrast(v[`cScaleLabel${i}`], v[`cScale${i}`]), `cScale${i}`).toBeGreaterThanOrEqual(3)
      expect(v.xyChart.plotColorPalette.split(',')).toEqual(pies)
    })

    // Mermaid's base theme writes light-ground colours of its own for these (white bands, lightgrey done tasks, a navy
    // line, black group borders, pastel fills); its dark theme, which 0.1.0 drew with, did not
    it(`${theme}: Gantt tasks readable in every state, its bands quiet on the ground`, () => {
      const v = varsOf(theme)
      for (const k of ['taskBkgColor', 'activeTaskBkgColor', 'doneTaskBkgColor', 'critBkgColor']) expect(contrast(v.taskTextColor, v[k]), k).toBeGreaterThanOrEqual(4.5)
      for (const k of ['taskTextDarkColor', 'taskTextLightColor', 'taskTextOutsideColor']) expect(v[k], k).toBe(v.taskTextColor)
      expect(contrast(v.taskTextColor, v.background)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(v.taskTextClickableColor, v.taskBkgColor)).toBeGreaterThanOrEqual(3)
      for (const k of ['sectionBkgColor', 'altSectionBkgColor', 'sectionBkgColor2', 'excludeBkgColor']) expect(contrast(v[k], v.background), k).toBeLessThanOrEqual(1.6)
      for (const k of ['gridColor', 'todayLineColor', 'vertLineColor']) expect(contrast(v[k], v.background), k).toBeGreaterThanOrEqual(1.5)
    })

    it(`${theme}: event modelling, Cynefin, architecture, radar and Wardley drawn for the ground`, () => {
      const v = varsOf(theme)
      for (const k of ['emUiFill', 'emProcessorFill', 'emReadModelFill', 'emCommandFill', 'emEventFill']) expect(contrast(v.textColor, v[k]), k).toBeGreaterThanOrEqual(4.5)
      for (const k of ['complexBg', 'complicatedBg', 'chaoticBg', 'clearBg', 'confusionBg']) expect(contrast(v.textColor, v.cynefin[k]), k).toBeGreaterThanOrEqual(4.5)
      for (const k of ['archGroupBorderColor', 'archEdgeColor']) expect(contrast(v[k], v.background), k).toBeGreaterThanOrEqual(2)
      expect(contrast(v.radar.graticuleColor, v.background)).toBeGreaterThanOrEqual(2)
      expect(contrast(v.wardley.gridColor, v.background)).toBeGreaterThanOrEqual(1.5)
      expect(contrast(v.wardley.gridColor, v.background)).toBeLessThanOrEqual(4)
    })

    it(`${theme}: eight git branches seen on the ground, their labels readable`, () => {
      const v = varsOf(theme)
      const gits = range(0, 7).map((i) => v[`git${i}`])
      expect(new Set(gits).size).toBe(8)
      for (const i of range(0, 7)) {
        expect(contrast(v[`git${i}`], v.background), `git${i}`).toBeGreaterThanOrEqual(1.3)
        expect(contrast(v[`gitBranchLabel${i}`], v[`git${i}`]), `gitBranchLabel${i}`).toBeGreaterThanOrEqual(3)
      }
    })
  }
})

// Mermaid's own base theme, from the copy this plugin builds its vendor file from: what it is given it keeps, over what it
// would derive. CI runs these tests before it installs the plugins' own dependencies, so there this check is skipped.
const mermaidDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'mermaid', 'dist', 'chunks', 'mermaid.core')
describe.skipIf(!existsSync(mermaidDir))('Mermaid 12.3 keeps the colours it is given', () => {
  it('reads each given colour back from its base theme', async () => {
    const file = readdirSync(mermaidDir).find((f) => f.endsWith('.mjs') && readFileSync(path.join(mermaidDir, f), 'utf8').includes('themes_default,'))
    const { themes_default } = await import(pathToFileURL(path.join(mermaidDir, String(file))).href)
    for (const theme of Object.keys(THEMES)) {
      const given = varsOf(theme)
      const v = themes_default.base.getThemeVariables(given)
      for (const k of ['darkMode', 'rowOdd', 'noteBkgColor', 'pie1', 'pie12', 'git0', 'git7', 'gitBranchLabel0', 'cScale0', 'cScale11', 'edgeLabelBackground', 'altSectionBkgColor', 'doneTaskBkgColor', 'emUiFill', 'archGroupBorderColor']) expect(v[k], `${theme} ${k}`).toBe(given[k])
      expect(v.xyChart.plotColorPalette, theme).toBe(given.xyChart.plotColorPalette)
      expect(v.cynefin.complexBg, theme).toBe(given.cynefin.complexBg)
      expect(v.radar.graticuleColor, theme).toBe(given.radar.graticuleColor)
      expect(v.wardley.gridColor, theme).toBe(given.wardley.gridColor)
    }
  })
})
