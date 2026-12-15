// The explorer's own root (explorer open folder design, "Behaviour"): App keeps a pinned folder beside the current
// project, the explorer shows `pin ?? currentProject`, and a file opened from the explorer becomes a tab of the
// explorer's root. The rest of the app keeps reading currentProject. App cannot run without a React harness, so the
// wiring is pinned by text; the rules themselves are tested in lib/explorerPin.test.ts.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const app = readFileSync(path.join(__dirname, 'App.tsx'), 'utf8')
const slice = (start: string, length: number): string => {
  const i = app.indexOf(start)
  expect(i).toBeGreaterThan(-1)
  return app.slice(i, i + length)
}
/** From `start` to the first `end` after it; a missing end fails rather than slicing to the end of the file. */
const between = (start: string, end: string): string => {
  const i = app.indexOf(start)
  expect(i).toBeGreaterThan(-1)
  const j = app.indexOf(end, i)
  expect(j).toBeGreaterThan(i)
  return app.slice(i, j)
}
/** The picker the App hands the explorer, up to the object's closing brace. */
const pickerObject = (): string => between('const explorerPicker: ExplorerPicker = {', '\n  }\n')

describe('App and the explorer pin', () => {
  it('reads the pin store as a module, and the pure rules by name, from lib/explorerPin', () => {
    expect(app).toContain("import * as explorerPinStore from './lib/explorerPin'")
    expect(app).toMatch(/import \{ [^}]*\bexplorerRootOf\b[^}]*\bsamePath\b[^}]*\btabProjects\b[^}]*\} from '\.\/lib\/explorerPin'/)
  })

  it('starts with nothing pinned and gives the explorer the pin, else the current project', () => {
    expect(app).toMatch(/const \[explorerPin, setExplorerPin\] = useState<string \| null>\(null\)/)
    expect(app).toContain('const explorerRoot = explorerRootOf(explorerPin, currentProject)')
    expect(app).toMatch(/const explorerRootRef = useRef\(explorerRoot\)\s+explorerRootRef\.current = explorerRoot/)
    expect(app).toMatch(/<FileExplorer\s+root=\{explorerRoot\}/)
    expect(between('<FileExplorer\n', '/>')).toContain('picker={explorerPicker}')
  })

  it('opens a file from the explorer as a tab of the explorer root, and from elsewhere as one of the current project', () => {
    expect(app).toMatch(/const openFile = \(path: string, at\?: \{ line: number; col\?: number \}, projectRoot\?: string\): void => \{/)
    expect(slice('const openFile = ', 1600)).toMatch(/const root = projectRoot \?\? currentProjectRef\.current/)
    expect(slice('const openProjectFile = ', 400)).toMatch(/openFile: \(p\) => openFile\(p, undefined, projectRoot\)/)
    expect(app).toMatch(/<FileExplorer\s+root=\{explorerRoot\}\s+onOpenFile=\{\(path\) => openProjectFile\(path, explorerRootRef\.current \?\? undefined\)\}/)
    // A Markdown preview and the palette open files of the current project, not of the pinned folder
    expect(app).toContain('onOpenFile={openProjectFile}\n            onSave=')
    expect(app).toMatch(/setPaletteOpen\(null\)\s*(?:\/\/[^\n]*\n\s*)?openProjectFile\(path\)\n/)
  })

  it("offers the open tabs' projects from the sources the active tab's root is read from", () => {
    const call = slice('tabProjects: tabProjects(', 600)
    for (const source of ['sessions.map((s) => s.cwd)', 'fileTabs.map((t) => t.projectRoot)', 'recordTabs.map((t) => t.projectRoot)', 'browserTabs.map((t) => t.projectRoot)', 'pluginTabs.map((t) => t.projectRoot)', 'acpTabs.map((a) => a.route)', 'agentTabs.map((a) => a.route)'])
      expect(call).toContain(source)
    expect(call).toMatch(/currentProject,\s*window\.api\.platform\s*\)/)
    expect(pickerObject()).toMatch(/following: currentProject,\s*pin: explorerPin,/)
  })

  it('reads the opened folders when the explorer is shown and after each change, never on a timer', () => {
    expect(app).toMatch(/const loadExplorerOpened = \(\): void => \{\s*const seq = \+\+explorerOpenedSeqRef\.current\s*void window\.api\.explorer\.folders\(\)\.then\(/)
    expect(app).toMatch(/useEffect\(\(\) => \{\s*if \(explorerShown\) loadExplorerOpened\(\)\n(?:\s*\/\/[^\n]*\n)*\s*\}, \[explorerShown\]\)/)
    expect(app).toContain('const explorerShown = sidebarOpen && explorerOpen')
  })

  // The presence of an opened folder (a share gone to sleep) changes while the explorer stays open: the menu asks
  // again as it opens. Nothing asks on a timer.
  it('reads the list again each time the menu opens, and never on a timer', () => {
    expect(pickerObject()).toMatch(/onMenuOpen: loadExplorerOpened\b/)
    expect(app.match(/window\.api\.explorer\.folders\(/g)).toHaveLength(1)
    expect(between('const [explorerOpened, setExplorerOpened]', 'const explorerPicker: ExplorerPicker = {')).not.toMatch(/set(?:Interval|Timeout)\(/)
    expect(pickerObject()).not.toMatch(/set(?:Interval|Timeout)\(/)
    expect(app).not.toMatch(/set(?:Interval|Timeout)\([^)]*loadExplorerOpened/)
  })

  // An answer to an older request arriving after a newer one (× then the menu opened again) must not put back the
  // folder just taken off
  it('keeps only the answer to the latest list request', () => {
    expect(app).toContain('const explorerOpenedSeqRef = useRef(0)')
    const load = between('const loadExplorerOpened = ', '\n  }\n')
    expect(load).toMatch(/if \(seq === explorerOpenedSeqRef\.current\) setExplorerOpened\(list\)/)
    expect(load).toMatch(/if \(seq === explorerOpenedSeqRef\.current\) toast\.error\(errText\(err\)\)/)
  })

  it('keeps the store and the state together whenever the pin changes', () => {
    expect(slice('const pinExplorer = ', 200)).toMatch(/explorerPinStore\.write\(path\)\s+setExplorerPin\(path\)/)
    expect(slice('const followExplorerTab = ', 200)).toMatch(/explorerPinStore\.clear\(\)\s+setExplorerPin\(null\)/)
  })

  it('follows the tab, pins a chosen folder and marks an opened one used', () => {
    const picker = pickerObject()
    expect(picker).toMatch(/onFollow: followExplorerTab,/)
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    expect(choose).toMatch(/pinExplorer\(path\)/)
    expect(choose).toMatch(/if \(explorerOpened\.some\(\(o\) => samePath\(o\.path, path, window\.api\.platform\)\)\)\s*void window\.api\.explorer\.useFolder\(path\)\.then\(loadExplorerOpened,/)
  })

  // Review Focus 2: taking the pinned folder off the list unpins at once, so the explorer never sits on a folder main
  // no longer allows
  it('unpins when the pinned folder is taken off the list, then forgets it and reads the list again', () => {
    const picker = pickerObject()
    const forget = picker.slice(picker.indexOf('onForget:'), picker.indexOf('onOpenOther:'))
    expect(forget).toMatch(/if \(samePath\(path, explorerPin, window\.api\.platform\)\) followExplorerTab\(\)/)
    expect(forget).toMatch(/window\.api\.explorer\.forgetFolder\(path\)\.then\(loadExplorerOpened,/)
    // A refused forget reads the list again too, so the menu shows what main holds
    expect(forget).toMatch(/\(err: unknown\) => \{\s*toast\.error\(errText\(err\)\)\s*loadExplorerOpened\(\)\s*\}/)
    expect(forget.indexOf('followExplorerTab()')).toBeLessThan(forget.indexOf('forgetFolder('))
  })

  it("opens another folder with main's dialog, pins the answer and reads the list again; a cancel changes nothing", () => {
    const picker = pickerObject()
    const other = picker.slice(picker.indexOf('onOpenOther:'))
    expect(other).toMatch(/window\.api\.explorer\.openFolder\(\)\.then\(\s*\(path\) => \{\s*if \(path === null\) return[^\n]*\n\s*pinExplorer\(path\)\s+loadExplorerOpened\(\)/)
  })

  it("shows a failed call with the explorer's toast for IPC errors", () => {
    const picker = pickerObject()
    // choose and open another; forget's handler also reads the list again (above)
    expect(picker.match(/\(err: unknown\) => void toast\.error\(errText\(err\)\)/g)).toHaveLength(2)
    expect(picker.match(/toast\.error\(errText\(err\)\)/g)).toHaveLength(3)
  })
})
