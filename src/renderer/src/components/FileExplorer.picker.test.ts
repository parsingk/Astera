// The explorer's folder picker (explorer open folder design, "What the person sees"): the header's folder name opens a
// menu built as the Git panel's picker, a pin after the name while the explorer stays on a picked folder, and an empty
// explorer that offers to open a folder. FileExplorer needs a React harness to run, so its wiring is pinned by text; the
// menu and the header button are rendered to markup, as GitPicker.test.ts does.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { ExplorerFolder } from '../../../core/types'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const here = path.dirname(fileURLToPath(import.meta.url))
// A file not written yet reads as empty, so each check below fails on its own rather than the whole file at import
const read = (f: string): string => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const explorer = read(path.join(here, 'FileExplorer.tsx'))
const picker = read(path.join(here, 'ExplorerFolderPicker.tsx'))
const styles = read(path.join(here, '..', 'styles.css'))
const body = (src: string, start: string, end: string): string => {
  const i = src.indexOf(start)
  expect(i).toBeGreaterThan(-1)
  // A missing end marker would slice to the end of the file and let the checks below pass on the wrong text
  const j = src.indexOf(end, i)
  expect(j).toBeGreaterThan(i)
  return src.slice(i, j)
}

type Picker = {
  following: string | null
  pin: string | null
  tabProjects: string[]
  opened: ExplorerFolder[]
  onFollow(): void
  onChoose(path: string): void
  onForget(path: string): void
  onOpenOther(): void
}
const noop = (): void => {}
const make = (over: Partial<Picker> = {}): Picker => ({
  following: 'D:\\parsingk\\astera',
  pin: null,
  tabProjects: ['D:\\parsingk\\astera-web'],
  opened: [
    { path: 'D:\\notes\\my-notes', missing: false, unreachable: false },
    { path: 'E:\\work\\infra-scripts', missing: false, unreachable: true },
    { path: 'D:\\old-prototype', missing: true, unreachable: false }
  ],
  onFollow: noop,
  onChoose: noop,
  onForget: noop,
  onOpenOther: noop,
  ...over
})
const load = async (): Promise<typeof import('./ExplorerFolderPicker')> => {
  vi.stubGlobal('window', { api: { platform: 'win32' } })
  return import('./ExplorerFolderPicker')
}
const menu = async (p: Picker, follow = true, openOther = true): Promise<string> => {
  const { ExplorerFolderMenu } = await load()
  return renderToStaticMarkup(React.createElement(ExplorerFolderMenu, { picker: p, follow, openOther }))
}
/** Each menu row's markup in order, and the separators as '|'. */
const rows = (html: string): string[] =>
  [...html.matchAll(/<li role="separator"[^>]*><\/li>|<li role="none"[\s\S]*?<\/li>/g)].map((m) => (m[0].includes('separator') ? '|' : m[0]))
const checked = (row: string): boolean => /aria-checked="true"/.test(row)

describe("the explorer's header", () => {
  it('shows the folder picker in place of the plain root title, and keeps refresh and close', () => {
    const header = body(explorer, '<ExplorerFolderPicker root={root}', '</header>')
    expect(header).toMatch(/<ExplorerFolderPicker root=\{root\} picker=\{picker\} \/>/)
    expect(header).toMatch(/onClick=\{refresh\}/)
    expect(header).toMatch(/onClick=\{onClose\}/)
    expect(explorer).not.toMatch(/<h2 title=\{root\}>/)
  })

  it('takes the picker as a required prop', () => {
    expect(explorer).toMatch(/\n  picker: ExplorerPicker\n/)
    expect(explorer).toMatch(/import \{ ExplorerFolderMenu, ExplorerFolderPicker, type ExplorerPicker \} from '\.\/ExplorerFolderPicker'/)
  })
})

