// A server project's Tests tab and its test rows in Problems, in App (server runs design §5.10, §5.11). App cannot render
// under vitest's node environment, so how it wires them is pinned by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')
const bottom = readFileSync(path.join(here, 'components', 'BottomPanel.tsx'), 'utf8')

describe("App: a server project's tests", () => {
  it('feeds the Tests tab of a server project from the server, while its Runtime has remote.tests', () => {
    expect(app).toMatch(/const serverTestsRoot = serverRunRoot !== null && serverCaps\(serverRunRuntime\)\.tests \? serverRunRoot : null/)
    expect(app).toMatch(
      /const serverTests = useServerTests\(serverTestsRoot, \{ enabled: serverTestsRoot !== null && \(workspaceFeatures\?\.testsTab === true \|\| problemsOn\), seq: serverRuns\.testsSeq, revision: serverRuns\.configsRevision \}\)/
    )
    expect(app).toMatch(/testsAvailable: workspaceFeatures\?\.testsTab === true && \(serverRunRoot === null \|\| serverTestsRoot !== null\)/)
    expect(app).toMatch(/testsEnabled=\{testsOn && \(serverRunRoot === null \|\| serverTestsRoot !== null\)\}/)
    expect(app).toMatch(/testResults=\{serverRunRoot !== null \? serverTests\.results : testResults\}/)
    // Final review (server tests), declined 8: this computer's results were read while a server project's were shown
    expect(app).toMatch(/const localTestsOn = testsOn && serverRunRoot === null/)
    expect(app).toMatch(/if \(!localTestsOn\) return\s*if \(!currentProject\)/)
    expect(app).toMatch(/\}, \[localTestsOn, currentProject, testsAsk\]\)/)
  })

  it('opens a server case in the server file and reruns through the server runs hook, off while actions are off', () => {
    const open = app.slice(app.indexOf('const openServerTest = '), app.indexOf('const openServerTest = ') + 600)
    expect(open).toMatch(/const rel = relOfServerPath\(root, file, runtimePlatformOf\(root\.runtimeId\)\)/)
    expect(open).toMatch(/if \(rel !== null\) openServerFile\(root, rel, line !== undefined \? \{ line \} : undefined\)/)
    expect(app).toMatch(/onOpenTest=\{\(file, line\) => \(serverRunRoot !== null \? openServerTest\(file, line\) : openFile\(file, line !== undefined \? \{ line \} : undefined\)\)\}/)
    expect(app).toMatch(/onRerunTests=\{serverRunRoot !== null \? \(id, failuresOnly\) => void serverRuns\.rerunTests\(id, failuresOnly\) : rerunTests\}/)
    expect(app).toMatch(/testsRerunOff=\{serverRunRoot !== null \? serverRunActionsOff : null\}/)
    expect(bottom).toMatch(/<TestsPanel results=\{testResults\} onOpen=\{onOpenTest\} onRerun=\{onRerunTests\} rerunOff=\{testsRerunOff\} \/>/)
  })

  it("puts the server project's failed tests among its Problems rows, the notice only when no row is left", () => {
    expect(app).toMatch(/const serverProblems = useMemo\(\(\) => withTestRows\(serverLspProblems, serverTestRows\(problemsTestResults\)\), \[serverLspProblems, problemsTestResults\]\)/)
    expect(app).toMatch(/notice: \(serverProblems\?\.length \?\? 0\) > 0 \? null : serverProblemsNotice, tests: problemsTestsRoot !== null \}/)
    // This computer's line names the language servers while their switch is on
    expect(app).toMatch(/problemsLanguageServers=\{workspaceFeatures\?\.languageServers === true\}/)
    expect(bottom).toMatch(/languageServers=\{problemsLanguageServers\}/)
  })

  it("reads the Problems project's results apart when it is not the Run tab's project, and again on refresh", () => {
    expect(app).toMatch(/const problemsTestsRoot = shellServerRoot !== null && serverCaps\(problemsTestsRuntime\)\.tests \? shellServerRoot : null/)
    expect(app).toMatch(
      /const problemsTestsShared =\s*problemsTestsRoot !== null && serverTestsRoot !== null && problemsTestsRoot\.runtimeId === serverTestsRoot\.runtimeId && problemsTestsRoot\.projectId === serverTestsRoot\.projectId/
    )
    expect(app).toMatch(/const problemsTestsApartOn = problemsOn && !problemsTestsShared && problemsTestsRoot !== null/)
    expect(app).toMatch(/const problemsTestsWake = useServerTestsWake\(problemsTestsShared \? null : problemsTestsRoot, problemsTestsApartOn\)/)
    expect(app).toMatch(/const problemsTestsApart = useServerTests\(problemsTestsShared \? null : problemsTestsRoot, \{ enabled: problemsTestsApartOn, seq: problemsTestsWake\.seq, revision: problemsTestsWake\.revision \}\)/)
    expect(app).toMatch(/const problemsTestResults = problemsTestsRoot === null \? undefined : problemsTestsShared \? serverTests\.results : problemsTestsApart\.results/)
    expect(app).toMatch(/\(problemsTestsShared \? serverTests : problemsTestsApart\)\.refresh\(\)/)
  })

  it('leaves the local Tests tab as it was', () => {
    expect(app).toMatch(/void window\.api\.tests\.list\(currentProject\)\.then\(/)
    expect(app).toMatch(/window\.api\.tests\s*\.rerun\(currentProject, configId, failuresOnly\)/)
  })
})
