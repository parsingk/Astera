import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App needs a DOM; how Settings keeps the keyboard is pinned by its text, the rules themselves are lib/dialogFocus.ts,
// tested on their own. Test matrix T17, a plugin installed by keys alone (2026-11-28 screen check): opened by Enter on the
// rail, Settings left the focus behind it, Tab walked the workbench under it, Escape did nothing, and closing it left the
// focus on nothing.
const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')

describe('Settings as a dialog for the keyboard', () => {
  it('takes the focus to the section shown as it opens, keeps Tab in it, closes on Escape and gives the focus back', () => {
    expect(app).toMatch(/const settingsRef = useRef<HTMLDivElement \| null>\(null\)/)
    expect(app).toMatch(
      /useDialogFocus\(settingsRef, showSettings, \{[^}]*first: \(dialog\) =>[^}]*\?\? dialog\.querySelector<HTMLElement>\('\.settings-nav-item\.active'\),\s*onClose: \(\) => setShowSettings\(false\)\s*\}\)/
    )
    expect(app).toMatch(/<div\s+ref=\{settingsRef\}\s+className="modal settings"\s+role="dialog"\s+aria-modal="true"\s+aria-labelledby="settings-title"/)
    expect(app).toContain('<h2 id="settings-title">{t(\'settings.title\')}</h2>')
  })

  it('says which section is shown to a screen reader', () => {
    expect(app).toMatch(/className=\{`settings-nav-item \$\{settingsTab === key \? 'active' : ''\}`\}\s*aria-current=\{settingsTab === key \? 'page' : undefined\}/)
  })
})
