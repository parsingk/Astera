// The theme table a plugin panel draws from (plugin panel theme design): the public `--astera-*` names, each built-in
// theme's values under them, the state colours every theme shares, and the font faces a panel gets for its theme.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_MONO, THEMES, themeById } from './themes'
import { PANEL_THEME_VARIABLES, STATE_COLOURS, FONT_FILES, panelThemeVars, fontFacesFor, panelThemeCss } from './panelTheme'

const root = path.resolve(__dirname, '../../..')

describe('the panel theme table', () => {
  it('gives every theme exactly the public names', () => {
    for (const t of THEMES) expect(Object.keys(panelThemeVars(t)).sort(), t.id).toEqual([...PANEL_THEME_VARIABLES].sort())
    expect(new Set(PANEL_THEME_VARIABLES).size).toBe(PANEL_THEME_VARIABLES.length)
    for (const name of PANEL_THEME_VARIABLES) expect(name).toMatch(/^--astera-[a-z]+(-[a-z]+)*$/)
  })

  it('carries the theme’s own values', () => {
    const umbra = panelThemeVars(themeById('umbra'))
    expect(umbra['--astera-bg']).toBe('#0a0a0a')
    expect(umbra['--astera-accent']).toBe('#4c7ef3')
    expect(umbra['--astera-radius']).toBe('10px')
    expect(umbra['--astera-row-pad-y']).toBe('6px')
    expect(umbra['--astera-control-h']).toBe('34px')
    expect(umbra['--astera-ring']).toMatch(/^rgba\(76, ?126, ?243, ?0?\.35\)$/)
    expect(panelThemeVars(themeById('quasar'))['--astera-row-pad-y']).toBe('3px')
    expect(panelThemeVars(themeById('orion'))['--astera-font-mono']).toContain('IBM Plex Mono')
    expect(panelThemeVars(themeById('vega'))['--astera-font-mono']).toBe(DEFAULT_MONO)
  })

  it('points shared shadows at the panel name', () => {
    expect(panelThemeVars(themeById('quasar'))['--astera-shadow-lg']).toBe('0 0 0 1px var(--astera-line)')
    expect(panelThemeVars(themeById('sirius'))['--astera-shadow-lg']).toBe('0 0 0 1px var(--astera-line)')
    for (const t of THEMES) for (const v of Object.values(panelThemeVars(t))) expect(v, t.id).not.toMatch(/var\(--(?!astera-)/)
  })

  it('keeps the state colours as styles.css has them', () => {
    const css = readFileSync(path.join(root, 'src/renderer/src/styles.css'), 'utf8')
    const block = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    const appValue = (name: string): string | undefined => new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`).exec(block)?.[1].trim()
    expect(Object.keys(STATE_COLOURS).length).toBe(14)
    for (const [name, value] of Object.entries(STATE_COLOURS)) expect(appValue(name.replace('--astera-', '--')), name).toBe(value)
  })

  it('writes font faces only for the families named', () => {
    // Vega's sans is the system's; its mono is DEFAULT_MONO, which names JetBrains Mono (the app carries it)
    const vega = fontFacesFor(panelThemeVars(themeById('vega')))
    expect([...vega.matchAll(/font-family: '([^']+)'/g)].map((m) => m[1])).toEqual(FONT_FILES['JetBrains Mono'].map(() => 'JetBrains Mono'))
    expect(fontFacesFor({ '--astera-font-sans': 'system-ui, sans-serif', '--astera-font-mono': 'monospace' })).toBe('')
    const orion = fontFacesFor(panelThemeVars(themeById('orion')))
    expect(orion).toContain("font-family: 'IBM Plex Sans'")
    expect(orion).toContain("font-family: 'IBM Plex Mono'")
    expect(orion).not.toContain('Geist')
    const urls = [...orion.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1])
    // Orion's mono stack falls back through DEFAULT_MONO, so JetBrains Mono is declared too (a face loads only when used)
    expect(urls.length).toBe(FONT_FILES['IBM Plex Sans'].length + FONT_FILES['IBM Plex Mono'].length + FONT_FILES['JetBrains Mono'].length)
    for (const u of urls) expect(u).toMatch(/^\/__astera__\/fonts\/[A-Za-z]+\/[A-Za-z-]+\.woff2$/)
  })

  it('css is font faces then one root rule', () => {
    const vars = panelThemeVars(themeById('umbra'))
    const css = panelThemeCss(vars)
    const rootAt = css.indexOf(':root {')
    expect(rootAt).toBeGreaterThan(css.lastIndexOf('@font-face'))
    expect(css.match(/:root \{/g)?.length).toBe(1)
    for (const name of PANEL_THEME_VARIABLES) expect(css.split(`${name}:`).length - 1, name).toBe(1)
    expect(css).toContain('--astera-bg: #0a0a0a;')
  })

  it('gives the page the app’s scrollbars, as styles.css draws them, from the panel’s variables', () => {
    const app = readFileSync(path.join(root, 'src/renderer/src/styles.css'), 'utf8')
    const rules = [...app.matchAll(/^::-webkit-scrollbar[^{\n]*\{[^}\n]*\}$/gm)].map((m) => m[0])
    expect(rules.length).toBe(5)
    const css = panelThemeCss(panelThemeVars(themeById('umbra')))
    for (const r of rules) expect(css).toContain(r.replace(/var\(--(?!astera-)/g, 'var(--astera-'))
    // After the variables they read, and none names an app variable a panel does not have
    expect(css.indexOf('::-webkit-scrollbar')).toBeGreaterThan(css.indexOf(':root {'))
    for (const v of css.matchAll(/var\((--[a-z-]+)/g)) expect(PANEL_THEME_VARIABLES).toContain(v[1])
  })
})

describe('the font files', () => {
  it('names only font files the app carries', () => {
    for (const [family, files] of Object.entries(FONT_FILES))
      for (const f of files) expect(existsSync(path.join(root, 'src/renderer/public/fonts', f.file)), `${family} ${f.file}`).toBe(true)
  })
})
