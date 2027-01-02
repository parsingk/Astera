// What needs the person (IDE-04), wired in App: the button, where a line takes the person, and the Jobs view on another
// project than the open one. App cannot be rendered here, so its source is pinned; the rules themselves are tested in
// lib/needsYou, lib/remoteNeedsWatch and components/NeedsYou.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8')
const app = read('./App.tsx')
const between = (from: string, to: string): string => {
  const at = app.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  const end = app.indexOf(to, at + from.length)
  expect(end, to).toBeGreaterThan(at)
  return app.slice(at, end)
}

describe('the button and its list', () => {
  it('stands left of the run widget, opens by its key as by a press, and is not drawn under the update gate', () => {
    expect(app).toMatch(/needsSlot=\{\s*campaign\?\.mode === 'block' \? null : \(\s*<NeedsButton count=\{waitingCount\(needs\)\} chord=\{paletteChord\('needsYou\.open'\)\}/)
    expect(app).toContain("'needsYou.open': { run: toggleNeeds },")
  })
  it('is drawn outside the title bar, whose double-click maximizes the window', () => {
    expect(between('function Titlebar(', '\nfunction ')).not.toContain('NeedsPopover')
    expect(app).toContain('<NeedsPopover')
  })
  it('marks what it lists with the whole list in hand, so no mark still needed is let go', () => {
    expect(app.match(/markNeedsSeen\(prev, \w+, allNeeds\)/g)).toHaveLength(2)
  })
  it('keeps a push that came before the first answer', () => {
    expect(between('const [localNeeds, setLocalNeeds]', '/** The button')).toMatch(/pushed = true[\s\S]*if \(!pushed\) setLocalNeeds\(items\)/)
  })
})

describe('where a line takes the person', () => {
  const open = between('const openNeed = (n: Need): void => {', '/** The mark of an agent')
  it("goes the way a notification goes, and to a paired Runtime's session through its own opener", () => {
    // An open tab needs no answer of a Runtime, which one that is away does not give
    expect(open).toContain('if (tabbed) return openRemoteSession(tabbed)')
    expect(open).toContain("if (n.unsure) return void toast.error(t('needs.remote.down', { name: n.runtime.name }))")
    expect(open).toContain('return void openRemoteWorker(n.runtime.id, sessionId)')
    expect(open).toContain('goToSessionRef.current(sessionId)')
    expect(between("window.api.on('notify:activate'", '// The looks the exit handler below has pending')).toContain('goToSessionRef.current = goToSession')
  })
  it('says it when the session or the Job is gone, and answers nothing itself', () => {
    expect(open).toContain("toast.info(t('needs.gone'))")
    expect(open).not.toMatch(/orch\.command|acp-|respond|approve/)
    expect(between('const openNeedJob = ', '/** Where a line takes')).toContain("if (step.do === 'notHere') toast.info(t('needs.gone'))")
  })
  it("opens a Job on its own project's list only, and lets the ask go when the person moved on", () => {
    const wait = between('if (needToOpen === null) return', '/** Where a line takes')
    expect(wait).toContain('if (jobsRuntime !== (runtimeId ?? LOCAL) || (runtimeId === undefined && jobsProject !== project)) return setNeedToOpen(null)')
    expect(wait).toContain('if (orchSnapshotFor.current === project) snapshot = orchSnapshot')
    expect(wait).toContain('if (remoteSnapshotFor.current === `${runtimeId}|${project}`) snapshot = remoteSnapshot')
  })
})

describe('the Jobs view on another project', () => {
  it('reads, and acts on, the project it shows', () => {
    expect(app).toContain('const jobsProject = jobsProjectOf(jobsPin, currentProject)')
    expect(app).toMatch(/const asked = jobsProject\s*void window\.api\.orch\.list\(asked\)/)
    for (const act of ['pauseRun', 'resumeRun', 'restartRunCoordinator', 'deleteRun']) {
      expect(app, act).toContain(`if (jobsProject) void ${act}(localDoor(window.api, jobsProject),`)
    }
    expect(app).toContain('if (jobsProject) setOpenRun({ projectPath: jobsProject, runId })')
    expect(app).not.toContain('localDoor(window.api, currentProject)')
  })
  it('makes a Job in the project the form was opened in, whatever the view shows by then', () => {
    expect(app).toMatch(/<NewRunModal\s+door=\{localDoor\(window\.api, newRunOpen\)\}\s+cwd=\{newRunOpen\}/)
  })
  it('warns of a busy folder by the list of the project the form is for', () => {
    expect(app).toContain('projectFolderBusy={(newRunOpen === jobsProject && orchSnapshot?.projectFolderBusy) || false}')
  })
  it('goes back to the open project for a finding of it', () => {
    expect(between("if ('jobs' in to) {", 'setJobToOpen(to.jobs)')).toContain('setJobsPin(null)')
  })
  it('says which project it is, and has the way back', () => {
    expect(app).toMatch(/jobsProject !== null && jobsProject !== currentProject && \(\s*<div className="jobs-pin">/)
    expect(app).toContain("onClick={() => setJobsPin(null)}>{t('jobs.pin.back')}")
  })
})

describe('the tabs', () => {
  it('mark a Claude or Codex session that asks, and a paired Runtime’s', () => {
    expect(app).toContain('asking={asking}')
    const grid = read('./components/PaneGrid.tsx')
    expect(grid).toContain('needsYou: asking[s.id] ?? null,')
    expect(grid).toContain('needsYou: asking[r.key] ?? null,')
  })
})
