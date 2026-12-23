import { describe, it, expect } from 'vitest'
import { shownBottomTab, tabAfterProjectChange } from './bottomTab'

const project = { runAvailable: true, kubeAvailable: true, gitAvailable: true, problemsAvailable: true, testsAvailable: true, terminalIds: [] as string[] }
const home = { ...project, runAvailable: false }

describe('shownBottomTab', () => {
  it('shows the tab asked for in a project', () => {
    expect(shownBottomTab({ ...project, wanted: 'run' })).toBe('run')
    expect(shownBottomTab({ ...project, wanted: 'kube' })).toBe('kube')
    expect(shownBottomTab({ ...project, wanted: 't1', terminalIds: ['t1'] })).toBe('t1')
    expect(shownBottomTab({ ...project, wanted: 'kubelog:1' })).toBe('kubelog:1')
  })

  it('falls back to Run when the Kubernetes tab is gone', () => {
    expect(shownBottomTab({ ...project, kubeAvailable: false, wanted: 'kube' })).toBe('run')
  })

  // Git panel design §2: without git there is no Git tab, and a saved choice of it falls back as the Kubernetes tab does.
  it('git falls back like kube when git is not installed', () => {
    expect(shownBottomTab({ ...project, gitAvailable: false, wanted: 'git' })).toBe('run')
    expect(shownBottomTab({ ...project, wanted: 'git' })).toBe('git')
  })

  // The Git tab shows any repository, the project's or one opened from the folder dialog, so it belongs to no project.
  it('git shows as is without a project', () => {
    expect(shownBottomTab({ ...home, wanted: 'git', terminalIds: ['t1'] })).toBe('git')
    expect(shownBottomTab({ ...home, gitAvailable: false, wanted: 'git', terminalIds: ['t1'] })).toBe('t1')
  })

  // Final review I1: Layout: Agent Review, or a saved preset, asks for the Problems tab while it is turned off
  // Server language servers design §5.5: the Problems tab follows the server project in view, as the Git tab does
  it('keeps the Problems tab for a server project in view with no project here', () => {
    const bare = { ...home, kubeAvailable: false }
    expect(shownBottomTab({ ...bare, wanted: 'problems', serverProject: true })).toBe('problems')
    expect(shownBottomTab({ ...bare, wanted: 'problems' })).toBe('run')
    expect(shownBottomTab({ ...bare, wanted: 'problems', serverProject: true, problemsAvailable: false })).toBe('run')
  })

  // Server runs design §5.8: the Run tab stands for a server project whose Host runs configurations (App's runAvailable),
  // and an older Host's project falls back as it did
  it('keeps the Run tab for a server project whose Host runs configurations, and not for an older one', () => {
    const bare = { ...home, kubeAvailable: false, runAvailable: false }
    expect(shownBottomTab({ ...bare, runAvailable: true, wanted: 'run', serverProject: true, terminalIds: ['t1'] })).toBe('run')
    expect(shownBottomTab({ ...bare, wanted: 'run', serverProject: true, terminalIds: ['t1'] })).toBe('t1')
    expect(shownBottomTab({ ...bare, wanted: 'run', terminalIds: ['t1'] })).toBe('t1')
  })

  it('falls back to Run when the Problems tab is turned off, and shows it while it is on', () => {
    expect(shownBottomTab({ ...project, problemsAvailable: false, wanted: 'problems' })).toBe('run')
    // Phase 3 Part 2: the Tests tab turned off falls back the same way
    expect(shownBottomTab({ ...project, testsAvailable: false, wanted: 'tests' })).toBe('run')
    expect(shownBottomTab({ ...project, wanted: 'tests' })).toBe('tests')
    expect(shownBottomTab({ ...project, wanted: 'problems' })).toBe('problems')
  })

  // The Kubernetes and logs tabs belong to no project: at home they show as they are.
  it('shows a logs tab or the Kubernetes tab at home, where there is no Run tab', () => {
    expect(shownBottomTab({ ...home, wanted: 'kubelog:1', terminalIds: ['t1'] })).toBe('kubelog:1')
    expect(shownBottomTab({ ...home, wanted: 'kube', terminalIds: ['t1'] })).toBe('kube')
  })

  it('keeps a shell tab shown without a project', () => {
    expect(shownBottomTab({ ...home, wanted: 'kubeshell:1', terminalIds: ['t1'] })).toBe('kubeshell:1')
    // A server terminal tab belongs to no local project either (server terminal design 1.3)
    expect(shownBottomTab({ ...home, wanted: 'servershell:r1:sh_1', terminalIds: ['t1'] })).toBe('servershell:r1:sh_1')
  })

  it('at home, shows the terminal asked for, and for Run the first terminal', () => {
    expect(shownBottomTab({ ...home, wanted: 't2', terminalIds: ['t1', 't2'] })).toBe('t2')
    expect(shownBottomTab({ ...home, wanted: 'run', terminalIds: ['t1', 't2'] })).toBe('t1')
  })

  // Task 6 review minor: closing the shown logs tab asks for Run, which home does not have; the panel showed nothing.
  it('at home without terminals, falls to the Kubernetes tab when it is there, else Run', () => {
    expect(shownBottomTab({ ...home, wanted: 'run' })).toBe('kube')
    expect(shownBottomTab({ ...home, kubeAvailable: false, wanted: 'run' })).toBe('run')
    expect(shownBottomTab({ ...home, kubeAvailable: false, wanted: 'kube' })).toBe('run')
  })
})

// The screen check: on the Git tab, switching to a session in another folder put the panel on Run. A project change
// keeps the tabs that belong to no project (Git and Tests were missing from that list) and drops another project's
// terminal.
describe('tabAfterProjectChange', () => {
  it('keeps the tabs that belong to no project', () => {
    for (const id of ['run', 'kube', 'git', 'problems', 'tests', 'kubelog:1', 'kubeshell:1', 'servershell:r1:sh_1']) expect(tabAfterProjectChange(id, [])).toBe(id)
  })

  it('keeps a terminal of the new project and drops one of the old', () => {
    expect(tabAfterProjectChange('t1', ['t1'])).toBe('t1')
    expect(tabAfterProjectChange('t9', ['t1'])).toBe('run')
  })
})
