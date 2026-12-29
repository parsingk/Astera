// Server runs (server runs design §5.2, §5.12): index.ts starts the whole Host and cannot run in a test, so its wiring is
// pinned by its text, as conversationHolder.wiring.test.ts does.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const index = readFileSync(path.join(here, '..', 'index.ts'), 'utf8')
const driving = readFileSync(path.join(here, '..', 'drivingWiring.ts'), 'utf8')

const orch = readFileSync(path.join(here, '..', 'orch.ts'), 'utf8')

describe('the Host offers its runs to a paired computer', () => {
  it('builds one service, names remote.run in its hello and hands the commands to serverRunCommand', () => {
    expect(index).toMatch(/const serverRuns = createServerRuns\(\{[\s\S]*?loginPath,/)
    expect(index).toMatch(/capabilities: \[[^\]]*SERVER_RUN_CAPABILITY/)
    expect(index).toMatch(/serverRuns,/)
    expect(orch).toMatch(/SERVER_RUN_COMMANDS\.has\(cmd\)[\s\S]*?from\?\.role !== 'controller'[\s\S]*?await serverRun\(cmd, args, from\.principal, store\.get\(\)\)/)
    expect(orch).toMatch(/const serverRun = async [\s\S]*?serverRunCommand\(\{[\s\S]*?appAttached: \(\) => a\.hasApp\(\)/)
  })
})

describe('the Host keeps the test results of its runs (design §5.9)', () => {
  it('keeps them in server-test-results under the profile, from each run that ends, and wakes the watches', () => {
    expect(index).toMatch(/createServerTests\(\{ dir: path\.join\(profileDir, 'server-test-results'\)/)
    expect(index).toMatch(/onExited: \(s, cwd\) =>[\s\S]*?serverTests\.recordExit\(s, cwd\)[\s\S]*?if \(kept\) serverRuns\.changed\(s\.projectPath\)/)
  })
  // Final review (server tests), Important 2: the runs the leaving Host kills keep no result
  it('tells the service the Host is leaving before it kills the ptys', () => {
    expect(index).toMatch(/serverRuns\.closing\(\)\s*\n\s*registry\.killAll\(\)/)
  })

  it('names remote.tests in its hello and hands the store to the commands', () => {
    expect(index).toMatch(/capabilities: \[[^\]]*SERVER_TESTS_CAPABILITY/)
    // with the remote's ffprobe beside them (remote render and outputs design §7.6)
    expect(index).toMatch(/serverRuns: \{ runs: serverRuns, tests: serverTests, loginPath, probe: mediaProbe \}/)
  })
})

describe('the Host keeps one login shell PATH for its runs and checks', () => {
  it('asks the passwd entry for the login shell, warms the cache at start and hands it to the checks', () => {
    expect(index).toMatch(/const loginPath = createLoginPathCache\(\{[\s\S]*?os\.userInfo\(\)\.shell/)
    expect(index).toMatch(/void loginPath\.fresh\(\)/)
    expect(index).toMatch(/composeHostDriving\(\{[\s\S]*?loginPath,/)
    expect(driving).toMatch(/createHostChecks\(\{[\s\S]*?\.\.\.\(a\.loginPath \? \{ loginPath: a\.loginPath \} : \{\}\)/)
  })
})