describe('the empty explorer', () => {
  // The render's own branch, at the component's top level (an effect above has an `if (!root)` of its own)
  const empty = body(explorer, '\n  if (!root) {\n', '\n  }\n')

  it('says no project is open and offers to open a folder', () => {
    expect(empty).toMatch(/t\('explorer\.empty\.note'\)/)
    expect(empty).toMatch(/<button type="button" className="primary" onClick=\{picker\.onOpenOther\}>\s*\{t\('explorer\.empty\.open'\)\}/)
  })

  it('lists the folders opened before under their heading, without following or opening another', () => {
    expect(empty).toMatch(/\{picker\.opened\.length > 0 && <span className="fx-empty-sub">\{t\('explorer\.empty\.recent'\)\}<\/span>\}/)
    expect(empty).toMatch(/<ExplorerFolderMenu picker=\{picker\} follow=\{false\} openOther=\{false\} \/>/)
  })

  it('no longer says only that no session is active', () => {
    expect(explorer).not.toContain('explorer.noActiveSession')
    expect(picker).not.toContain('explorer.noActiveSession')
  })
})

describe('ExplorerFolderPicker.tsx', () => {
  it("is dressed in the Git panel's picker classes and its radio rows", () => {
    for (const c of ['git-picker-menu', 'git-picker-row', 'git-picker-item', 'git-picker-forget', 'git-picker-sep', 'git-picker-pop', 'fx-root-btn', 'fx-pin', 'fx-head-row']) expect(picker).toContain(`"${c}`)
    expect(picker).toMatch(/role="menuitemradio"[\s\S]{0,40}aria-checked=/)
  })

  it('closes the menu on a mousedown outside it and on Escape, as GitPicker does', () => {
    expect(picker).toMatch(/document\.addEventListener\('mousedown', onDown\)/)
    expect(picker).toMatch(/e\.key === 'Escape'/)
  })

  it('shows the pin only while a folder is pinned, and a click on it follows the tab again', () => {
    expect(picker).toMatch(/picker\.pin !== null && \(\s*<button[^>]*className="fx-pin"/)
    expect(body(picker, 'className="fx-pin"', '</button>')).toMatch(/onClick=\{close\(picker\.onFollow\)\}/)
  })
})

describe('the picker menu', () => {
  it("lists following the tab, the open tabs' projects, the opened folders and opening another, a separator between each", async () => {
    const r = rows(await menu(make()))
    expect(r.map((x) => (x === '|' ? '|' : (/git-picker-name">([^<]*)</.exec(x)?.[1] ?? '?')))).toEqual([
      'explorer.picker.follow',
      '|',
      'astera-web',
      '|',
      'my-notes',
      'infra-scripts',
      'old-prototype',
      '|',
      'explorer.picker.openOther'
    ])
    // The current tab's project is the follow row's meta text
    expect(r[0]).toMatch(/git-picker-meta">astera</)
  })

  it('checks following while nothing is pinned, and the pinned row once pinned', async () => {
    expect(checked(rows(await menu(make()))[0])).toBe(true)
    const r = rows(await menu(make({ pin: 'd:\\notes\\my-notes\\' })))
    expect(checked(r[0])).toBe(false)
    expect(r.filter(checked)).toHaveLength(1)
    expect(r.find(checked)).toContain('my-notes')
    const tab = rows(await menu(make({ pin: 'D:\\parsingk\\astera-web' })))
    expect(tab.find(checked)).toContain('astera-web')
  })

  it('gives each opened folder a button to take it off the list, and dims one that is gone or cannot be reached', async () => {
    const r = rows(await menu(make()))
    expect(r.filter((x) => x.includes('git-picker-forget'))).toHaveLength(3)
    expect((r.find((x) => x.includes('old-prototype')) ?? '')).toMatch(/git-picker-row missing[\s\S]*disabled=""[\s\S]*explorer\.picker\.missing/)
    expect((r.find((x) => x.includes('infra-scripts')) ?? '')).toMatch(/git-picker-row missing[\s\S]*disabled=""[\s\S]*explorer\.picker\.unreachable/)
    expect((r.find((x) => x.includes('my-notes')) ?? '')).not.toMatch(/disabled/)
  })

  it('leaves out following when the tab names no project, and a separator around an empty group', async () => {
    const r = rows(await menu(make({ following: null, tabProjects: [] })))
    expect(r[0]).toContain('my-notes')
    expect(r.filter((x) => x === '|')).toHaveLength(1)
    const none = rows(await menu(make({ following: null, tabProjects: [], opened: [] })))
    expect(none).toHaveLength(1)
    expect(none[0]).toContain('explorer.picker.openOther')
  })

  it("shows an opened folder once even when a tab's project is the same folder", async () => {
    const r = rows(await menu(make({ tabProjects: ['d:/notes/my-notes', 'D:\\parsingk\\astera-web'] })))
    expect(r.filter((x) => x.includes('my-notes'))).toHaveLength(1)
    expect(r.find((x) => x.includes('my-notes'))).toContain('git-picker-forget')
  })

  // The design: the pin is not cleared when it comes to equal the current tab's project, and the menu then shows
  // following unchecked and the pinned row checked, both present. tabProjects leaves the current project out, so a
  // pin chosen from a tab's row would otherwise drop out of the menu once that tab is the current one.
  it("keeps the pinned row when the pin is the current tab's project", async () => {
    const r = rows(await menu(make({ following: 'D:\\parsingk\\astera-web', pin: 'D:\\parsingk\\astera-web', tabProjects: [] })))
    expect(checked(r[0])).toBe(false)
    expect(r.filter(checked)).toHaveLength(1)
    expect(r.find(checked)).toMatch(/git-picker-name">astera-web</)
    // Shown once: not added again when its row is already there
    const listed = rows(await menu(make({ pin: 'D:\\notes\\my-notes', following: 'D:\\notes\\my-notes' })))
    expect(listed.filter((x) => x.includes('my-notes') && !x.includes('explorer.picker.follow'))).toHaveLength(1)
  })

  it('in the empty explorer: no follow row and no opening another', async () => {
    const r = rows(await menu(make({ following: null, tabProjects: [] }), false, false))
    expect(r.every((x) => x !== '|')).toBe(true)
    expect(r).toHaveLength(3)
  })
})

describe('the header button', () => {
  it('names the root, carries its full path, and says it opens a menu', async () => {
    const { ExplorerFolderPicker } = await load()
    const html = renderToStaticMarkup(React.createElement(ExplorerFolderPicker, { root: 'D:\\notes\\my-notes', picker: make({ pin: 'D:\\notes\\my-notes' }) }))
    expect(html).toMatch(/class="fx-root-btn" aria-haspopup="menu" aria-expanded="false" aria-label="explorer\.picker\.label" title="D:\\notes\\my-notes"/)
    expect(html).toMatch(/fx-root-name">my-notes</)
    expect(html).toMatch(/class="fx-pin" title="explorer\.pin" aria-label="explorer\.pin"/)
    // The menu is closed until the button is pressed
    expect(html).not.toContain('git-picker-menu')
  })

  it('has no pin while following the tab', async () => {
    const { ExplorerFolderPicker } = await load()
    const html = renderToStaticMarkup(React.createElement(ExplorerFolderPicker, { root: 'D:\\parsingk\\astera', picker: make() }))
    expect(html).not.toContain('fx-pin')
  })
})

describe('the picker styles', () => {
  it('styles the header row, the root button, the pin and the empty explorer', () => {
    for (const rule of ['.fx-head-row {', '.fx-root-btn {', '.fx-pin {', '.fx-empty {', '.fx-empty-sub {', '.file-explorer .panel-header { position: relative; }'])
      expect(styles).toContain(rule)
    // The row takes the header's width, which is what keeps the name from being cut (measured in the mockup)
    expect(styles).toMatch(/\.fx-head-row \{[^}]*flex: 1;/)
  })
})
