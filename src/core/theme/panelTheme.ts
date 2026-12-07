// The theme a plugin panel draws from (plugin panel theme design). A panel is a page of its own in a <webview>, so the
// app's CSS variables never reach it: the renderer sends main this table, main hands it to every panel's preload, and the
// page writes `var(--astera-bg, <fallback>)`. The names are a public contract (docs/plugin-api.md, the SDK's
// PANEL_THEME_VARIABLES); a test keeps the three the same. DOM-free, as apply.ts.
import { withAlpha } from './color'
import { DENSITY } from './apply'
import { DEFAULT_MONO, type Theme } from './themes'

/** The state colours every theme shares (made for dark surfaces), as styles.css's :root has them; a test keeps the two
 *  the same. */
export const STATE_COLOURS: Readonly<Record<string, string>> = {
  '--astera-danger': '#e5534b',
  '--astera-danger-bg': '#3a1a18',
  '--astera-danger-line': '#5a2622',
  '--astera-warn': '#d9a441',
  '--astera-warn-ink': '#e8c35a',
  '--astera-warn-bg': '#3a2f14',
  '--astera-warn-line': '#5a4a1e',
  '--astera-ok': '#79c98f',
  '--astera-ok-bg': '#14301f',
  '--astera-info': '#5ac8e8',
  '--astera-info-bg': '#14303a',
  '--astera-info-line': '#1e4a5a',
  '--astera-confirm': '#2f9e6e',
  '--astera-confirm-hover': '#37b07b'
}

/** Every name a panel gets, in the order docs/plugin-api.md lists them. */
export const PANEL_THEME_VARIABLES: readonly string[] = [
  '--astera-bg',
  '--astera-rail',
  '--astera-panel',
  '--astera-elevated',
  '--astera-surface-hover',
  '--astera-term-bg',
  '--astera-line',
  '--astera-line-soft',
  '--astera-text',
  '--astera-text-dim',
  '--astera-text-faint',
  '--astera-accent',
  '--astera-accent-ink',
  '--astera-ring',
  '--astera-radius',
  '--astera-radius-lg',
  '--astera-radius-sm',
  '--astera-marker-w',
  '--astera-shadow-sm',
  '--astera-shadow-lg',
  '--astera-row-pad-y',
  '--astera-control-h',
  '--astera-font-sans',
  '--astera-font-mono',
  '--astera-tracking',
  ...Object.keys(STATE_COLOURS)
]

/** The app's typefaces a panel can load, by family: each weight's file under the app's fonts folder, which main serves
 *  to panels at /__astera__/fonts/ (styles.css's @font-face rules name the same files). */
export const FONT_FILES: Readonly<Record<string, ReadonlyArray<{ weight: number; file: string }>>> = {
  Geist: [
    { weight: 400, file: 'Geist/Geist-Regular.woff2' },
    { weight: 500, file: 'Geist/Geist-Medium.woff2' },
    { weight: 600, file: 'Geist/Geist-SemiBold.woff2' },
    { weight: 700, file: 'Geist/Geist-Bold.woff2' }
  ],
  'IBM Plex Sans': [
    { weight: 400, file: 'IBMPlexSans/IBMPlexSans-Regular.woff2' },
    { weight: 500, file: 'IBMPlexSans/IBMPlexSans-Medium.woff2' },
    { weight: 600, file: 'IBMPlexSans/IBMPlexSans-SemiBold.woff2' },
    { weight: 700, file: 'IBMPlexSans/IBMPlexSans-Bold.woff2' }
  ],
  'IBM Plex Mono': [
    { weight: 400, file: 'IBMPlexMono/IBMPlexMono-Regular.woff2' },
    { weight: 600, file: 'IBMPlexMono/IBMPlexMono-SemiBold.woff2' }
  ],
  'Public Sans': [
    { weight: 400, file: 'PublicSans/PublicSans-Regular.woff2' },
    { weight: 500, file: 'PublicSans/PublicSans-Medium.woff2' },
    { weight: 600, file: 'PublicSans/PublicSans-SemiBold.woff2' },
    { weight: 700, file: 'PublicSans/PublicSans-Bold.woff2' }
  ],
  'JetBrains Mono': [
    { weight: 400, file: 'JetBrainsMono/JetBrainsMono-Regular.woff2' },
    { weight: 600, file: 'JetBrainsMono/JetBrainsMono-SemiBold.woff2' }
  ]
}

