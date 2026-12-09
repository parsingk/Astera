// The blame tab's wiring through PaneGrid, the tab strip and App (git panel design §10): pinned by their text, as the
// pieces need a DOM and the whole app to run.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const read = (rel: string): string => readFileSync(path.join(__dirname, rel), 'utf8')
const app = read('../../App.tsx')
const grid = read('../PaneGrid.tsx')
const tabs = read('../WorkbenchTabs.tsx')

describe('the blame tab wiring', () => {
  it('draws a blame tab in the git slots, its lines and button asking the Git panel', () => {
    expect(grid).toMatch(/const blame = target \? null : parseGitBlameTab\(tabId\.slice\('git:'\.length\)\)/)
    expect(grid).toMatch(/<GitBlameTab\s+target=\{blame\}\s+visible=\{visible && windowShown\}/)
    expect(grid).toMatch(/onCommit=\{\(hash\) => onGitAsk\(\{ root: blame\.root, kind: 'commit', hash \}\)\}/)
    expect(grid).toMatch(/onWorking=\{\(\) => onGitAsk\(\{ root: blame\.root, kind: 'working' \}\)\}/)
    expect(grid).toMatch(/onHistory=\{\(\) => onGitAsk\(\{ root: blame\.root, kind: 'history', path: blame\.path \}\)\}/)
  })

  it('names a blame tab with the file and Blame, and draws its own glyph', () => {
    expect(grid).toMatch(/const title = gitBlameTitle\(blame, t\)\s*return \{ tabId, kind: 'git', title: title\.name, side: title\.side, path: blame\.path, blame: true \}/)
    expect(tabs).toMatch(/\{tab\.blame \? <ScrollText size=\{11\} \/> : <FileDiff size=\{11\} \/>\}/)
  })

  it('opens a blame once, and a blame line opens the Git tab and asks the panel once', () => {
    expect(app).toMatch(/const openGitBlame = \(target: GitBlameTarget\): void => \{\s*const placed = placeGitBlameTab\(layoutRef\.current, target/)
    expect(app).toMatch(/const askGitPanel = \(a: GitPanelAskWanted\): void => \{\s*openGitTab\(\)\s*setGitAsk\(\(cur\) => \(\{ \.\.\.a, n: \(cur\?\.n \?\? 0\) \+ 1 \}\)\)/)
    expect(app).toMatch(/onGitAsk=\{askGitPanel\}/)
    expect(app).toMatch(/onOpenBlame=\{openGitBlame\}\s*panelAsk=\{gitAsk\}\s*onAskDone=\{\(n\) => setGitAsk\(\(cur\) => \(cur\?\.n === n \? null : cur\)\)\}/)
  })
})
