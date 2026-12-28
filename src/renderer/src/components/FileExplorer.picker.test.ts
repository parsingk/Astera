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
const fileTree = read(path.join(here, '..', 'hooks', 'useFileTree.ts'))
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
  checking: boolean
  tabProjects: string[]
  opened: ExplorerFolder[]
  onFollow(): void
  onChoose(path: string): void
  onForget(path: string): void
  onOpenOther(): void
  onMenuOpen(): void
  servers: Array<{ runtimeId: string; name: string; method: 'ssh' | 'direct'; state: 'up' | 'down' | 'unknown'; note: 'offline' | 'update' | null; projects: Array<{ id: string; name: string; path: string }> }>
  pinRemote: { kind: 'remote'; runtimeId: string; runtimeName: string; projectId: string; projectName: string; path: string } | null
  onChooseServer(root: { kind: 'remote'; runtimeId: string; runtimeName: string; projectId: string; projectName: string; path: string }): void
}
const noop = (): void => {}
const make = (over: Partial<Picker> = {}): Picker => ({
  following: 'D:\\parsingk\\astera',
  pin: null,
  checking: false,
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
  onMenuOpen: noop,
  servers: [],
  pinRemote: null,
  onChooseServer: noop,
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
type El = { type: unknown; props: { [k: string]: unknown; children?: unknown } }
/** Every element the menu returns, depth first. The menu has no hook but useI18n (mocked), so it can be called as a
 *  function and its handlers pressed without a DOM. */
const elements = (node: unknown, out: El[] = []): El[] => {
  if (Array.isArray(node)) for (const n of node) elements(n, out)
  else if (node !== null && typeof node === 'object' && 'props' in node) {
    out.push(node as El)
    elements((node as El).props.children, out)
  }
  return out
}

// Remote workspace screens design §2.3: after this computer's folders, one section per paired Runtime
describe("the picker's server sections", () => {
  const servers: Picker['servers'] = [
    { runtimeId: 'rt_box', name: 'build-box', method: 'ssh', state: 'up', note: null, projects: [{ id: 'p1', name: 'repo', path: '/srv/repo' }, { id: 'p2', name: 'web', path: '/srv/web' }] },
    { runtimeId: 'rt_off', name: 'lab', method: 'direct', state: 'down', note: 'offline', projects: [] },
    { runtimeId: 'rt_old', name: 'old', method: 'direct', state: 'up', note: 'update', projects: [] }
  ]
  it('lists each Runtime after the local folders and before 다른 폴더 열기, with its method and its projects', async () => {
    const h = await menu(make({ servers }))
    const r = rows(h)
    const head = r.findIndex((x) => x.includes('data-runtime="rt_box"'))
    expect(head).toBeGreaterThan(r.findIndex((x) => x.includes('D:\\old-prototype')))
    expect(head).toBeLessThan(r.findIndex((x) => x.includes('explorer.picker.openOther')))
    expect(r[head]).toContain('build-box')
    expect(r[head]).toContain('workspace.server.method.ssh')
    expect(r[head + 1]).toContain('repo')
    expect(r[head + 1]).toContain('/srv/repo')
    expect(r[head + 2]).toContain('web')
  })
  it('an offline Runtime is dimmed and says it cannot be reached; an old one says to update; neither has a project row', async () => {
    const r = rows(await menu(make({ servers })))
    const off = r.findIndex((x) => x.includes('data-runtime="rt_off"'))
    expect(r[off]).toContain('missing')
    expect(r[off + 1]).toContain('workspace.server.picker.offline')
    const old = r.findIndex((x) => x.includes('data-runtime="rt_old"'))
    expect(r[old + 1]).toContain('workspace.server.picker.update')
    expect(r[old + 1]).not.toContain('menuitemradio')
  })
  it('choosing a project pins the explorer to it, and the pinned project is the checked row', async () => {
    const onChooseServer = vi.fn()
    const pinRemote = { kind: 'remote' as const, runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p2', projectName: 'web', path: '/srv/web' }
    const h = await menu(make({ servers, pinRemote, onChooseServer }))
    const r = rows(h)
    expect(r.filter(checked).map((x) => (x.includes('/srv/web') ? 'web' : x))).toEqual(['web'])
    const { ExplorerFolderMenu } = await load()
    const el = elements(ExplorerFolderMenu({ picker: make({ servers, onChooseServer }), follow: true, openOther: true })).find(
      (e) => e.props.title === '/srv/repo' && typeof e.props.onClick === 'function'
    )!
    ;(el.props.onClick as () => void)()
    expect(onChooseServer).toHaveBeenCalledWith({ kind: 'remote', runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' })
  })
  it('follow is unchecked while a server project is pinned', async () => {
    const pinRemote = { kind: 'remote' as const, runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
    const r = rows(await menu(make({ servers, pinRemote })))
    expect(checked(r[0])).toBe(false)
  })
})

describe("the explorer's header", () => {
  it('shows the folder picker in place of the plain root title, and keeps refresh and close', () => {
    const header = body(explorer, '<ExplorerFolderPicker root={root}', '</header>')
    expect(header).toMatch(/<ExplorerFolderPicker root=\{root\} picker=\{picker\}[^>]*\/>/)
    expect(header).toMatch(/onClick=\{refresh\}/)
    expect(header).toMatch(/onClick=\{onClose\}/)
    expect(explorer).not.toMatch(/<h2 title=\{root\}>/)
  })

  it('takes the picker as a required prop', () => {
    expect(explorer).toMatch(/\n  picker: ExplorerPicker\n/)
    expect(explorer).toMatch(/import \{ ExplorerFolderMenu, ExplorerFolderPicker, type ExplorerPicker(, type PickerRequest)? \} from '\.\/ExplorerFolderPicker'/)
  })
})

// Final review I1: main's explorer watcher follows the explorer's root, so a pin elsewhere left the current project
// unwatched (open tabs stopped reloading on an agent's edit). The explorer watches the project beside its own root, for
// as long as it watches that root, and only while the root does not already cover it.
describe("the current project's watch", () => {
  it('takes the current project as a prop and watches it only when the root does not cover it', () => {
    expect(explorer).toMatch(/\n  project: string \| null\n/)
    expect(explorer).toMatch(/import \{ projectToWatch \} from '\.\.\/lib\/explorerPin'/)
    expect(explorer).toContain('const watchedProject = projectToWatch(root, project)')
  })

  it('starts the watch with the explorer and stops it on unmount or when the project changes', () => {
    const effect = body(explorer, 'useEffect(() => {\n    if (!watchedProject) return', '}, [watchedProject])')
    expect(effect).toMatch(/window\.api\.files\.watchProject\(watchedProject\)\.catch\(/)
    expect(effect).toMatch(/return \(\) => \{\s*void window\.api\.files\.unwatchProject\(\)\s*\}/)
    // Before the empty explorer's early return, so the hook runs on every render
    expect(explorer.indexOf('const watchedProject = projectToWatch(root, project)')).toBeLessThan(explorer.indexOf('\n  if (!root) {\n'))
  })

  // A pin inside the project is watched twice, and only the project's watcher reports the pinned folder itself going:
  // its listing is dropped, and with no parent on screen to re-read, the root would read forever. It is read again,
  // so the explorer says why (or lists a folder made again).
  it("reads the root again when a batch says it went, rather than leaving it reading", () => {
    const watch = body(fileTree, 'const off = onFileChanges((batch) => {', '\n    return () => {')
    expect(watch).toMatch(/if \(batch\.changes\.some\(\(c\) => c\.kind === 'unlinkDir' && isSubPath\(c\.path, root\)\)\) loadDir\(root\)/)
    expect(watch.indexOf('loadDir(root)')).toBeGreaterThan(watch.indexOf("if (c.kind !== 'unlinkDir') continue"))
  })
})

// Final review M2: a tab's project chosen in the menu is checked before it is pinned, which on a share can take as long
// as the OS timeout. Past ROOT_SLOW_MS the explorer shows the reading indicator its root's slow first read shows, in place of
// the tree, until the check answers either way (the App clears picker.checking then).
describe('a chosen folder being checked', () => {
  it('takes the check from the picker', () => {
    expect(picker).toMatch(/\n  checking: boolean\n/)
  })

  it('turns slow past ROOT_SLOW_MS and back when the check ends, before the empty explorer returns', () => {
    expect(explorer).toContain('const [checkingSlow, setCheckingSlow] = useState(false)')
    const effect = body(explorer, 'useEffect(() => {\n    setCheckingSlow(false)', '}, [picker.checking])')
    expect(effect).toMatch(/if \(!picker\.checking\) return\s+const timer = setTimeout\(\(\) => setCheckingSlow\(true\), ROOT_SLOW_MS\)\s+return \(\) => clearTimeout\(timer\)/)
    expect(explorer.indexOf('setCheckingSlow(false)')).toBeLessThan(explorer.indexOf('\n  if (!root) {\n'))
  })

  // Whole-branch review: a slow check that pins its folder used to leave ROOT_SLOW_MS of blank explorer before the root's
  // own first read (the same wait, continued) brought the dots back. The root's read takes the indicator over at once.
  it("hands a slow check's indicator straight to the pinned root's first read", () => {
    const effect = body(explorer, 'const [rootSlow, setRootSlow] = useState(false)\n  useEffect(() => {', '}, [rootPending, root])')
    // The first thing the effect does when the root changes: no reset to false while a slow check's dots are showing
    expect(effect).toMatch(/useEffect\(\(\) => \{\n(?: {4}\/\/[^\n]*\n)* {4}setRootSlow\(rootPending && checkingSlow\)\n {4}if \(!rootPending\) return\n/)
    expect(explorer.indexOf('const [checkingSlow, setCheckingSlow] = useState(false)')).toBeLessThan(explorer.indexOf('const [rootSlow, setRootSlow] = useState(false)'))
  })

  it('shows the reading indicator in place of the tree, keeping the tree mounted, and in the empty explorer', () => {
    const tree = body(explorer, '<FileOpStatusLine status={ops.opStatus} />', 'ref={treeRef}')
    expect(tree).toMatch(/\{checkingSlow && <RootReading slow \/>\}\s*<div\s+className=\{`fx-tree/)
    expect(tree).toMatch(/hidden=\{checkingSlow\}/)
    const empty = body(explorer, '\n  if (!root) {\n', '\n  }\n')
    expect(empty).toMatch(/<div className="fx-empty">\s*\{checkingSlow && <RootReading slow \/>\}/)
  })
})

describe('the empty explorer', () => {
  // The render's own branch, at the component's top level (an effect above has an `if (!root)` of its own)
  const empty = body(explorer, '\n  if (!root) {\n', '\n  }\n')

  it('says no project is open and offers to open a folder', () => {
    expect(empty).toMatch(/t\('explorer\.empty\.note'\)/)
    expect(empty).toMatch(/<button type="button" className="primary" onClick=\{picker\.onOpenOther\}>\s*\{t\('explorer\.empty\.open'\)\}/)
  })

  // The heading names the folders opened before: it is not put over a list that also holds open tabs' projects
  it('lists the folders opened before under their heading, without following or opening another', () => {
    expect(empty).toMatch(/\{picker\.opened\.length > 0 && picker\.tabProjects\.length === 0 && <span className="fx-empty-sub">\{t\('explorer\.empty\.recent'\)\}<\/span>\}/)
    expect(empty).toMatch(/<ExplorerFolderMenu picker=\{picker\} follow=\{false\} openOther=\{false\} \/>/)
  })

  // Final review real check: 프로젝트 열기 with no folder open lands here, where the menu is already shown. The request
  // is spent here as the picker spends it, or the explorer drawn after a choice (a server project's) opened its menu again
  it('spends a 프로젝트 열기 request as its own menu shows it, before its early return', () => {
    const effect = body(explorer, 'useEffect(() => {\n    if (!root && pickerRequest) picker.onMenuOpen()', '}, [pickerRequest?.n, root])')
    expect(effect).toContain('picker.onMenuOpen()')
    expect(explorer.indexOf('if (!root && pickerRequest) picker.onMenuOpen()')).toBeLessThan(explorer.indexOf('\n  if (!root) {\n'))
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

  it('closes the menu on a mousedown outside it and on Escape, as GitPicker does, and Escape returns to the button', () => {
    expect(picker).toMatch(/document\.addEventListener\('mousedown', onDown\)/)
    // The menu is no longer inside the row, so a press in either keeps it open
    expect(picker).toMatch(/!rowRef\.current\?\.contains\(target\) && !popRef\.current\?\.contains\(target\)/)
    expect(picker).toMatch(/if \(e\.key === 'Escape'\) \{\s*setOpen\(false\)\s*buttonRef\.current\?\.focus\(\)/)
  })

  // A heading holds the root's name only; the menu is its sibling in the header, so it is not read as the heading
  it('puts the menu beside the heading, not inside it', () => {
    const h2 = body(picker, '<h2>', '</h2>')
    expect(h2).not.toContain('git-picker-pop')
    expect(picker.indexOf('className="git-picker-pop"')).toBeGreaterThan(picker.indexOf('</h2>'))
    expect(picker).toMatch(/<div className="git-picker-pop" ref=\{popRef\}>/)
  })

  // The opened folders' presence is read again each time the menu opens (a share that went to sleep), never on a timer
  it('opens and closes the menu from the button, and asks for the list as it opens', () => {
    const toggle = body(picker, 'const toggle = (): void => {', '\n  }\n')
    expect(toggle).toMatch(/if \(!open\) picker\.onMenuOpen\(\)\s*setOpen\(!open\)/)
    expect(body(picker, 'ref={buttonRef}', '>')).toMatch(/aria-expanded=\{open\}[\s\S]*onClick=\{toggle\}/)
  })

  it('shows the pin only while a folder is pinned, and a click on it follows the tab again', () => {
    expect(picker).toMatch(/\(picker\.pin !== null \|\| picker\.pinRemote !== null\) && \(\s*<button[^>]*className="fx-pin"/)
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
    // A project to follow is given, so it is follow={false} that leaves the row out
    const r = rows(await menu(make({ tabProjects: [] }), false, false))
    expect(r.every((x) => x !== '|')).toBe(true)
    expect(r).toHaveLength(3)
    expect(r.some((x) => x.includes('explorer.picker.follow'))).toBe(false)
  })

  it('takes the folder of the pressed × off the list', async () => {
    const { ExplorerFolderMenu } = await load()
    const forgot: string[] = []
    const els = elements(ExplorerFolderMenu({ picker: make({ onForget: (p) => void forgot.push(p) }), follow: true, openOther: true }))
    const forgets = els.filter((e) => e.props.className === 'git-picker-forget')
    expect(forgets).toHaveLength(3)
    ;(forgets[1].props.onClick as () => void)()
    expect(forgot).toEqual(['E:\\work\\infra-scripts'])
  })

  // A dimmed opened entry cannot be chosen, so a tab whose project it is keeps its own row (choosable), and that row
  // carries the check when it is the pin
  it("keeps a tab's row when the same folder's opened entry is gone or cannot be reached", async () => {
    const r = rows(await menu(make({ tabProjects: ['e:/work/infra-scripts'], pin: 'E:\\work\\infra-scripts' })))
    const both = r.filter((x) => x.includes('infra-scripts'))
    expect(both).toHaveLength(2)
    expect(both[0]).not.toMatch(/disabled/)
    expect(both[1]).toMatch(/disabled=""/)
    expect(r.filter(checked)).toEqual([both[0]])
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
    // The menu hangs from the header itself, beside the h2
    expect(styles).toContain('.file-explorer .panel-header > .git-picker-pop { top: 34px; left: 8px; right: 8px; }')
    expect(styles).not.toContain('.fx-head-row .git-picker-pop')
  })

  // Screen check: in a 360px-high window ten folders pushed 다른 폴더 열기… under the status bar (the pop's top ~68px plus
  // a 320px menu). The explorer's menu stays inside the window and scrolls; the Git panel's picker and the empty
  // explorer's flat list keep their own height
  it("keeps the explorer's menu inside a short window, and leaves the other picker menus as they are", () => {
    expect(styles).toMatch(/\.file-explorer \.panel-header > \.git-picker-pop \.git-picker-menu \{[^}]*max-height: min\(320px, calc\(100vh - 112px\)\);/)
    expect(styles).toMatch(/\n\.git-picker-menu \{[^}]*max-height: 320px;/)
    expect(/\.fx-empty \.git-picker-menu \{([^}]*)\}/.exec(styles)?.[1]).not.toContain('max-height')
  })

  // Whole-branch review: .file-explorer clips (overflow: hidden), so in a short window a long list of folders opened
  // before, or the reading indicator over it, pushed 폴더 열기… out of reach. The empty explorer scrolls instead.
  it('lets the empty explorer scroll in a short window, so 폴더 열기… stays reachable', () => {
    expect(styles).toMatch(/\n\.fx-empty \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*overflow-y: auto;/)
  })
})

describe('the server choice in the explorer picker', () => {
  it('choosing a server project closes the menu', () => {
    expect(picker).toContain('onChooseServer: close(picker.onChooseServer)')
  })
})