/** A theme's shadow names the app's own `--line`; a panel has `--astera-line`. */
const panelValue = (v: string): string => v.replace(/var\(--(?!astera-)/g, 'var(--astera-')

/** The table a panel gets for `theme`: its colours, shape, density and faces, and the state colours. */
export function panelThemeVars(theme: Theme): Record<string, string> {
  const c = theme.colors
  const d = DENSITY[theme.density]
  return {
    '--astera-bg': c.bg,
    '--astera-rail': c.rail,
    '--astera-panel': c.panel,
    '--astera-elevated': c.elevated,
    '--astera-surface-hover': c.surfaceHover,
    '--astera-term-bg': c.termBg,
    '--astera-line': c.line,
    '--astera-line-soft': c.lineSoft,
    '--astera-text': c.text,
    '--astera-text-dim': c.textDim,
    '--astera-text-faint': c.textFaint,
    '--astera-accent': c.accent,
    '--astera-accent-ink': c.accentInk,
    '--astera-ring': withAlpha(c.accent, 0.35),
    '--astera-radius': theme.radius.base,
    '--astera-radius-lg': theme.radius.lg,
    '--astera-radius-sm': theme.radius.sm,
    '--astera-marker-w': theme.markerW,
    '--astera-shadow-sm': panelValue(theme.shadow.sm),
    '--astera-shadow-lg': panelValue(theme.shadow.lg),
    '--astera-row-pad-y': d.rowPadY,
    '--astera-control-h': d.selH,
    '--astera-font-sans': theme.font.sans,
    '--astera-font-mono': theme.font.mono ?? DEFAULT_MONO,
    '--astera-tracking': theme.font.tracking,
    ...STATE_COLOURS
  }
}

/** The @font-face rules for the app's families the table's sans and mono stacks name; '' when they name none. */
export function fontFacesFor(vars: Record<string, string>): string {
  const stacks = `${vars['--astera-font-sans'] ?? ''},${vars['--astera-font-mono'] ?? ''}`
  const named = new Set(stacks.split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '')))
  const rules: string[] = []
  for (const [family, files] of Object.entries(FONT_FILES)) {
    if (!named.has(family)) continue
    for (const f of files)
      rules.push(`@font-face { font-family: '${family}'; src: url('/__astera__/fonts/${f.file}') format('woff2'); font-weight: ${f.weight}; font-style: normal; font-display: block; }`)
  }
  return rules.join('\n')
}

/** The app's scrollbars (styles.css draws them so; a test keeps the two the same), from the panel's variables: a panel's
 *  page otherwise gets Chromium's own, wide and light against the app's. A page's own rule for them comes later and wins. */
const SCROLLBARS = [
  '::-webkit-scrollbar { width: 10px; height: 10px; }',
  '::-webkit-scrollbar-track { background: transparent; }',
  '::-webkit-scrollbar-thumb { background: var(--astera-elevated); border-radius: var(--astera-radius); border: 2px solid transparent; background-clip: padding-box; }',
  '::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--astera-elevated), #fff 8%); background-clip: padding-box; }',
  '::-webkit-scrollbar-corner { background: transparent; }'
].join('\n')

/** The text of the one <style> a panel's preload writes: the font faces, the variables on :root, then the app's
 *  scrollbars drawn from them. */
export function panelThemeCss(vars: Record<string, string>): string {
  const faces = fontFacesFor(vars)
  const body = Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n')
  return `${faces === '' ? '' : `${faces}\n`}:root {\n${body}\n}\n${SCROLLBARS}\n`
}
