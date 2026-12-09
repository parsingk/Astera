// The Git panel lives outside the bottom panel's mount, as the logs views do: a tab switch or a collapse must not drop
// its selection, scroll and the history pages it has read (final review of G1, Important 6).
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const app = readFileSync(path.join(__dirname, 'App.tsx'), 'utf8')

describe('App and the Git panel', () => {
  it('renders the panel into its own element through a portal once the tab has been shown', () => {
    expect(app).toMatch(/gitInstalled && gitMounted &&\s*createPortal\(\s*<GitPanel/)
    expect(app).toMatch(/gitHost=\{gitHostEl\(\)\}/)
  })

  it('tells the panel it shows only while the bottom panel is open on the Git tab', () => {
    expect(app).toMatch(/visible=\{gitTabShown\}/)
    expect(app).toMatch(/const gitTabShown = runPanelOpen && bottomTabShown === 'git'/)
  })

  it('opens a conflicted file in the editor through openFile', () => {
    expect(app).toMatch(/<GitPanel[\s\S]{0,700}onOpenFile=\{openFile\}/)
  })
})
