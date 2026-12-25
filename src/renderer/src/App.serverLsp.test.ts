// Server language servers (design §5.4, §5.5): App's side, as source text (the App is not rendered in tests). One loop
// per server with open TS/JS/Python tabs while the switch is on; the Problems tab follows the server project in view;
// a row opens its server file; "고치기" drafts a Job on that server and project.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8')
const between = (from: string, to: string): string => {
  const i = app.indexOf(from)
  expect(i).toBeGreaterThanOrEqual(0)
  return app.slice(i, app.indexOf(to, i + from.length))
}

describe('App and server language servers', () => {
  it('runs one loop per server with open language files, while the switch is on and the server offers them', () => {
    expect(app).toContain('const serverLspSets = useMemo(() => serverLspFiles(serverFileTabs), [serverFileTabs])')
    const body = between('const serverLspRuntimes = ', '\n  }, [')
    expect(body).toContain("if (workspaceFeatures?.languageServers !== true) return []")
    expect(body).toMatch(/serverCaps\(pairedRuntimes\.find\(\(r\) => r\.runtimeId === id\)\)\.lsp/)
    const loops = between('// Server language servers: a loop per server', '\n  }, [serverLspRuntimesKey])')
    expect(loops).toContain("remoteCall(runtimeId, 'lsp-open', { files })")
    expect(loops).toMatch(/remoteCall\(runtimeId, 'lsp-problems', \{ \.\.\.\(cursor !== undefined \? \{ cursor \} : \{\}\), wait: 25_000 \}\)/)
    expect(loops).toContain('linkUp: () => linkUsable(serverLinkOf(runtimeId))')
    expect(loops).toContain('paused: () => document.hidden')
    // A server whose tabs all closed, or the switch turned off: its set goes empty once, and its rows go
    expect(loops).toContain("void remoteCall(id, 'lsp-open', { files: [] }).catch(() => {})")
    expect(app).toMatch(/for \(const loop of serverLspLoops\.current\.values\(\)\) loop\.changed\(\)/)
  })

  it('shows the server project’s rows in the Problems tab, or why there are none', () => {
    expect(app).toContain('problemsRoot={shellServerRoot ? shellServerRoot.path : currentProject}')
    expect(app).toContain('problems={shellServerRoot ? serverProblems : problems}')
    // Server tests (design §5.11): the language server rows are serverLspProblems, joined with the test rows
    const rows = between('const serverLspProblems = ', '\n  }, [')
    expect(rows).toContain('serverProblemRows(answer, { id: shellServerRoot.projectId, path: shellServerRoot.path })')
    const note = between('const serverProblemsNotice = ', '\n  })()')
    expect(note).toContain("t('problems.server.off')")
    expect(note).toContain("t('problems.server.update')")
    expect(app).toMatch(/problemsServer=\{\s*shellServerRoot\s*\? (?:\/\/[^\n]*\n\s*)*\{ name: shellServerRoot\.runtimeName, project: shellServerRoot\.projectName, notice: \(serverProblems\?\.length \?\? 0\) > 0 \? null : serverProblemsNotice, tests: problemsTestsRoot !== null \}/)
  })

  it('opens a server row in its server file tab, at its line', () => {
    expect(app).toMatch(/shellServerRoot\s*\? openServerFile\(shellServerRoot, relativeTo\(shellServerRoot\.path, file\), line !== undefined \? \{ line, \.\.\.\(column !== undefined \? \{ col: column \} : \{\}\) \} : undefined\)/)
  })

  it('offers only 고치기 on server rows, which drafts a Job on that server and project', () => {
    // Real check: a read-only pairing makes no Job there, so its rows offer nothing (the Jobs view's + 새 작업 is off too)
    // The refresh button reads a server project's rows again, at once (final review M7)
    expect(app).toMatch(/onRefreshProblems=\{\(\) => \{\s*if \(!shellServerRoot\) \{\s*setProblemsAsk\(\(n\) => n \+ 1\)\s*return\s*\}\s*serverLspLoops\.current\.get\(shellServerRoot\.runtimeId\)\?\.refresh\(\)/)
    expect(app).toMatch(/problemActions=\{contextOn \? \(shellServerRoot \? \(shellServerFull \? \{ fix: fixServerProblems \} : undefined\) : \{ send: sendProblems, fix: fixProblems, dismiss: dismissProblems, undismiss: undismissProblems \}\) : undefined\}/)
    expect(app).toContain("const shellServerFull = shellServerRoot !== null && pairedRuntimes.find((r) => r.runtimeId === shellServerRoot.runtimeId)?.permission === 'full-control'")
    const fix = between('const fixServerProblems = ', '\n  }\n')
    expect(fix).toContain('problemsObjective(rows, root.path)')
    expect(fix).toContain('setJobsRuntime(root.runtimeId)')
    expect(fix).toContain('setRemoteProject(root.projectId)')
    // Real check: the Jobs view is shown, so it asks the server for its projects (it does not while hidden)
    expect(fix).toContain('showJobs()')
    // The form opens once the Jobs view holds that server's projects and the project (choosing them closes a form)
    const opens = between('// A server problems draft opens', '\n  }, [remoteFix, jobsRuntime, remoteProject, remoteProjectFor, remoteProjects])')
    expect(opens).toMatch(/const step = serverFixStep\(remoteFix, \{\s+runtime: jobsRuntime,\s+project: remoteProject,\s+projectFor: remoteProjectFor,\s+projects: remoteProjects\?\.map\(\(p\) => p\.id\) \?\? null,/)
    // The stand-in list the view shows for a server that did not answer is no server's answer (final review M4)
    expect(opens).toContain('reached: remoteProjects?.[0] !== UNREGISTERED_PROJECT')
    expect(opens).toContain("if (step === 'wait') return")
    expect(opens).toMatch(/setRemoteFix\(null\)\n\s+if \(step === 'unreachable'\) \{\n\s+toast\.error\(t\('lsp\.fix\.unreachable'/)
    expect(opens).toContain("if (step === 'drop') return")
    expect(opens).toContain('setRemoteNewRunOpen(true)')
    expect(app).toContain('initialObjective={remoteNewRunDraft?.objective}')
    expect(app).toContain('cwd={remoteNewRunDraft?.cwd ?? remoteNewJobFolder(remoteProjects, remoteProject)}')
  })

  it('shows the Problems tab for a server project in view with no project here', () => {
    const bottom = readFileSync(join(__dirname, 'components', 'BottomPanel.tsx'), 'utf8')
    expect((bottom.match(/\(runAvailable \|\| problemsServer !== undefined\) && problemsEnabled && \(/g) ?? []).length).toBe(2)
    expect(app).toMatch(/shownBottomTab\(\{[\s\S]*?serverProject: shellServerRoot !== null,/)
    expect(app).toMatch(/'problems\.open': \{\s*blockedBy: \(\) =>\s*workspaceFeaturesRef\.current\?\.problemsTab !== true \? 'action\.blocked\.featureOff' : currentProject \|\| shellServerRoot \? null : 'action\.blocked\.noProject'/)
  })

  it('leaves this computer’s problems as they were', () => {
    expect(app).toContain('.list(currentProject)')
  })
})
