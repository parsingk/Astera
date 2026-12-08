import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// Test matrix T17, a plugin installed by keys alone (2026-11-28 screen check): the install button is turned off while an
// install runs, and a focused button turned off leaves the focus on nothing (measured on the hidden desktop), so after
// every try the keyboard had lost its place. The rule is lib/focusBack.ts (restoreTarget, tested in dialogFocus.test.ts);
// the tab's wiring is pinned by its text, as it needs a DOM.
const src = readFileSync(path.resolve(__dirname, 'PluginsSettings.tsx'), 'utf8')

describe('Settings › Plugins keeps the keyboard’s place through a change', () => {
  it('notes the control a change starts from, and gives it the focus back once the tab is idle again', () => {
    // A removed plugin takes its row and the button pressed there: the focus goes to the install button instead
    expect(src).toMatch(/const markFocus = useFocusBack\(installing === 'idle' && busy\.size === 0, \(\) => installButton\.current\)/)
    expect(src).toMatch(/<button\s+ref=\{installButton\}\s+className="primary plugins-add"/)
    // An install, from the folder button or the package field, and a change to one plugin from its row
    expect(src).toMatch(/const install = async \(source: PluginSource\): Promise<boolean> => \{\s*markFocus\(\)\s*setInstalling\('reading'\)/)
    expect(src).toMatch(/const change = async \(id: string, [^\n]*\): Promise<void> => \{\s*if \(busy\.has\(id\)\) return\s*markFocus\(\)/)
  })

  // Found on the hidden desktop: the change is over while the removed plugin's row is still drawn, so its button has the
  // focus back, and the list read after it takes the row and the focus with it
  // Review of the fix: a list that comes back shorter for another reason (a Host starting again, a removal from the CLI)
  // moves nobody's focus
  it('gives the install button the focus when a plugin removed here leaves the list and the focus is on nothing', () => {
    expect(src).toMatch(/const removedHere = useRef<Set<string>>\(new Set\(\)\)/)
    expect(src).toMatch(
      /useEffect\(\(\) => \{\s*const ids = new Set\(\(plugins \?\? \[\]\)\.map\(\(p\) => str\(p\.id\)\)\)\s*const gone = \[\.\.\.removedHere\.current\]\.filter\(\(id\) => !ids\.has\(id\)\)\s*for \(const id of gone\) removedHere\.current\.delete\(id\)\s*if \(gone\.length > 0 && restoreTarget\(installButton\.current, document\.activeElement, document\.body\)\) installButton\.current\?\.focus\(\)\s*\}, \[plugins\]\)/
    )
    expect(src).toMatch(/forget\(id\)\s*removedHere\.current\.add\(id\)/)
  })
})
