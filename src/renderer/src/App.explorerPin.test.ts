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
    expect(app).toMatch(/import \{ [^}]*\bexplorerProjectOf\b[^}]*\} from '\.\/lib\/explorerPin'/)
  })

  it('starts with nothing pinned and gives the explorer the pin, else the current project', () => {
    expect(app).toMatch(/const \[explorerPin, setExplorerPin\] = useState<string \| null>\(null\)/)
    expect(app).toContain('const explorerRoot = explorerRootOf(explorerPin, currentProject)')
    expect(app).toMatch(/const explorerRootRef = useRef\(explorerRoot\)\s+explorerRootRef\.current = explorerRoot/)
    expect(app).toMatch(/<FileExplorer\s+root=\{explorerRoot\}/)
    expect(between('<FileExplorer\n', '/>')).toContain('picker={explorerPicker}')
  })

  // Final review I1: the explorer watches the current project beside a pin that does not cover it
  it("gives the explorer the current project to watch beside its root", () => {
    expect(between('<FileExplorer\n', '/>')).toContain('project={currentProject}')
  })

  // The nested-pin ruling: a file within the current project is a tab of the current project, as before the pin, even
  // with the pin inside the project or the project inside the pin; only a file outside it is a tab of the explorer's root
  it("opens a file from the explorer as a tab of its project (the current one when it holds the file, else the explorer's root), and from elsewhere as one of the current project", () => {
    expect(app).toMatch(/const openFile = \(path: string, at\?: \{ line: number; col\?: number \}, projectRoot\?: string\): void => \{/)
    expect(slice('const openFile = ', 1600)).toMatch(/const root = projectRoot \?\? currentProjectRef\.current/)
    expect(slice('const openProjectFile = ', 400)).toMatch(/openFile: \(p\) => openFile\(p, undefined, projectRoot\)/)
    expect(app).toMatch(
      /<FileExplorer\s+root=\{explorerRoot\}\s+project=\{currentProject\}\s+onOpenFile=\{\(path\) => openProjectFile\(path, explorerProjectOf\(\[path\], explorerRootRef\.current, currentProjectRef\.current\) \?\? undefined\)\}/
    )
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
    expect(pickerObject()).toMatch(/onMenuOpen: \(\) => \{\s*loadExplorerOpened\(\)/)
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
    expect(picker).toMatch(/onFollow: \(\) => \{\n(?:\s*\/\/[^\n]*\n)*\s*dropExplorerCheck\(\)\s+followExplorerTab\(\)\s*\},/)
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    expect(choose).toMatch(/pinExplorer\(path\)/)
    expect(choose).toMatch(/if \(explorerOpened\.some\(\(o\) => samePath\(o\.path, path, window\.api\.platform\)\)\)\s*void window\.api\.explorer\.useFolder\(path\)\.then\(loadExplorerOpened,/)
  })

  // Screen check (2026-12-15): a folder taken off the list still shows among the open tabs' projects while a file tab
  // from it is open, but main no longer allows it, and pinning it left the explorer on a read error. A menu row is
  // checked as the restore probe checks the pin; a refusal follows the tab (so explorer.pinLost's "the current tab's
  // project is shown" is true even when another folder was pinned), says so and reads the list again.
  it('checks a chosen folder with files.list before pinning it, and on refusal follows the tab, says so and reads the list again', () => {
    expect(app).toContain('const explorerChooseSeqRef = useRef(0)')
    const picker = pickerObject()
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    expect(choose).toMatch(/^onChoose: \(path\) => \{\n(?:\s*\/\/[^\n]*\n)*\s*if \(samePath\(path, explorerChecking, window\.api\.platform\)\) return\n(?:\s*\/\/[^\n]*\n)*\s*const seq = \+\+explorerChooseSeqRef\.current\n/)
    expect(choose).toMatch(/\n(?:\s*\/\/[^\n]*\n)+\s*setExplorerChecking\(path\)\s+void window\.api\.files\.list\(path\)\.then\(/)
    expect(choose).toMatch(/\(\) => \{\s*if \(seq !== explorerChooseSeqRef\.current\) return\s+setExplorerChecking\(null\)\s+pinExplorer\(path\)/)
    expect(choose).toMatch(/\(\) => \{\s*(?:\/\/[^\n]*\n\s*)*if \(seq !== explorerChooseSeqRef\.current\) return\s+setExplorerChecking\(null\)\s+followExplorerTab\(\)\s+toast\.info\(t\('explorer\.pinLost'\)\)\s+loadExplorerOpened\(\)\s*\}/)
    const check = choose.slice(choose.indexOf('setExplorerChecking(path)'))
    expect(check.indexOf('files.list(path)')).toBeLessThan(check.indexOf('pinExplorer(path)'))
    expect(check.match(/pinExplorer\(/g)).toHaveLength(1)
  })

  // Final review M2: the menu closed and nothing showed while a choice was checked, for as long as a share takes to
  // answer. An opened folder the menu found present pins at once (main lists it, so it allows it); a tab's project keeps
  // its check, and the explorer shows its reading indicator while that check runs past ROOT_SLOW_MS.
  it("pins a present opened folder at once, and tells the explorer while a tab's project is checked", () => {
    const picker = pickerObject()
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    expect(choose).toMatch(
      /if \(explorerOpened\.some\(\(o\) => !o\.missing && !o\.unreachable && samePath\(o\.path, path, window\.api\.platform\)\)\) \{\s*setExplorerChecking\(null\)\s+pinExplorer\(path\)\s+void window\.api\.explorer\.useFolder\(path\)\.then\(loadExplorerOpened, \(err: unknown\) => void toast\.error\(errText\(err\)\)\)\s+return\s*\}/
    )
    expect(choose.indexOf('return\n')).toBeLessThan(choose.indexOf('files.list(path)'))
    expect(choose.match(/pinExplorer\(/g)).toHaveLength(2)
    expect(picker).toMatch(/\n    checking: explorerChecking !== null,\n/)
  })

  // The person's latest choice in the menu wins over a check still in flight (a share waking up can take seconds):
  // following the tab and a folder picked in the dialog drop it too, while a cancelled dialog changes nothing.
  it('lets the latest menu choice win over a check still in flight', () => {
    const picker = pickerObject()
    const other = picker.slice(picker.indexOf('onOpenOther:'))
    expect(other).toMatch(/if \(path === null\) return[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*dropExplorerCheck\(\)\s+pinExplorer\(path\)/)
  })

  // Re-review follow-up: choosing again a folder whose check is still out (the reading indicator already shows) started a
  // second files.list, and on a share gone to sleep each one holds one of main's few file I/O threads. It now does
  // nothing, before the sequence moves, so the check already out still answers and pins.
  it('starts no second check of a folder whose check is still out', () => {
    const picker = pickerObject()
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    const guard = choose.indexOf('if (samePath(path, explorerChecking, window.api.platform)) return')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(choose.indexOf('++explorerChooseSeqRef.current'))
    expect(choose.match(/window\.api\.files\.list\(/g)).toHaveLength(1)
  })

  // Final review M1: a × on one folder dropped a pending check of another, and that choice then did nothing, with no
  // word. Only a × on the folder being checked drops its check, so a check answering after main stopped allowing that
  // folder never pins it.
  it('drops a pending check on a × only when it is for the same folder', () => {
    expect(app).toContain('const [explorerChecking, setExplorerChecking] = useState<string | null>(null)')
    expect(between('const dropExplorerCheck = (): void => {', '\n  }\n')).toMatch(/explorerChooseSeqRef\.current \+= 1\s+setExplorerChecking\(null\)/)
    const picker = pickerObject()
    const forget = picker.slice(picker.indexOf('onForget:'), picker.indexOf('onOpenOther:'))
    expect(forget).toMatch(/if \(samePath\(path, explorerChecking, window\.api\.platform\)\) dropExplorerCheck\(\)/)
    expect(forget.indexOf('dropExplorerCheck()')).toBeLessThan(forget.indexOf('forgetFolder('))
    expect(forget).not.toContain('explorerChooseSeqRef')
    // An answer that is still the latest leaves nothing pending
    const choose = picker.slice(picker.indexOf('onChoose:'), picker.indexOf('onForget:'))
    expect(choose.match(/if \(seq !== explorerChooseSeqRef\.current\) return\s+setExplorerChecking\(null\)/g)).toHaveLength(2)
    // A check is dropped in one place, which also says nothing is pending
    expect(app.match(/explorerChooseSeqRef\.current \+= 1/g)).toHaveLength(1)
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
    expect(other).toMatch(/window\.api\.explorer\.openFolder\(\)\.then\(\s*\(path\) => \{\s*if \(path === null\) return[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*dropExplorerCheck\(\)\s+pinExplorer\(path\)\s+loadExplorerOpened\(\)/)
  })

  // Final review M3: the header ✕ abandons the explorer's state (file tabs, trees, undo), the pin with it; a choice still
  // being checked is dropped too, so it does not pin after the close. The rail's toggle keeps the pin.
  it('unpins on the full close, after the close is confirmed, and not on the toggle', () => {
    const close = between('const closeExplorer = async (): Promise<void> => {', '\n  }\n')
    expect(close).toMatch(/setExplorerOpen\(false\)\n(?:\s*\/\/[^\n]*\n)*\s*dropExplorerCheck\(\)\s+followExplorerTab\(\)/)
    expect(close.indexOf('followExplorerTab()')).toBeGreaterThan(close.indexOf('confirmModal('))
    expect(app).toMatch(/\/\/ Fully closing the explorer: the header ✕\.[^\n]*\n\s*\/\/[^\n]*unpins/)
    expect(between('const toggleSidebar = (view: SidebarView): void => {', '\n  }\n')).not.toContain('followExplorerTab')
  })

  it('changes the pin only through the helpers that keep the store and the state together', () => {
    expect(app.match(/setExplorerPin\(/g)).toHaveLength(2)
    expect(app).toMatch(/import \{ isKubeCandidate, useKubeKinds \} from '\.\/hooks\/useKubeKinds'/)
  })

  // A run's list, toasts and errors are filtered by the current project, so a run on a file outside the current project
  // (in a pinned folder) first opens it as a tab of the pin, which makes the pin the current project, and runs once that
  // tab is active. A file within the current project runs at once under it, as before the pin (the nested-pin ruling)
  it("runs an explorer file at once when nothing is pinned, the current project holds it or its tab is active, else opens it as the pin's tab first", () => {
    expect(between('<FileExplorer\n', '/>')).toContain('onRunFile={runExplorerFile}')
    const handler = between('const runExplorerFile = ', '\n  }\n')
    expect(handler).toMatch(/const project = explorerProjectOf\(\[filePath\], explorerRoot, currentProject\)/)
    expect(handler).toMatch(
      /if \(explorerPin === null \|\| samePath\(project, currentProject, window\.api\.platform\) \|\| activeTabId === fileTab\(filePath\)\) \{\s*runFile\(filePath\)\s*return\s*\}/
    )
    expect(handler).toMatch(/pendingRunRef\.current = \{ tabId: fileTab\(filePath\), filePath \}\s+openFile\(filePath, undefined, explorerPin\)/)
  })

  // Review Focus 3: keyed on the tab, so a file already open under an enclosing project still runs, and any other tab
  // becoming active drops the run rather than keeping it for a later switch
  it('runs a pending run when its tab becomes active and drops it on any other tab', () => {
    expect(app).toContain('const pendingRunRef = useRef<{ tabId: string; filePath: string } | null>(null)')
    const effect = between('const pending = pendingRunRef.current', '}, [activeTabId])')
    expect(effect).toMatch(/const action = pendingRunAction\(pending, activeTabId\)\s+if \(action === 'wait'\) return\s+pendingRunRef\.current = null\s+if \(action === 'run' && pending\) runFile\(pending\.filePath\)/)
    // Set by the explorer's run and cleared by the effect, nowhere else
    expect(app.match(/pendingRunRef\.current = /g)).toHaveLength(2)
  })

  // The same project rule as a file's: a selection within the current project acts and resolves under it, as before the
  // pin; one outside it under the explorer's root, its file opened first as a tab of that root
  it("opens a Kubernetes file outside the current project first, and acts and resolves on the selection's project", () => {
    const explorer = between('<FileExplorer\n', '/>')
    const kube = explorer.slice(explorer.indexOf('onKube='), explorer.indexOf('resolveKube='))
    expect(kube).toMatch(/const project = explorerProjectOf\(selection, explorerRoot, currentProject\)\s+if \(!project\) return/)
    expect(kube).toMatch(
      /if \(!samePath\(project, currentProject, window\.api\.platform\)\) \{\s*const file = selection\.find\(isKubeCandidate\)\s*if \(file\) openFile\(file, undefined, project\)\s*\}/
    )
    expect(kube).toMatch(/void kubeEditor\.explorerAction\(verb, selection, project, \(p\) => openFile\(p, undefined, project\)\)/)
    expect(kube.indexOf('selection.find(isKubeCandidate)')).toBeLessThan(kube.indexOf('explorerAction('))
    const resolve = explorer.slice(explorer.indexOf('resolveKube='), explorer.indexOf('kubeFailed='))
    expect(resolve).toMatch(/const project = explorerProjectOf\(selection, explorerRoot, currentProject\)/)
    expect(resolve).toMatch(/project\s*\?\s*kubeEditor\.resolveMenu\(selection, folders, project\)/)
  })

  // A terminal folder link has three ways with a pin: inside the pin it is revealed there with the pin kept; under the
  // current project only, the pin is cleared so the explorer follows the tab and reveals it as before the pin; under
  // neither, the explorer would show nothing either way, so the pin stays and the system file manager opens it
  it('reveals a folder inside the pin under the pin, unpins for one the current project shows, and keeps the pin otherwise', () => {
    const handler = between('const openLinkedFolder = ', '\n  }\n')
    // Inside the pin: the pin is the root
    expect(handler).toMatch(/const keepPin = explorerPin !== null && revealKeepsPin\(explorerPin, folder\)/)
    expect(handler).toMatch(/const root = keepPin \? explorerPin : currentProjectRef\.current\s+const action = folderLinkAction\(folder, root\)/)
    expect(handler).toMatch(/setExplorerReveal\(\{ root, segments: action\.segments, seq: revealSeqRef\.current \}\)/)
    // Under the current project only: unpinned inside the reveal branch, before the explorer is shown
    const reveal = between("if (action.kind === 'explorer' && root) {", 'return\n')
    expect(reveal).toMatch(/if \(explorerPin !== null && !keepPin\) followExplorerTab\(\)\s+showExplorer\(\)/)
    // Under neither: nothing unpins outside the reveal branch, and the folder goes to the file manager
    expect(handler.match(/followExplorerTab\(\)/g)).toHaveLength(1)
    const system = handler.slice(handler.indexOf('return\n'))
    expect(system).toMatch(/window\.api\.files\.openFolder\(folder\)/)
    expect(system).not.toContain('followExplorerTab')
  })

  // Review Focus 1: the pin survives a restart; a folder gone, renamed or out of reach drops it once with one toast,
  // and a later answer never undoes a pin the person changed meanwhile
  it('restores the pin after a probe at start and on focus, and drops it once with a toast when refused', () => {
    const effect = between('const probePin = (): void => {', '}, [])')
    // The in-flight guard around the call is pinned below (final review I2)
    expect(effect).toMatch(/const stored = explorerPinStore\.read\(\)\s+if \(!stored \|\| probing\.has\(stored\)\) return\s+probing\.add\(stored\)\s+void window\.api\.files\.list\(stored\)\.then\(/)
    expect(effect).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\s+if \(explorerPinStore\.read\(\) === stored\) pinExplorer\(stored\)\s*\}/)
    expect(effect).toMatch(/if \(explorerPinStore\.read\(\) !== stored\) return\n(?:\s*\/\/[^\n]*\n)*\s*followExplorerTab\(\)\s+toast\.info\(tRef\.current\('explorer\.pinLost'\)\)/)
    expect(effect).toMatch(/probePin\(\)\n(?:\s*\/\/[^\n]*\n)*\s*window\.addEventListener\('focus', probePin\)\s+return \(\) => window\.removeEventListener\('focus', probePin\)/)
    // Registered once at mount, so the note reads the current language through tRef, never the mount-time t
    expect(app.match(/toast\.info\(tRef\.current\('explorer\.pinLost'\)\)/g)).toHaveLength(1)
    expect(effect).not.toMatch(/[^.\w]t\('explorer\.pinLost'\)/)
    // The current project's own probe keeps its rule: a value a tab set meanwhile wins
    expect(app).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\s+setStickyRoot\(\(prev\) => prev \?\? stored\)\s*\}/)
  })

  // Final review I2: on a pinned share gone to sleep each focus started another readdir that waits out the OS timeout,
  // and a few of them fill main's file I/O threads. A focus while a probe of the same stored value is out does nothing;
  // the remembered project's probe has the same shape and the same guard.
  it('keeps one probe in flight per stored value, for the pin and for the remembered project', () => {
    expect(app).toMatch(/const probing = new Set<string>\(\)\s+const probePin = \(\): void => \{/)
    const pin = between('const probePin = (): void => {', '}, [])')
    expect(pin).toMatch(/const stored = explorerPinStore\.read\(\)\s+if \(!stored \|\| probing\.has\(stored\)\) return\s+probing\.add\(stored\)\s+void window\.api\.files\.list\(stored\)\.then\(/)
    expect(pin).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\s+if \(explorerPinStore\.read\(\) === stored\) pinExplorer\(stored\)/)
    expect(pin).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\n(?:\s*\/\/[^\n]*\n)*\s*if \(explorerPinStore\.read\(\) !== stored\) return/)

    expect(app).toMatch(/const probing = new Set<string>\(\)\s+const probe = \(\): void => \{/)
    const remembered = between('const probe = (): void => {', '}, [])')
    expect(remembered).toMatch(/const stored = sticky\.read\(\)\s+if \(!stored \|\| probing\.has\(stored\)\) return\s+probing\.add\(stored\)\s+void window\.api\.files\.list\(stored\)\.then\(/)
    expect(remembered).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\s+setStickyRoot\(\(prev\) => prev \?\? stored\)\s*\}/)
    expect(remembered).toMatch(/\(\) => \{\s*probing\.delete\(stored\)\n(?:\s*\/\/[^\n]*\n)*\s*sticky\.clear\(\)/)
    // Each probe adds and deletes in its own effect only
    expect(app.match(/probing\.add\(stored\)/g)).toHaveLength(2)
    expect(app.match(/probing\.delete\(stored\)/g)).toHaveLength(4)
  })

  it("shows a failed call with the explorer's toast for IPC errors", () => {
    const picker = pickerObject()
    // choose's two marks of an opened folder used, and open another; forget's handler also reads the list again (above)
    expect(picker.match(/\(err: unknown\) => void toast\.error\(errText\(err\)\)/g)).toHaveLength(3)
    expect(picker.match(/toast\.error\(errText\(err\)\)/g)).toHaveLength(4)
  })
})
